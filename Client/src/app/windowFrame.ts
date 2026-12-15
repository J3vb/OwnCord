// Windows and Linux: the main window has no system frame, so the page draws the
// title bar (`features/window-frame/titleBar.ts`). Imported lazily so it stays
// out of the startup closure; the web build and Android never install it.
import { isLinuxDesktop, isWindowsDesktop } from "@lib/hostOs";
import { createLogger } from "@lib/logger";

const log = createLogger("windowFrame");

export function installWindowFrame(): void {
  if (!isWindowsDesktop() && !isLinuxDesktop()) return;
  void import("../features/window-frame/titleBar")
    .then((m) => m.installTitleBar())
    .catch((err: unknown) => log.error("title bar failed to load", err));
}
