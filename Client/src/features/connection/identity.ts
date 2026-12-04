/**
 * Identity-key storage — Tauri IPC wrappers for the voice-E2EE TOFU identity
 * layer (F3). Mirrors credentials.ts: dynamically imports Tauri `invoke` and
 * no-ops in non-Tauri environments (tests, browser).
 *
 * Two backing stores:
 *   - OS keyring  (save/load/delete_identity_key, account `identity:{userId}@{host}`):
 *     the client's own long-term identity PRIVATE key (base64 JWK blob),
 *     scoped by host AND user id (see `identityKeyPairCache` below — two
 *     accounts must never share one identity keypair).
 *   - identity_pins.json (store/get_identity_pin, key `{host}:{userId}`):
 *     peers' pinned identity PUBLIC keys (base64), for TOFU verification.
 */

import { createLogger } from "@lib/logger";
import { desktop } from "../../platform/desktop";
import type { StoreIdentityPinResult } from "../../platform/contracts/identityStore";
import {
  acknowledgePins,
  computeNextPinSlot,
  decodePinSlotWithMeta,
  encodePinSlotWithMeta,
  parseIdentityPinLookup,
  withoutPin,
  type IdentityPinLookup,
  type StoreIdentityPinOptions,
} from "@lib/net/identityPins";
import { normalizeHostForCertCompare } from "@lib/net/hostNormalize";
import {
  exportIdentityKeyPair,
  exportPublicKey,
  generateIdentityKeyPair,
  importIdentityKeyPair,
} from "@lib/net/e2eeCrypto";
import { authStore } from "@stores/auth.store";
import { showToastWhenReady } from "@lib/ui/toast";
import { voiceText } from "../../i18n/voice";

const log = createLogger("identity");

// The five primitives below are the `IdentityStore` contract, implemented in
// `platform/desktop/identity.ts`. Their names and signatures stay here
// because their callers import them from this module.
export type { IdentityPinLookup, StoreIdentityPinOptions, StoreIdentityPinResult };

// ── Identity private key (OS keyring) ──────────────────────────────────────

/** Save the identity private-key blob for a host to the OS keyring. */
export async function saveIdentityKey(host: string, key: string): Promise<boolean> {
  return desktop.identity.saveKey(host, key);
}

/**
 * Load the identity private-key blob for a host, or null when nothing is
 * stored (a clean `load_identity_key` resolution with no value).
 *
 * A command REJECTION is rethrown, not swallowed to null: `secret_store::get`
 * on the Rust side reports `Ok(None)` only when both the keyring and the
 * fallback file genuinely hold nothing, and propagates a keyring read error
 * as `Err` instead. A rejection here is therefore a real, unreadable store —
 * not "nothing stored". Callers (see `loadOrGenerateIdentityKeyPair`) rely on
 * that distinction to abort instead of minting and publishing a fresh
 * identity keypair over an existing one, which would invalidate every peer's
 * TOFU pin.
 */
export async function loadIdentityKey(host: string): Promise<string | null> {
  return desktop.identity.loadKey(host);
}

/** Delete the identity private key for a host from the OS keyring. */
export async function deleteIdentityKey(host: string): Promise<boolean> {
  return desktop.identity.deleteKey(host);
}

// ── Peer identity pins (identity_pins.json, TOFU) ──────────────────────────

// Read-modify-write on one slot must not interleave with another on the same
// slot, or two keys added at once would overwrite each other. Keyed per slot.
const pinWrites = new Map<string, Promise<unknown>>();

function serialized<T>(slot: string, task: () => Promise<T>): Promise<T> {
  const run = (pinWrites.get(slot) ?? Promise.resolve()).then(task, task);
  const tail = run.catch(() => undefined);
  pinWrites.set(slot, tail);
  void tail.then(() => {
    if (pinWrites.get(slot) === tail) pinWrites.delete(slot);
  });
  return run;
}

function pinSlotLock(host: string, userId: string): string {
  return `${normalizeHostForCertCompare(host)}:${userId}`;
}

/**
 * Trust a peer's identity public key (base64) under `{host}:{userId}`. The key
 * joins the keys already pinned for that peer (one per device, at most
 * MAX_PINS_PER_USER); nothing is overwritten unless `allowEvict` is set by an
 * explicit re-pin recovery. An unreadable existing slot reports "failed" without writing.
 */
