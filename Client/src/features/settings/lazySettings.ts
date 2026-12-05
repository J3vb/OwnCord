/**
 * The signed-in Settings overlay, kept off the sign-in path: it is built on the
 * first open (it reads the open flag and any requested tab when it mounts), and
 * its code is fetched once the page has settled so that open is quick.
 */
import { Disposable } from "@lib/disposable";
import { setOwnedTimeout } from "@lib/dom";
import { createLogger } from "@lib/logger";
import type { MountableComponent } from "@lib/text/safeRender";
import { createLazyScreen } from "@lib/ui/lazyScreen";
import { showToast } from "@lib/ui/toast";
import { closeSettings, uiStore } from "@stores/ui.store";
import { shellText } from "../../i18n/shell";
import type { SettingsMountDeps } from "./mountSettings";

const log = createLogger("settings");

const settingsScreen = createLazyScreen("settings", () => import("./mountSettings"));

export const SETTINGS_PRELOAD_MS = 5000;

export function createLazyAccountSettings(deps: SettingsMountDeps): MountableComponent {
  let container: Element | null = null;
  let overlay: MountableComponent | null = null;
  let loading = false;
  const owner = new Disposable();

  // A build that throws must not leave Settings marked open with nothing shown.
  const build = (screen: typeof import("./mountSettings"), target: Element): void => {
    let built: MountableComponent | null = null;
    try {
      built = screen.createAccountSettingsOverlay(deps);
      built.mount(target);
      overlay = built;
    } catch (err) {
      log.error("Settings could not be built", { error: String(err) });
      built?.destroy?.();
      showToast(shellText("common.openFailed"), "error");
      closeSettings();
    }
  };

  const ensure = (): void => {
    if (overlay !== null || loading || owner.signal.aborted) return;
    loading = true;
    void settingsScreen
      .load(() => !owner.signal.aborted)
      .then((screen) => {
        loading = false;
        if (owner.signal.aborted || container === null) return;
        if (screen === null) {
          // Let the next open try again instead of leaving Settings marked open.
          closeSettings();
          return;
        }
        // Closed while the code loaded (Escape, Back): the next open builds it.
        if (!uiStore.getState().settingsOpen) return;
        build(screen, container);
      });
  };

  return {
    mount(target: Element): void {
      container = target;
      owner.onStoreChange(
        uiStore,
        (s) => s.settingsOpen,
        (open) => {
          if (open) ensure();
        },
      );
      if (uiStore.getState().settingsOpen) ensure();
      // A failed preload stays quiet; the first open tries again and reports.
      setOwnedTimeout(
        owner.signal,
        () => void settingsScreen.load(() => false),
        SETTINGS_PRELOAD_MS,
      );
    },
    destroy(): void {
      owner.destroy();
      overlay?.destroy?.();
      overlay = null;
      container = null;
    },
  };
}
