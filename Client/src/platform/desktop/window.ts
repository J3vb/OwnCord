// The native window operations `lib/prefs/windowState.ts`'s off-screen guard needs.
// Lifted verbatim; the guard itself is behaviour and stays there.
//
// The window API stays a dynamic `import()`: it is its own lazy chunk today,
// and this registry is statically reachable from the entry.
import type { WindowControl } from "../contracts/window";
import { isAndroidHost } from "@lib/hostPlatform";
import { createLogger } from "@lib/logger";
import { noteWebviewZoom } from "./webviewZoom";

const log = createLogger("window");

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export const windowControl: WindowControl = {
  get available(): boolean {
    return !isAndroidHost();
  },
  async isMaximized() {
    if (isAndroidHost()) return false;
    try {
      return await (await import("@tauri-apps/api/window")).getCurrentWindow().isMaximized();
    } catch (err) {
      throw toError(err);
    }
  },
  async availableMonitors() {
    if (isAndroidHost()) return [];
    try {
      return await (await import("@tauri-apps/api/window")).availableMonitors();
    } catch (err) {
      throw toError(err);
    }
  },
  async outerPosition() {
    if (isAndroidHost()) return { x: 0, y: 0 };
    try {
      return await (await import("@tauri-apps/api/window")).getCurrentWindow().outerPosition();
    } catch (err) {
      throw toError(err);
    }
  },
  async outerSize() {
    if (isAndroidHost()) return { width: 0, height: 0 };
    try {
      return await (await import("@tauri-apps/api/window")).getCurrentWindow().outerSize();
    } catch (err) {
      throw toError(err);
    }
  },
  async center() {
    if (isAndroidHost()) return;
    try {
      await (await import("@tauri-apps/api/window")).getCurrentWindow().center();
    } catch (err) {
      throw toError(err);
    }
  },
  async setFullscreen(on: boolean, label?: string) {
    if (isAndroidHost()) return;
    try {
      const { getCurrentWindow, Window } = await import("@tauri-apps/api/window");
      const win = label === undefined ? getCurrentWindow() : await Window.getByLabel(label);
      await win?.setFullscreen(on);
    } catch (err) {
      throw toError(err);
    }
  },
  async setZoom(scale: number) {
    if (isAndroidHost()) return false;
    try {
      await (await import("@tauri-apps/api/webview")).getCurrentWebview().setZoom(scale);
      noteWebviewZoom(scale);
      return true;
    } catch (err) {
      log.warn("webview zoom failed", { error: String(err) });
      return false;
    }
  },
};
