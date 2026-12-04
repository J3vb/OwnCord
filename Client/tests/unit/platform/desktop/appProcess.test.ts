import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearHost, hostAndroidApp, hostDesktopApp } from "../../../helpers/androidHost";

const { invoke, relaunch } = vi.hoisted(() => ({
  invoke: vi.fn(),
  relaunch: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));

import { appProcess, createAppProcess } from "../../../../src/platform/desktop/appProcess";

describe("desktop appProcess.relaunch", () => {
  const reload = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValue(undefined);
    relaunch.mockResolvedValue(undefined);
    hostDesktopApp();
  });

  afterEach(() => {
    clearHost();
  });

  it("reloads the webview on Android instead of calling plugin-process relaunch", async () => {
    hostAndroidApp();
    await createAppProcess(reload).relaunch();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("calls show_next_launch and plugin-process relaunch on desktop", async () => {
    await appProcess.relaunch();
    expect(invoke).toHaveBeenCalledWith("show_next_launch");
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("wraps raw string rejections from plugin-process relaunch in Error on desktop", async () => {
    relaunch.mockRejectedValueOnce("process exit unsupported");
    await expect(appProcess.relaunch()).rejects.toThrow("process exit unsupported");
  });
});