export async function storeIdentityPin(
  host: string,
  userId: string,
  pin: string,
  options?: StoreIdentityPinOptions,
): Promise<StoreIdentityPinResult> {
  return serialized(pinSlotLock(host, userId), async () => {
    const existing = await desktop.identity.getPin(host, userId);
    if (existing.status === "unavailable") {
      log.error("Failed to store identity pin", { host, userId });
      return "failed";
    }
    const decoded = existing.status === "pinned" ? decodePinSlotWithMeta(existing.pin) : null;
    if (existing.status === "pinned" && decoded === null) {
      log.error("Failed to store identity pin", { host, userId });
      return "failed";
    }
    const nextEncoded = computeNextPinSlot(
      decoded?.keys ?? [],
      decoded?.unacknowledged ?? new Set(),
      pin,
      options,
    );
    if (nextEncoded === null) {
      log.error("Failed to store identity pin — per-peer key limit reached", { host, userId });
      return "failed";
    }
    if (existing.status === "pinned" && nextEncoded === existing.pin) return "stored";
    return desktop.identity.storePin(host, userId, nextEncoded);
  });
}

/** Clear the unacknowledged flag for `key` (or all keys of `userId` when `key` is omitted). */
export async function acknowledgeIdentityPin(
  host: string,
  userId: string,
  key?: string,
): Promise<StoreIdentityPinResult> {
  return serialized(pinSlotLock(host, userId), async () => {
    const existing = await desktop.identity.getPin(host, userId);
    if (existing.status === "unavailable") return "failed";
    if (existing.status === "unpinned") return "no-store";
    const decoded = decodePinSlotWithMeta(existing.pin);
    if (decoded === null) {
      log.error("Failed to acknowledge identity pin", { host, userId });
      return "failed";
    }
    const nextUnack = acknowledgePins(decoded.unacknowledged, key);
    if (nextUnack === decoded.unacknowledged || nextUnack.size === decoded.unacknowledged.size) {
      return "stored";
    }
    return desktop.identity.storePin(host, userId, encodePinSlotWithMeta(decoded.keys, nextUnack));
  });
}

export type ForgetIdentityPinResult = "forgotten" | "kept" | "failed";

/** Stop trusting one of a peer's keys; `keep` and the last key are never removed. */
export async function forgetIdentityPin(
  host: string,
  userId: string,
  key: string,
  keep: string | null,
): Promise<ForgetIdentityPinResult> {
  return serialized(pinSlotLock(host, userId), async () => {
    const existing = await desktop.identity.getPin(host, userId);
    if (existing.status === "unavailable") return "failed";
    if (existing.status === "unpinned") return "forgotten";
    const decoded = decodePinSlotWithMeta(existing.pin);
    if (decoded === null) {
      log.error("Failed to forget identity pin", { host, userId });
      return "failed";
    }
    const next = withoutPin(decoded.keys, key);
    if (next === decoded.keys) return "forgotten";
    if (key === keep || next.length === 0) return "kept";
    const nextUnack = acknowledgePins(decoded.unacknowledged, key);
    const stored = await desktop.identity.storePin(
      host,
      userId,
      encodePinSlotWithMeta(next, nextUnack),
    );
    return stored === "failed" ? "failed" : "forgotten";
  });
}

/**
 * Look up the keys pinned for a peer (see `IdentityPinLookup`).
 *
 * A store read error is returned as "unavailable", NOT "unpinned": collapsing the two let a transient keyring error send a
 * pinned peer down the first-sight path — silently verifying against, and
 * then re-pinning, whatever key the server delivered. Callers must fail
 * closed on "unavailable". A stored value this code cannot interpret is also
 * "unavailable". In non-Tauri environments (tests, browser) there
 * is no pin store by design, so the result is "unpinned" — consistent with
 * every other wrapper in this module no-oping there.
 */
export async function getIdentityPin(host: string, userId: string): Promise<IdentityPinLookup> {
  const raw = await desktop.identity.getPin(host, userId);
  if (raw.status !== "pinned") return raw;
  const parsed = parseIdentityPinLookup(raw.pin);
  if (parsed === null) {
    log.error("Identity pin is unreadable — treating as unavailable, not unpinned", {
      host,
      userId,
    });
    return { status: "unavailable" };
  }
  return parsed;
}

