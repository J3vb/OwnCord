// The native app metadata. Lifted verbatim from `settings/LogsTab.ts`.
//
// The app API stays a dynamic `import()`: it is its own lazy chunk today, and
// this registry is statically reachable from the entry.
import type { AppMetadata } from "../contracts/appMetadata";

export const appMetadata: AppMetadata = {
  async getVersion(): Promise<string> {
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      return await getVersion();
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  },
};
