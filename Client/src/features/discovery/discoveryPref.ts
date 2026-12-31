/** Whether the connect page offers Discover; off, the server list is never downloaded. */

import { loadPref } from "@lib/prefs/preferences";

export const SHOW_DISCOVERY_PREF = "showServerDiscovery";
export const SHOW_DISCOVERY_DEFAULT = true;

/** The web client belongs to the one server that serves it. */
export function hasDiscovery(): boolean {
  return !__OWNCORD_WEB__;
}

export function showDiscovery(): boolean {
  return hasDiscovery() && loadPref<boolean>(SHOW_DISCOVERY_PREF, SHOW_DISCOVERY_DEFAULT);
}
