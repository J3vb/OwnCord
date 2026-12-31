/** Whether the connect page shows the Discover tab; off, the server list is never downloaded. */

import { isAndroidApp } from "@lib/hostOs";
import { loadPref } from "@lib/prefs/preferences";

export const SHOW_DISCOVERY_PREF = "showServerDiscovery";
export const SHOW_DISCOVERY_DEFAULT = true;

/** The web client belongs to the one server that serves it, and the phone page has no tabs. */
export function hasDiscovery(): boolean {
  return !__OWNCORD_WEB__ && !isAndroidApp();
}

export function showDiscovery(): boolean {
  return hasDiscovery() && loadPref<boolean>(SHOW_DISCOVERY_PREF, SHOW_DISCOVERY_DEFAULT);
}
