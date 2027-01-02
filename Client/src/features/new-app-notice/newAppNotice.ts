/**
 * Tells a desktop user once that there is a new OwnCord app. Any close, the
 * download button included, stores that it was seen, so it never shows again;
 * a page torn down under it leaves it for the next page. The browser and the
 * Android app have no new app to go to, and neither has Linux on ARM.
 */

import type { MountableComponent } from "../../lib/text/safeRender";
import { isLinuxDesktop, isWindowsDesktop } from "../../lib/hostOs";
import { createLogger } from "../../lib/logger";
import { loadPref, savePref } from "../../lib/prefs/preferences";
import { NEW_APP_NOTICE_PREF } from "../../lib/prefs/newAppNoticePref";
import type { NewAppNoticeDialog } from "./NewAppNoticeDialog";

const log = createLogger("new-app-notice");

/** Whether the new app has a download for this PC. WebKitGTK reports the
 *  kernel's machine in `navigator.platform`: "Linux x86_64", "Linux aarch64". */
function newAppRunsHere(): boolean {
  if (isWindowsDesktop()) return true;
  return isLinuxDesktop() && navigator.platform === "Linux x86_64";
}

/** Whether the notice still waits to be shown and closed. */
export function newAppNoticePending(): boolean {
  return newAppRunsHere() && !loadPref<boolean>(NEW_APP_NOTICE_PREF, false);
}

export function createNewAppNotice(): MountableComponent {
  let destroyed = false;
  let dialog: NewAppNoticeDialog | null = null;

  async function run(container: Element): Promise<void> {
    if (!newAppNoticePending()) return;
    // The dialog loads only on the start that shows it.
    const { showNewAppNoticeDialog } = await import("./NewAppNoticeDialog");
    if (destroyed || dialog !== null || !newAppNoticePending()) return;
    dialog = showNewAppNoticeDialog(container, () => {
      dialog = null;
      savePref(NEW_APP_NOTICE_PREF, true);
    });
  }

  return {
    mount(container: Element): void {
      void run(container).catch((err: unknown) => {
        log.warn("New app notice failed", { error: String(err) });
      });
    },
    destroy(): void {
      destroyed = true;
      dialog?.destroy();
      dialog = null;
    },
  };
}
