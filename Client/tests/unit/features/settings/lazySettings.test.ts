// The signed-in page builds Settings on its first open, not at sign-in. These
// pin the ways that open can go wrong: a request made before the overlay's
// code arrived, a page torn down while it loads, and a load that fails.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsMountDeps } from "../../../../src/features/settings/mountSettings";
import { closeSettings, openSettings, uiStore } from "../../../../src/stores/ui.store";

const { overlays, failNextLoad, throwNextBuild, loads, toasts } = vi.hoisted(() => ({
  overlays: [] as Array<{ mount: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }>,
  failNextLoad: { value: false },
  throwNextBuild: { value: false },
  loads: { count: 0 },
  toasts: [] as string[],
}));

vi.mock("../../../../src/features/settings/mountSettings", () => ({
  createAccountSettingsOverlay: vi.fn(() => {
    const overlay = {
      mount: vi.fn((root: Element) => {
        if (throwNextBuild.value) {
          throwNextBuild.value = false;
          throw new Error("build failed");
        }
        const el = document.createElement("div");
        el.className = "settings-overlay";
        el.dataset.tab = uiStore.getState().settingsTab ?? "";
        root.appendChild(el);
      }),
      destroy: vi.fn(),
    };
    overlays.push(overlay);
    return overlay;
  }),
}));
vi.mock("@lib/logger", async () => (await import("../../../helpers/loggerMock")).loggerMock());
vi.mock("@lib/ui/toast", () => ({ showToast: (text: string) => toasts.push(text) }));
// The real loader toasts and resolves null on a failed import; stand in for that.
vi.mock("@lib/ui/lazyScreen", () => ({
  createLazyScreen: (_name: string, importer: () => Promise<unknown>) => ({
    load: () => {
      loads.count++;
      if (!failNextLoad.value) return importer();
      failNextLoad.value = false;
      return Promise.resolve(null);
    },
  }),
}));

const { createLazyAccountSettings, SETTINGS_PRELOAD_MS } =
  await import("../../../../src/features/settings/lazySettings");

function mountOnPage(): { settings: ReturnType<typeof createLazyAccountSettings>; root: Element } {
  const root = document.createElement("div");
  const settings = createLazyAccountSettings({} as SettingsMountDeps);
  settings.mount(root);
  return { settings, root };
}

describe("Settings on the signed-in page", () => {
  afterEach(() => {
    vi.useRealTimers();
    closeSettings();
    uiStore.flush();
    overlays.length = 0;
    loads.count = 0;
    toasts.length = 0;
  });

  it("is not built at sign-in, and opens on the tab a request named before its code arrived", async () => {
    const { settings, root } = mountOnPage();
    await vi.dynamicImportSettled();
    expect(overlays).toHaveLength(0);

    openSettings("Safety");
    uiStore.flush();
    await vi.dynamicImportSettled();

    expect(overlays).toHaveLength(1);
    expect(root.querySelector<HTMLElement>(".settings-overlay")?.dataset.tab).toBe("Safety");
    closeSettings();
    openSettings("About");
    uiStore.flush();
    await vi.dynamicImportSettled();
    expect(overlays).toHaveLength(1);

    settings.destroy?.();
    expect(overlays[0]!.destroy).toHaveBeenCalledOnce();
  });

  it("mounts nothing when the page is torn down while the code loads", async () => {
    const { settings, root } = mountOnPage();
    openSettings();
    uiStore.flush();
    settings.destroy?.();
    await vi.dynamicImportSettled();

    expect(overlays).toHaveLength(0);
    expect(root.childElementCount).toBe(0);
  });

  it("closes Settings after a failed load, so the next open tries again", async () => {
    const { settings, root } = mountOnPage();
    failNextLoad.value = true;
    openSettings();
    uiStore.flush();
    await vi.dynamicImportSettled();
    await Promise.resolve();

    expect(uiStore.getState().settingsOpen).toBe(false);
    expect(overlays).toHaveLength(0);

    openSettings();
    uiStore.flush();
    await vi.dynamicImportSettled();
    expect(overlays).toHaveLength(1);
    expect(root.querySelector(".settings-overlay")).not.toBeNull();
    settings.destroy?.();
  });

  it("fetches its code once the page has settled, without building it", async () => {
    vi.useFakeTimers();
    const { settings } = mountOnPage();
    vi.advanceTimersByTime(SETTINGS_PRELOAD_MS - 1);
    expect(loads.count).toBe(0);
    vi.advanceTimersByTime(1);
    expect(loads.count).toBe(1);
    await vi.dynamicImportSettled();
    expect(overlays).toHaveLength(0);
    settings.destroy?.();
  });

  it("fetches nothing for a page torn down before it settled", () => {
    vi.useFakeTimers();
    const { settings } = mountOnPage();
    settings.destroy?.();
    vi.advanceTimersByTime(SETTINGS_PRELOAD_MS);
    expect(loads.count).toBe(0);
  });

  it("closes Settings when building it throws, so the next open tries again", async () => {
    const { settings, root } = mountOnPage();
    throwNextBuild.value = true;
    openSettings();
    uiStore.flush();
    await vi.dynamicImportSettled();

    expect(uiStore.getState().settingsOpen).toBe(false);
    expect(overlays[0]!.destroy).toHaveBeenCalledOnce();
    expect(toasts).toHaveLength(1);

    openSettings();
    uiStore.flush();
    await vi.dynamicImportSettled();
    expect(overlays).toHaveLength(2);
    expect(root.querySelector(".settings-overlay")).not.toBeNull();
    settings.destroy?.();
    expect(overlays[1]!.destroy).toHaveBeenCalledOnce();
  });

  it("builds nothing when Settings closed again while its code loaded", async () => {
    const { settings, root } = mountOnPage();
    openSettings();
    uiStore.flush();
    closeSettings();
    uiStore.flush();
    await vi.dynamicImportSettled();

    expect(overlays).toHaveLength(0);
    expect(root.childElementCount).toBe(0);

    openSettings("About");
    uiStore.flush();
    await vi.dynamicImportSettled();
    expect(root.querySelector<HTMLElement>(".settings-overlay")?.dataset.tab).toBe("About");
    settings.destroy?.();
  });
});