/** This device's identity public key (base64) for `host`, for the `auth`
 *  frame. Null when there is no signed-in user id yet or the keyring fails:
 *  the frame then goes without it and connecting is never blocked. */
export async function getDeviceIdentityPublicKey(host: string): Promise<string | null> {
  try {
    const userId = authStore.getState().user?.id;
    if (userId === undefined) return null;
    const keyPair = await getOrCreateIdentityKeyPair(host, userId);
    return await exportPublicKey(keyPair.publicKey);
  } catch (err) {
    log.warn("Device identity key unavailable — authenticating without it", {
      host,
      error: String(err),
    });
    return null;
  }
}

// ── High-level lifecycle ───────────────────────────────────────────────────

/**
 * One identity keypair per host+user, shared by every caller in this process.
 *
 * Scoped by BOTH host and user id, not host alone: two different
 * accounts signed into the same host — including two people sharing one OS
 * profile/keyring, or one client used to log into several accounts on the
 * same server without a restart — must never share a voice-E2EE identity
 * keypair. Sharing one would make their announces verify against each
 * other's TOFU pin, silently defeating the identity model's distinctness
 * guarantee. (Pre-existing installs mint a fresh per-account keypair the
 * first time they run this scoping — a one-time re-verify for their peers,
 * traded for closing the cross-account sharing hole.)
 *
 * The keypair has two independent consumers: the ready hook publishes its
 * public half (`ensureIdentityKeyPublished`) and the voice session signs
 * announces with its private half (`livekitSession.ensureIdentityKeyPair`).
 * They must be the SAME pair — peers verify the announce signature against the
 * published key. Without this memo each consumer calls the loader separately,
 * so on a machine where the OS credential store does not round-trip (the write
 * reports success, the next read returns nothing) each call mints a fresh
 * keypair: the published key is then never the key that signed, every peer
 * rejects the announce as a forged/MITM signature, and no amount of re-pinning
 * helps because the pin records the published key, not the signer.
 *
 * The promise is cached (not the resolved value) so concurrent first callers
 * share one generation instead of racing to create two.
 */
const identityKeyPairCache = new Map<string, Promise<CryptoKeyPair>>();

/** Composite keyring/memo key scoping the identity keypair by host AND user
 *  id. The keyring commands only take a single opaque `host` string, so the
 *  scope is folded into that one field rather than requiring a Rust-side
 *  change.
 *
 *  `userId` goes BEFORE `host`, joined with `@` rather than `:`:
 *  `isValidHost` (api.ts) forbids '@' in any host — DNS name, IPv4, or
 *  bracketed/bare IPv6 literal — so a scoped key can never collide with a
 *  legacy host-only account (`identity:{host}`, before keys were scoped by user id) OR with another
 *  host's literal "host:port" string. The old `${host}:${userId}` format
 *  had neither guarantee: `identityScopeKey("chat.example", 8443)` produced
 *  the same string, "chat.example:8443", as the legacy host-only account of
 *  a *different* server reachable at host "chat.example:8443" — silently
 *  adopting that server's identity private key. */
function identityScopeKey(host: string, userId: number): string {
  return `${userId}@${normalizeHostForCertCompare(host)}`;
}

/**
 * Load this host+user's identity keypair from the keyring, generating and
 * saving a fresh one on first login (or when the stored blob is corrupt). In
 * non-Tauri environments the keypair is in-memory only (not persisted).
 *
 * Stable for the lifetime of the process: repeat callers get the same keypair
 * even when the keyring is unavailable (see `identityKeyPairCache`).
 */
export function getOrCreateIdentityKeyPair(host: string, userId: number): Promise<CryptoKeyPair> {
  const scope = identityScopeKey(host, userId);
  let pending = identityKeyPairCache.get(scope);
  if (pending === undefined) {
    // A rejected load must not be cached, or the scope is poisoned for the
    // rest of the session; drop it so the next caller can retry.
    pending = loadOrGenerateIdentityKeyPair(host, userId).catch((err: unknown) => {
      identityKeyPairCache.delete(scope);
      throw err;
    });
    identityKeyPairCache.set(scope, pending);
  }
  return pending;
}

/** Test-only: drop the per-host+user keypair memo so each case starts clean. */
export function resetIdentityKeyPairCache(): void {
  identityKeyPairCache.clear();
}

