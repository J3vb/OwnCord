/**
 * The phone's key store lost the key the voice identity key was sealed under:
 * telling that error apart, and telling the user a new key was made.
 */
import { authStore } from "@stores/auth.store";
import { showToastWhenReady } from "@lib/ui/toast";
import { voiceText } from "../../i18n/voice";

// Starts the error `load_identity_key` gives when the phone's key store lost
// the key a value was sealed under (`ANDROID_KEY_LOST_PREFIX` in
// `secret_store.rs`): that value can never be read again. Every other read
// error may pass, and aborts as before.
const KEY_STORE_LOST = "load_identity_key failed: Android Keystore key lost:"; // i18n-exempt: error marker from the native side, never rendered

/** Whether `err` says the phone's key store can never open this value again. */
export function isKeyStoreLost(err: unknown): boolean {
  return (err instanceof Error ? err.message : String(err)).startsWith(KEY_STORE_LOST);
}

/**
 * Tell the user this account has a new voice identity key. Held until the
 * main page can show it, and only while this sign-in lasts: a notice held
 * for a sign-in that was left would name the wrong account.
 */
export function noticeIdentityKeyReset(): void {
  const token = authStore.getState().token;
  const sameSignIn = (): boolean => token !== null && authStore.getState().token === token;
  showToastWhenReady(voiceText("identity.keyStoreReset"), "warning", sameSignIn);
}
