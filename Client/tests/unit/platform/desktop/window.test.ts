import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearHost, hostAndroidApp, hostDesktopApp } from "../../../helpers/androidHost";
import { loggerMock } from "../../../helpers/loggerMock";

const h = vi.hoisted(() => ({
  isMaximized: vi.fn(),
  availableMonitors: vi.fn(),
  outerPosition: vi.fn(),
  outerSize: vi.fn(),
  center: vi.fn(),
  setFullscreen: vi.fn(),
  getByLabel: vi.fn(),
  setZoom: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: h.isMaximized,
    outerPosition: h.outerPosition,
    outerSize: h.outerSize,
    center: h.center,
    setFullscreen: h.setFullscreen,
  }),
  Window: {
    getByLabel: h.getByLabel,
  },
  availableMonitors: h.availableMonitors,
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    setZoom: h.setZoom,
  }),
}));

vi.mock("@lib/logger", () => loggerMock());

import { windowControl } from "../../../../src/platform/desktop/window";
import { initWindowState } from "../../../../src/lib/prefs/windowState";

describe("desktop windowControl Android and IPC guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hostDesktopApp();
  });

  afterEach(() => {
    clearHost();
  });

  it("reports available=true on desktop and live available=false on Android", () => {
    expect(windowControl.available).toBe(true);
    hostAndroidApp();
    expect(windowControl.available).toBe(false);
    hostDesktopApp();
    expect(windowControl.available).toBe(true);
  });

  it("short-circuits every window IPC call on Android without calling Tauri", async () => {
    hostAndroidApp();

    await expect(windowControl.isMaximized()).resolves.toBe(false);
    await expect(windowControl.availableMonitors()).resolves.toEqual([]);
    await expect(windowControl.outerPosition()).resolves.toEqual({ x: 0, y: 0 });
    await expect(windowControl.outerSize()).resolves.toEqual({ width: 0, height: 0 });
    await expect(windowControl.center()).resolves.toBeUndefined();
    await expect(windowControl.setFullscreen(true)).resolves.toBeUndefined();
    await expect(windowControl.setFullscreen(false, "owncord-popout-1")).resolves.toBeUndefined();
    await expect(windowControl.setZoom(1.25)).resolves.toBe(false);

    expect(h.isMaximized).not.toHaveBeenCalled();
    expect(h.availableMonitors).not.toHaveBeenCalled();
    expect(h.outerPosition).not.toHaveBeenCalled();
    expect(h.outerSize).not.toHaveBeenCalled();
    expect(h.center).not.toHaveBeenCalled();
    expect(h.setFullscreen).not.toHaveBeenCalled();
    expect(h.getByLabel).not.toHaveBeenCalled();
    expect(h.setZoom).not.toHaveBeenCalled();
  });

  it("initWindowState is a no-op on Android when windowControl is unavailable", async () => {
    hostAndroidApp();
    await expect(initWindowState()).resolves.toBeUndefined();
    expect(h.isMaximized).not.toHaveBeenCalled();
    expect(h.availableMonitors).not.toHaveBeenCalled();
  });

  it("wraps raw string rejections from window IPC calls in Error on desktop", async () => {
    h.isMaximized.mockRejectedValueOnce("raw window failure");
    await expect(windowControl.isMaximized()).rejects.toThrow("raw window failure");

    h.availableMonitors.mockRejectedValueOnce("raw monitor failure");
    await expect(windowControl.availableMonitors()).rejects.toThrow("raw monitor failure");

    h.outerPosition.mockRejectedValueOnce("raw pos failure");
    await expect(windowControl.outerPosition()).rejects.toThrow("raw pos failure");

    h.outerSize.mockRejectedValueOnce("raw size failure");
    await expect(windowControl.outerSize()).rejects.toThrow("raw size failure");

    h.center.mockRejectedValueOnce("raw center failure");
    await expect(windowControl.center()).rejects.toThrow("raw center failure");

    h.getByLabel.mockRejectedValueOnce("raw label failure");
    await expect(windowControl.setFullscreen(true, "popout")).rejects.toThrow("raw label failure");
  });
});
