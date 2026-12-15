// The share dialog's live pictures (Windows own list): while it is open the
// source pictures are listed again every 2 s, and closing it stops that.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { showScreenSharePicker } = await import("../../src/features/voice/ScreenSharePicker");

const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36";

const sources = [
  { id: "screen:1", kind: "screen", title: "Screen 1", thumbnail: "data:image/jpeg;base64,AA" },
  { id: "window:9:4", kind: "window", title: "Notes", thumbnail: "data:image/jpeg;base64,BB" },
] as const;

const img = (): HTMLImageElement | null =>
  document.querySelector<HTMLImageElement>('.ssp-source[data-source-id="screen:1"] img');

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_UA);
});

afterEach(() => {
  document.querySelector<HTMLButtonElement>(".btn-modal-cancel")?.click();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the share dialog's live pictures", () => {
  it("swaps in fresh pictures every 2 s and stops once closed", async () => {
    const refresh = vi.fn(async () => [
      { ...sources[0], thumbnail: "data:image/jpeg;base64,CC" },
      { id: "window:new:1", kind: "window" as const, title: "New", thumbnail: "data:x" },
    ]);
    const result = showScreenSharePicker({
      sources,
      portal: false,
      refresh,
      defaultQuality: "medium",
      defaultFps: 30,
    });
    expect(img()?.getAttribute("src")).toBe("data:image/jpeg;base64,AA");

    await vi.advanceTimersByTimeAsync(2000);

    expect(refresh).toHaveBeenCalledOnce();
    expect(img()?.getAttribute("src")).toBe("data:image/jpeg;base64,CC");
    // A source that appeared since the dialog opened is not added.
    expect(document.querySelector('[data-source-id="window:new:1"]')).toBeNull();

    document.querySelector<HTMLButtonElement>(".btn-modal-cancel")!.click();
    expect(await result).toBeNull();
    await vi.advanceTimersByTimeAsync(6000);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("keeps a fresh picture when its tab is shown again", async () => {
    const refresh = vi.fn(async () => [{ ...sources[0], thumbnail: "data:image/jpeg;base64,DD" }]);
    void showScreenSharePicker({
      sources,
      portal: false,
      refresh,
      defaultQuality: "medium",
      defaultFps: 30,
    });
    await vi.advanceTimersByTimeAsync(2000);

    document.querySelector<HTMLButtonElement>("#screen-share-tab-windows")!.click();
    document.querySelector<HTMLButtonElement>("#screen-share-tab-screens")!.click();

    expect(img()?.getAttribute("src")).toBe("data:image/jpeg;base64,DD");
  });

  it("asks for one listing at a time", async () => {
    let finish: ((v: null) => void) | null = null;
    const refresh = vi.fn(() => new Promise<null>((r) => (finish = r)));
    void showScreenSharePicker({
      sources,
      portal: false,
      refresh,
      defaultQuality: "medium",
      defaultFps: 30,
    });

    await vi.advanceTimersByTimeAsync(6000);
    expect(refresh).toHaveBeenCalledOnce();
    finish!(null);
    await vi.advanceTimersByTimeAsync(2000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
