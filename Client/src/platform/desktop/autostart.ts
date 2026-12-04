// Launch on login, through the native autostart plugin. Lifted verbatim from
// `settings/AdvancedTab.ts`'s "Launch on Login" row; the row's
// read-back race guard is behaviour and stays in the tab.
//
// The plugin stays a dynamic `import()`: it is not part of the startup chunk
// today, and this registry is statically reachable from the entry.
import type { Autostart } from "../contracts/updater";
import { isAndroidHost } from "@lib/hostPlatform";
import { tryInvoke } from "./nativeInvoke";

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export const autostart: Autostart = {
  get available(): boolean {
    return !isAndroidHost();
  },
  async isEnabled(): Promise<boolean> {
    if (isAndroidHost()) return false;
    try {
      const { isEnabled } = await import("@tauri-apps/plugin-autostart");
      return await isEnabled();
    } catch (err) {
      throw toError(err);
    }
  },
  async enable(): Promise<void> {
    if (isAndroidHost()) return;
    try {
      const { enable } = await import("@tauri-apps/plugin-autostart");
      await enable();
    } catch (err) {
      throw toError(err);
    }
    // The plugin writes the Linux login entry with the app's path unquoted:
    // the host quotes it (a no-op elsewhere). The entry exists either way,
    // and the host retries at the next start, so a failure is not the toggle's.
    await tryInvoke("autostart_fix_entry");
  },
  async disable(): Promise<void> {
    if (isAndroidHost()) return;
    try {
      const { disable } = await import("@tauri-apps/plugin-autostart");
      await disable();
    } catch (err) {
      throw toError(err);
    }
  },
};
