/**
 * Identity key store helpers — keyring wrappers, legacy host-only migration,
 * and permanent Android Keystore key-loss recovery.
 */

import { createLogger } from "@lib/logger";
import { importIdentityKeyPair } from "@lib/net/e2eeCrypto";
import { showToast } from "@lib/ui/toast";
import { voiceText } from "../../i18n/voice";
import { desktop } from "../../platform/desktop";

const log = createLogger("identity");

const ANDROID_KEY_LOST_MARKER = "Android Keystore key lost:"; // i18n-exempt: internal Rust-to-JS error marker prefix, never rendered in UI

/** Save the identity private-key blob for a host to the OS keyring. */
export async function saveIdentityKey(host: string, key: string): Promise<boolean> {
  return desktop.identity.saveKey(host, key);
}

/**
 * Load the identity private-key blob for a host, or null when nothing is
 * stored (a clean `load_identity_key` resolution with no value).
 *
 * A command REJECTION is rethrown, not swallowed to null: callers rely on that
 * distinction to abort instead of overwriting a merely locked keyring.
 */
export async function loadIdentityKey(host: string): Promise<string | null> {
  return desktop.identity.loadKey(host);
}

/** Delete the identity private key for a host from the OS keyring. */
export async function deleteIdentityKey(host: string): Promise<boolean> {
  return desktop.identity.deleteKey(host);
}

/**
 * Whether `err` reports permanent Android Keystore key loss (the hardware key
 * was wiped or replaced, so the sealed entry can never be decrypted again).
 * Always false for desktop keyring / transient errors.
 */
export function isPermanentAndroidKeyLoss(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(ANDROID_KEY_LOST_MARKER);
}

/**
 * Clear unopenable identity key entries after permanent Android Keystore key
 * loss and notify the user that a fresh voice encryption identity was created.
 */
export async function recoverLostAndroidIdentityKey(host: string, scope: string): Promise<void> {
  log.error(
    "Android Keystore key permanently lost — clearing unreadable identity key to regenerate",
    { host, scope },
  );
  await deleteIdentityKey(scope);
  await deleteIdentityKey(host);
  showToast(voiceText("identity.keystoreReset"), "warning");
}

/**
 * One-time migration for installs from before keys were scoped by user id:
 * adopts the host-only `identity:{host}` entry into `scope` (`{userId}@{host}`)
 * and deletes the legacy entry once the scoped save succeeds.
 */
export async function migrateLegacyIdentityKey(
  host: string,
  scope: string,
): Promise<CryptoKeyPair | null> {
  const legacyBlob = await loadIdentityKey(host);
  if (!legacyBlob) {
    return null;
  }
  let keyPair: CryptoKeyPair;
  try {
    keyPair = await importIdentityKeyPair(legacyBlob);
  } catch (err) {
    log.error("Legacy identity key is corrupt — generating fresh instead of migrating", {
      host,
      error: String(err),
    });
    return null;
  }
  if (await saveIdentityKey(scope, legacyBlob)) {
    await deleteIdentityKey(host);
  } else {
    log.error(
      "Failed to migrate legacy identity key to the scoped account — leaving the legacy " +
        "key in place so the next launch can retry",
      { host },
    );
  }
  return keyPair;
}
