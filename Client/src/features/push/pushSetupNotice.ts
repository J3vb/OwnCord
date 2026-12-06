/**
 * Once per device: when push to the closed app needs a push app (ntfy, or
 * another UnifiedPush distributor) and none is set up, a notice says so and
 * opens Settings > Notifications, where the row offers the install or the
 * choice. Without it the gap shows only as notifications that never arrive.
 * Shown once, whether it is acted on or closed; the row stays the place to
 * set it up later.
 */

import { loadPref, savePref } from "@lib/prefs/preferences";
import { showActionToast } from "@lib/ui/toast";
import { openSettings } from "@stores/ui.store";
import { desktop } from "../../platform/desktop";
import { pushNoticeText } from "../../i18n/pushNotice";
import { pushStore } from "./store";
import type { PushSetting } from "./store";

export const PUSH_SETUP_NOTICE_PREF = "pushSetupNoticeShown";

/** The settings that wait on the user to install or pick a push app. */
const NEEDS_PUSH_APP: ReadonlySet<PushSetting> = new Set<PushSetting>(["install", "choose"]);

const openNotifications = (): void => openSettings("Notifications"); // i18n-exempt: settings tab key

/** Starts watching the push state where this host has closed-app push;
 *  returns its teardown, which also takes a notice still showing away with
 *  the page. `open` opens Settings > Notifications. */
export function startPushSetupNotice(open: () => void = openNotifications): () => void {
  if (!desktop.pushRegistration.supported) return () => {};
  let close: (() => void) | null = null;

  const consider = (setting: PushSetting): void => {
    if (close !== null || !NEEDS_PUSH_APP.has(setting)) return;
    if (loadPref<boolean>(PUSH_SETUP_NOTICE_PREF, false)) return;
    savePref(PUSH_SETUP_NOTICE_PREF, true);
    close = showActionToast(
      pushNoticeText("setupNotice"),
      "info",
      { label: pushNoticeText("setupAction"), run: open },
      Infinity,
      { closable: true },
    );
  };

  const unsubscribe = pushStore.subscribeSelector((s) => s.setting, consider);
  consider(pushStore.getState().setting);
  return () => {
    unsubscribe();
    close?.();
    close = null;
  };
}