/**
 * One-time migration for installs from before keys were scoped by user id (see `identityKeyPairCache` above):
 * before that fix, the identity keypair lived under the host-only keyring
 * account (`identity:{host}`, passed here as plain `host`) instead of the
 * scoped `identity:{host}:{uid}`. Without this, every existing install finds
 * nothing at the new scoped account and mints a fresh identity keypair, and
 * every peer who already pinned the old key sees a TOFU mismatch — a MITM
 * warning firing for the whole alpha population at once, training users to
 * click through the one warning meant to matter.
 *
 * Only called when the scoped account is empty, so a genuine first login (or
 * a second account on a host whose legacy key the first already adopted)
 * still gets its own fresh keypair — that distinctness is the point of scoping by user id.
 * On a host that really did have two accounts sharing one key, whichever logs
 * in first adopts it and the other mints fresh: the legacy account records no
 * user id, so there is nothing to match on. That leaves the old shared-key
 * behaviour in place for exactly one account instead of two, and it resolves
 * itself once both have signed in once.
 * The scoped save happens before the legacy delete, so a failed save can't
 * leave the user with neither key; the legacy account just stays put for the
 * next launch to retry.
 *
 * Delete this once the alpha population has rolled onto the scoped account.
 */
async function migrateLegacyIdentityKey(
  legacyAccount: string,
  scope: string,
): Promise<CryptoKeyPair | null> {
  if (legacyAccount === scope) return null;
  const legacyBlob = await loadIdentityKey(legacyAccount);
  if (!legacyBlob) return null;
  let keyPair: CryptoKeyPair;
  try {
    keyPair = await importIdentityKeyPair(legacyBlob);
  } catch (err) {
    log.error("Legacy identity key is corrupt — generating fresh instead of migrating", {
      host: legacyAccount,
      error: String(err),
    });
    return null;
  }
  if (await saveIdentityKey(scope, legacyBlob)) {
    await deleteIdentityKey(legacyAccount);
  } else {
    log.error(
      "Failed to migrate legacy identity key to the scoped account — leaving the legacy " +
        "key in place so the next launch can retry",
      { host: legacyAccount },
    );
  }
  return keyPair;
}

// Starts the error `load_identity_key` gives when the phone's key store lost
// the key a value was sealed under (`ANDROID_KEY_LOST_PREFIX` in
// `secret_store.rs`): that value can never be read again. Every other read
// error may pass, and aborts as before.
const KEY_STORE_LOST = "load_identity_key failed: Android Keystore key lost:"; // i18n-exempt: error marker from the native side, never rendered

/** Whether `err` says the phone's key store can never open this value again. */
export function isKeyStoreLost(err: unknown): boolean {
  return (err instanceof Error ? err.message : String(err)).startsWith(KEY_STORE_LOST);
}

async function loadOrGenerateIdentityKeyPair(host: string, userId: number): Promise<CryptoKeyPair> {
  const scope = identityScopeKey(host, userId);
  // The phone's key store was reset: the old key is gone for good, so the
  // only honest state is a new one, which peers see as a changed key.
  const lostOrThrow = (err: unknown): null => {
    if (!isKeyStoreLost(err)) throw err;
    log.error("The key store lost an identity key — making a new one", { host, userId });
    return null;
  };
  let keyStoreLost = false;
  const stored = await loadIdentityKey(scope).catch((err: unknown) => {
    const none = lostOrThrow(err);
    keyStoreLost = true;
    return none;
  });
  if (stored) {
    try {
      return await importIdentityKeyPair(stored);
    } catch (err) {
      log.error("Stored identity key is corrupt — regenerating", {
        host,
        userId,
        error: String(err),
      });
    }
  } else if (!keyStoreLost) {
    const normalizedHost = normalizeHostForCertCompare(host);
    const migrate = async (): Promise<CryptoKeyPair | null> =>
      (await migrateLegacyIdentityKey(`${userId}@${host}`, scope)) ??
      (await migrateLegacyIdentityKey(host, scope)) ??
      (normalizedHost !== host ? await migrateLegacyIdentityKey(normalizedHost, scope) : null);
    const migrated = await migrate().catch(lostOrThrow);
    if (migrated) return migrated;
  }
  // Only for a key this account used: an unreadable legacy one may never have
  // been this account's. Held until the main page can show it.
  if (keyStoreLost) {
    // Only while this sign-in lasts: a notice held for a sign-in that was
    // left would name the wrong account.
    const token = authStore.getState().token;
    const sameSignIn = (): boolean => token !== null && authStore.getState().token === token;
    showToastWhenReady(voiceText("identity.keyStoreReset"), "warning", sameSignIn);
  }
  const keyPair = await generateIdentityKeyPair();
  const blob = await exportIdentityKeyPair(keyPair.privateKey);
  if (await saveIdentityKey(scope, blob)) {
    // Outer half of a two-layer check. `save_identity_key` already reads its own
    // write back and falls through to the DPAPI file if the OS credential store
    // does not return it (see src-tauri/src/secret_store.rs and
    // docs/credential-storage.md), so reaching the branch below now means the
    // secret survived neither store. Kept because this is the failure a
    // resolved promise cannot express, and its only other symptom is peers
    // flagging the user as a MITM after a restart. A read error here (as
    // opposed to loadIdentityKey's first call above, which decides whether to
    // regenerate) is treated the same as a mismatch, not rethrown — we
    // already have a freshly generated keypair for this session, so there is
    // nothing left to abort.
    let persisted: boolean;
    try {
      persisted = (await loadIdentityKey(scope)) === blob;
    } catch {
      persisted = false;
    }
    if (!persisted) {
      log.error(
        "Identity key did not persist — the credential store accepted the write but did not return it. " +
          "This session works, but peers will see a new identity (and prompt to re-verify) every restart.",
        { host, userId },
      );
    }
  }
  return keyPair;
}

