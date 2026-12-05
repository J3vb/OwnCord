/**
 * The signed-in Settings overlay, kept off the sign-in path: it is built on the
 * first open (it reads the open flag and any requested tab when it mounts), and
 * its code is fetched once the page has settled so that open is quick.
 */
import { Disposable } from "@lib/disposable";
import { setOwnedTimeout } from "@lib/dom";
import type { MountableComponent } from "@lib/text/safeRender";
import { createLazyScreen } from "@lib/ui/lazyScreen";
import { closeSettings, uiStore } from "@stores/ui.store";
import type { SettingsMountDeps } from "./mountSettings";

const settingsScreen = createLazyScreen("settings", () => import("./mountSettings"));

export const SETTINGS_PRELOAD_MS = 5000;

export function createLazyAccountSettings(deps: SettingsMountDeps): MountableComponent {
  let container: Element | null = null;
  let overlay: MountableComponent | null = null;
  let loading = false;
  const owner = new Disposable();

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
        overlay = screen.createAccountSettingsOverlay(deps);
        overlay.mount(container);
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
