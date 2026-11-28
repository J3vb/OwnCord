/**
 * Keeps the chat density classes right while the main page is up: Log is
 * drawn only in Command Deck on a desktop, so a window that moves onto or off
 * the phone layout applies the stored density again.
 */
import { Disposable } from "@lib/disposable";
import { applyChatDensityClasses } from "@lib/prefs/chatDensity";
import { onPhoneLayoutChange } from "@lib/ui/bottomSheet";

/** Applies the density now and on every phone layout change; the returned
 *  function stops listening. */
export function watchChatDensity(): () => void {
  const owner = new Disposable();
  applyChatDensityClasses();
  onPhoneLayoutChange(applyChatDensityClasses, owner.signal);
  return () => owner.destroy();
}
