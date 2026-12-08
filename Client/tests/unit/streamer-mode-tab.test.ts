// The Streamer mode settings tab and its keybind action.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Disposable } from "../../src/lib/disposable";
import {
  STREAMER_MODE_PREF,
  isStreamerModeActive,
  resetStreamerModeForTest,
  setStreamerModeAuto,
  startStreamerMode,
  streamerModeManual,
} from "../../src/lib/prefs/streamerMode";
import { savePref } from "../../src/lib/prefs/preferences";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/ui/toast", () => ({ showToast }));

const { buildStreamerModeTab } = await import("../../src/features/settings/StreamerModeTab");
const { toggleStreamerMode } = await import("../../src/features/streamer-mode/streamerToggle");

describe("Streamer mode tab", () => {
  let owner: Disposable;

  beforeEach(() => {
    localStorage.clear();
    resetStreamerModeForTest();
    showToast.mockClear();
    owner = new Disposable();
    startStreamerMode(owner.signal);
  });

  afterEach(() => {
    owner.destroy();
  });

  const status = (tab: HTMLElement): string =>
    tab.querySelector('[data-testid="streamer-status"]')?.textContent ?? "";

  it("shows the switch and the automatic rows, with share and OBS on by default", () => {
    const tab = buildStreamerModeTab(owner.signal);
    const toggles = [...tab.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(toggles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Streamer mode",
      "While I share my screen",
      "While OBS is running",
    ]);
    expect(toggles.map((t) => t.getAttribute("aria-checked"))).toEqual(["false", "true", "true"]);
    expect(status(tab)).toBe("Off now.");
  });

  it("the switch turns streamer mode on, and the status says so", () => {
    const tab = buildStreamerModeTab(owner.signal);
    tab.querySelector<HTMLElement>('[role="switch"]')!.click();
    expect(streamerModeManual()).toBe(true);
    expect(document.documentElement.classList.contains("streamer-mode")).toBe(true);
    expect(status(tab)).toBe("On now.");
  });

  it("says when an automatic reason holds it on", () => {
    const tab = buildStreamerModeTab(owner.signal);
    setStreamerModeAuto(true);
    expect(status(tab)).toMatch(/^On now, turned on automatically/);
  });

  it("the keybind flips the switch and says what it did", () => {
    toggleStreamerMode();
    expect(isStreamerModeActive()).toBe(true);
    expect(showToast).toHaveBeenLastCalledWith("Streamer mode on");
    toggleStreamerMode();
    expect(isStreamerModeActive()).toBe(false);
    expect(showToast).toHaveBeenLastCalledWith("Streamer mode off");
  });

  it("the keybind says it stays on while sharing or OBS holds it", () => {
    savePref(STREAMER_MODE_PREF, true);
    setStreamerModeAuto(true);
    toggleStreamerMode();
    expect(isStreamerModeActive()).toBe(true);
    expect(showToast).toHaveBeenLastCalledWith(
      "Streamer mode stays on while you share your screen or OBS is running",
    );
  });
});