/**
 * Publish the local identity public key via the REST profile update, but only
 * when the server's stored copy is absent or different — idempotent so it runs
 * at most once per key (no PATCH on every login). Returns true if it published.
 *
 * `serverCopy` is the server's current `identity_public_key` for this user
 * (from the ready/member payload); `updateProfile` is `api.updateProfile`.
 */
export async function publishIdentityKey(
  updateProfile: (data: { identity_public_key: string }) => Promise<unknown>,
  serverCopy: string | null | undefined,
  publicKey: CryptoKey,
): Promise<boolean> {
  const localBase64 = await exportPublicKey(publicKey);
  if (serverCopy === localBase64) {
    return false;
  }
  await updateProfile({ identity_public_key: localBase64 });
  return true;
}

/**
 * Login/ready hook: ensure the server holds this client's identity public key.
 * Loads (or generates) the host+user keypair and publishes it via the REST
 * profile update when the server's stored copy is absent or stale —
 * idempotent, so it runs at most once per key. The server's PATCH /users/me
 * requires a username, so `username` is sent alongside the key. Fire-and-forget:
 * errors are logged and swallowed (returns false) so the connect/voice flow is
 * never blocked.
 *
 * The user id is read from `authStore` rather than taken as a parameter: this
 * is called from the ready hook, by which point auth state is populated, and
 * keeping the signature unchanged avoids threading the id through every call
 * site just to scope the keyring lookup.
 *
 * If auth state is NOT yet populated (no user id), this returns false
 * without touching the keyring at all — it must never substitute a
 * placeholder scope like `?? 0`. `getOrCreateIdentityKeyPair` is host+user
 * scoped, and minting (or migrating) a keypair under a bogus `host:0`
 * would adopt-and-DELETE the real legacy key into that wrong account (see
 * `identityKeyPairCache` / `migrateLegacyIdentityKey` above); the next,
 * correctly-authenticated call then mints a second, different keypair under
 * `host:<realId>`, so the published key and the announce signing key
 * permanently disagree — a false MITM warning for every peer.
 */
export async function ensureIdentityKeyPublished(
  host: string,
  username: string,
  serverCopy: string | null | undefined,
  updateProfile: (data: { username: string; identity_public_key: string }) => Promise<unknown>,
): Promise<boolean> {
  try {
    const userId = authStore.getState().user?.id;
    if (userId === undefined) {
      log.warn("No authenticated user id yet — not publishing identity key", { host });
      return false;
    }
    const keyPair = await getOrCreateIdentityKeyPair(host, userId);
    return await publishIdentityKey(
      (data) => updateProfile({ username, ...data }),
      serverCopy,
      keyPair.publicKey,
    );
  } catch (err) {
    log.error("Failed to publish identity key", { host, error: String(err) });
    return false;
  }
}
