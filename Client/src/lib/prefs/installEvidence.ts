import { DECK_SWITCH_PREF } from "./deckSwitch";
import { NEW_APP_NOTICE_PREF } from "./newAppNoticePref";
import { STORAGE_PREFIX, storedKeys } from "./preferences";

/** The screen layout key and the markers of the Command Deck move and of the
 *  new app's notice: the test harness seeds them alone, so they say nothing
 *  about an earlier install. */
const NOT_EVIDENCE = new Set([
  `${STORAGE_PREFIX}screenLayout`,
  STORAGE_PREFIX + DECK_SWITCH_PREF,
  STORAGE_PREFIX + NEW_APP_NOTICE_PREF,
]);

/** Whether this storage was used by an earlier launch. Read once, at
 *  startup, before anything writes. */
export function hasInstallEvidence(): boolean {
  return storedKeys().some((key) => key.startsWith("owncord:") && !NOT_EVIDENCE.has(key));
}
