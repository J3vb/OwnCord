/**
 * The update version the user put off (Later, or Dismiss on its install
 * banner) on the phone card, kept across restarts and server switches; the
 * phone's menu dot and drawer row bring it back, and the desktop banner, which
 * has neither, keeps a put-off for its page only. A phone kills a
 * backgrounded app and a server switch remounts the main page, and neither
 * should bring the same offer back. A newer version is a new offer and shows;
 * Settings > Check for updates shows it again and forgets the put-off.
 *
 * One value for the device, not per server: it is this install's update, and
 * every server offers the same release of it.
 */

import { loadPref, removeStored, savePref, STORAGE_PREFIX } from "@lib/prefs/preferences";

export const DISMISSED_UPDATE_PREF = "updateDismissedVersion";

/** The version put off, or null. */
export function loadDismissedUpdate(): string | null {
  const version = loadPref<string>(DISMISSED_UPDATE_PREF, "");
  return version === "" ? null : version;
}

/** Remember `version` as put off, or forget the put-off with null. */
export function saveDismissedUpdate(version: string | null): void {
  if (version === null) removeStored(STORAGE_PREFIX + DISMISSED_UPDATE_PREF);
  else savePref(DISMISSED_UPDATE_PREF, version);
}
