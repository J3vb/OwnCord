// The app process. Lifted verbatim from `settings/AdvancedTab.ts`'s "Clear &
// Restart".
//
// The process plugin stays a dynamic `import()`: it is not part of the
// startup chunk today, and this registry is statically reachable from the
// entry.
import { invoke } from "@tauri-apps/api/core";
import { isAndroidHost } from "@lib/hostPlatform";
import { invokeOrThrow } from "./nativeInvoke";
import type { AppProcess } from "../contracts/appProcess";

export function createAppProcess(reload: () => void = () => window.location.reload()): AppProcess {
  return {
    async relaunch(): Promise<void> {
      if (isAndroidHost()) {
        reload();
        return;
      }
      // The restart copies this process's `--minimized`; ask the host to show
      // the window next time. A failure only risks a hidden restart.
      try {
        await invoke("show_next_launch");
      } catch {
        // The relaunch itself still goes ahead.
      }
      try {
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      } catch (err) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    },
    async reportReady(): Promise<void> {
      await invokeOrThrow("frontend_ready");
    },
  };
}

export const appProcess: AppProcess = createAppProcess();
