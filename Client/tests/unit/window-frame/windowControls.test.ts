import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWindowControls, snapRectOf } from "../../../src/lib/ui/windowControls";
import { windowFrameText } from "../../../src/i18n/windowFrame";
import type {
  FrameState,
  SnapPointer,
  WindowFrame,
} from "../../../src/platform/contracts/windowFrame";

function fakeFrame(initial: FrameState = { maximized: false, fullscreen: false }) {
  let onChange: ((s: FrameState) => void) | null = null;
  let onPointer: ((p: SnapPointer) => void) | null = null;
  const frame = {
    info: vi.fn(async () => ({ frameless: true, tiling: false })),
    minimize: vi.fn(async () => undefined),
    toggleMaximize: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    state: vi.fn(async () => initial),
    watch: vi.fn((cb: (s: FrameState) => void) => {
      onChange = cb;
    }),
    setSnapTarget: vi.fn(async () => undefined),
    onSnapPointer: vi.fn((cb: (p: SnapPointer) => void) => {
      onPointer = cb;
    }),
  } satisfies WindowFrame;
  return {
    frame,
    change: (s: FrameState) => onChange?.(s),
    pointer: (p: SnapPointer) => onPointer?.(p),
  };
}

const byId = (root: HTMLElement, id: string): HTMLButtonElement =>
  root.querySelector<HTMLButtonElement>(`[data-testid='${id}']`)!;

describe("createWindowControls", () => {
  let ac: AbortController;
  const ua = navigator.userAgent;

  beforeEach(() => {
    ac = new AbortController();
  });

  afterEach(() => {
    ac.abort();
    Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    vi.useRealTimers();
  });

  it("draws Minimize, Maximize and Close in that order, each named, and calls the frame", () => {
    const { frame } = fakeFrame();
    const { element } = createWindowControls({ frame, tiling: false, signal: ac.signal });
    expect(element.getAttribute("role")).toBe("group");
    expect(element.getAttribute("aria-label")).toBe(windowFrameText("controls.label"));
    const ids = Array.from(element.children).map((c) => (c as HTMLElement).dataset["testid"]);
    expect(ids).toEqual(["window-minimize", "window-maximize", "window-close"]);
    byId(element, "window-minimize").click();
    byId(element, "window-maximize").click();
    byId(element, "window-close").click();
    expect(frame.minimize).toHaveBeenCalledOnce();
    expect(frame.toggleMaximize).toHaveBeenCalledOnce();
    // Close asks the window to close, so the host's close-to-tray rule still applies.
    expect(frame.close).toHaveBeenCalledOnce();
    expect(byId(element, "window-close").getAttribute("aria-label")).toBe(windowFrameText("close"));
  });

  it("a tiling window manager gets Close only, and full screen still reaches the bar", () => {
    const { frame, change } = fakeFrame();
    const onState = vi.fn();
    const { element } = createWindowControls({ frame, tiling: true, signal: ac.signal, onState });
    const ids = Array.from(element.children).map((c) => (c as HTMLElement).dataset["testid"]);
    expect(ids).toEqual(["window-close"]);
    change({ maximized: false, fullscreen: true });
    expect(onState).toHaveBeenLastCalledWith({ maximized: false, fullscreen: true });
    expect(frame.onSnapPointer).not.toHaveBeenCalled();
  });

  it("Maximize turns into Restore when the window is maximized some other way, and back", async () => {
    const { frame, change } = fakeFrame({ maximized: true, fullscreen: false });
    const onState = vi.fn();
    const { element } = createWindowControls({ frame, tiling: false, signal: ac.signal, onState });
    const max = byId(element, "window-maximize");
    await vi.waitFor(() => expect(max.getAttribute("aria-label")).toBe(windowFrameText("restore")));
    expect(max.querySelector("svg")?.getAttribute("data-glyph")).toBe("restore");
    // Win+Down or a drag off the top edge: the window reports the change.
    change({ maximized: false, fullscreen: false });
    expect(max.getAttribute("aria-label")).toBe(windowFrameText("maximize"));
    expect(max.querySelector("svg")?.getAttribute("data-glyph")).toBe("maximize");
    expect(onState).toHaveBeenLastCalledWith({ maximized: false, fullscreen: false });
  });

  it("keeps no layout-menu target off Windows", () => {
    const { frame } = fakeFrame();
    createWindowControls({ frame, tiling: false, signal: ac.signal });
    expect(frame.onSnapPointer).not.toHaveBeenCalled();
    expect(frame.setSnapTarget).not.toHaveBeenCalled();
  });

  it("on Windows places the target on Maximize, lights it from the target, and removes it at the end", () => {
    vi.useFakeTimers();
    (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      configurable: true,
    });
    const { frame, pointer } = fakeFrame();
    const { element } = createWindowControls({ frame, tiling: false, signal: ac.signal });
    document.body.appendChild(element);
    const max = byId(element, "window-maximize");
    vi.spyOn(max, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 46, 32));
    vi.runOnlyPendingTimers();
    expect(frame.setSnapTarget).toHaveBeenLastCalledWith({ x: 100, y: 0, width: 46, height: 32 });
    pointer("enter");
    pointer("down");
    expect(max.classList.contains("is-hover")).toBe(true);
    expect(max.classList.contains("is-pressed")).toBe(true);
    pointer("leave");
    expect(max.classList.contains("is-hover")).toBe(false);
    expect(max.classList.contains("is-pressed")).toBe(false);
    ac.abort();
    expect(frame.setSnapTarget).toHaveBeenLastCalledWith(null);
    element.remove();
  });
});

describe("snapRectOf", () => {
  it("scales the box to window pixels and drops a box that is not drawn", () => {
    const el = document.createElement("button");
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(10.2, 0, 46, 32));
    expect(snapRectOf(el, 1.5)).toEqual({ x: 15, y: 0, width: 69, height: 48 });
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 0, 0));
    expect(snapRectOf(el, 1)).toBeNull();
  });
});
