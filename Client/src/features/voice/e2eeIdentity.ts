// Voice E2EE identity and key ownership — extracted from livekitE2EE.ts.
// Owns this client's long-term identity keypair (F3 TOFU: loaded from the OS
// keyring, cached per host+user scope, used to sign ephemeral announces) and
// holds the session's ephemeral ECDH keypair. E2EEManager decides when the
// ephemeral keypair is published or cleared; this module is where it lives.
import { computeKeyFingerprint, exportPublicKey, signEphemeralKey } from "../../lib/net/e2eeCrypto";
import { getOrCreateIdentityKeyPair } from "../connection/identity";
import { authStore } from "../../stores/auth.store";
import { createLogger } from "../../lib/logger";
import { localVideoDecode } from "./decodeCaps";

// Same logger tag as before the extraction, so the E2EE log lines are unchanged.
const log = createLogger("livekitE2EE");

/** Decode a base64 raw-key string to bytes for sign/verify. Throws on bad
 *  input (callers verifying a peer key already run inside try/catch). */
export function rawFromBase64(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** A voice_e2ee_announce payload: always signed since protocol epoch 2. */
export interface SignedAnnounce {
  public_key: string;
  signature: string;
  identity_public_key: string;
  video_decode: readonly string[];
  key_slots: true;
  bound_offers: true;
}

export interface E2EEIdentityDeps {
  getServerHost: () => string | null;
}

export class E2EEIdentity {
  /** Ephemeral ECDH P-256 keypair for the current voice session. */
  ecdhKeyPair: CryptoKeyPair | null = null;
  /** This client's long-term ECDSA identity keypair (F3 TOFU), used to sign our
   *  ephemeral announces. Loaded lazily from the OS keyring, cached per session. */
  private _identityKeyPair: CryptoKeyPair | null = null;
  private _identityScope: string | null = null;
  private _identityGeneration = 0;

  constructor(private readonly deps: E2EEIdentityDeps) {}

  /** Load (once per session) this client's long-term identity keypair from the
   *  OS keyring so we can sign ephemeral announces. Returns null when there is
   *  no server host (identity is host-scoped) OR no authenticated user id yet
   *  (identity is host+user scoped) — there is then nothing to sign the
   *  announce with, so none is sent. A missing user
   *  id must never fall back to a placeholder scope like `?? 0`:
   *  `getOrCreateIdentityKeyPair` would mint (or migrate-and-DELETE the real
   *  legacy key into) a bogus `host:0` keyring account, and a later
   *  authenticated call would then mint a second, different keypair under
   *  `host:<realId>` — so the published key and the announce signing key
   *  permanently disagree and every peer's verifyPeerAnnounce reports a false
   *  MITM "mismatch" (see identity.ts's `identityKeyPairCache` doc). */
  private async ensureIdentityKeyPair(): Promise<CryptoKeyPair | null> {
    const host = this.deps.getServerHost();
    if (host === null) return null;
    const myUserId = authStore.getState().user?.id;
    if (myUserId === undefined) {
      log.warn(
        "E2EE: no authenticated user id yet — not announcing rather than scoping under a placeholder id",
      );
      return null;
    }
    const scope = `${myUserId}@${host}`;
    if (this._identityKeyPair && this._identityScope === scope) return this._identityKeyPair;
    const generation = this._identityGeneration;
    const pair = await getOrCreateIdentityKeyPair(host, myUserId);
    if (
      generation !== this._identityGeneration ||
      host !== this.deps.getServerHost() ||
      myUserId !== authStore.getState().user?.id
    ) {
      return null;
    }
    this._identityKeyPair = pair;
    this._identityScope = scope;
    return pair;
  }

  /** Identity keys are host-scoped — the session drops the cached keypair when
   *  the host changes (and on cleanupAll) so we never sign an announce with
   *  another host's identity key. */
  clearIdentityKeyPair(): void {
    this._identityGeneration++;
    this._identityKeyPair = null;
    this._identityScope = null;
  }

  /** Our own safety number: the fingerprint of the identity key we sign
   *  announces with, which is what a peer sees as our safety number. Null when
   *  no identity key is loaded (no announce went out). */
  async safetyNumber(): Promise<string | null> {
    const pair = this._identityKeyPair;
    if (pair === null) return null;
    try {
      return await computeKeyFingerprint(pair.publicKey);
    } catch (err) {
      log.warn("E2EE: could not compute own safety number", err);
      return null;
    }
  }

  /** The signed-in user's id; 0 when there is none yet. */
  myUserId(): number {
    return authStore.getState().user?.id ?? 0;
  }

  /** Build the voice_e2ee_announce payload, signing the ephemeral public key
   *  with our identity key (F3). The payload also carries that identity key's
   *  public half as `identity_public_key`: the `auth` frame cannot (the user id
   *  that scopes the key only arrives in `auth_ok`, so the first connection of
   *  an app start goes without it), while by the time we announce the user id is
   *  known. The server prefers this key over the auth-frame one. Null when the
   *  key cannot be signed: since protocol epoch 2 the server refuses an unsigned
   *  announce, so the caller treats null as a failed key exchange. */
  async buildAnnouncePayload(ephemeralPubBase64: string): Promise<SignedAnnounce | null> {
    // Started before the key load so the load's staleness guards see the same
    // ordering as before the decode list became async.
    const decoding = localVideoDecode();
    const signed = await this.signEphemeral(ephemeralPubBase64);
    const video_decode = await decoding;
    if (signed === null) return null;
    return {
      public_key: ephemeralPubBase64,
      signature: signed.signature,
      identity_public_key: signed.identityPublicKey,
      video_decode,
      key_slots: true,
      bound_offers: true,
    };
  }

  /** The identity-key signature over the ephemeral key and the public half
   *  that verifies it, or null when there is no key to sign with or signing
   *  fails. */
  private async signEphemeral(
    ephemeralPubBase64: string,
  ): Promise<{ signature: string; identityPublicKey: string } | null> {
    try {
      const idKeyPair = await this.ensureIdentityKeyPair();
      if (!idKeyPair) return null;
      const myUserId = authStore.getState().user?.id ?? 0;
      const ephemeralRaw = rawFromBase64(ephemeralPubBase64);
      const signature = await signEphemeralKey(idKeyPair.privateKey, myUserId, ephemeralRaw);
      // The same key that signed: a peer verifies the signature against it.
      const identityPublicKey = await exportPublicKey(idKeyPair.publicKey);
      return { signature, identityPublicKey };
    } catch (err) {
      log.error("E2EE: failed to sign announce — not announcing", err);
      return null;
    }
  }
}
