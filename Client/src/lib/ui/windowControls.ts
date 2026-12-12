/**
 * The window buttons of the app's own title bar: Minimize, Maximize/Restore
 * and Close, drawn as Windows draws its caption buttons. On a tiling window
 * manager only Close is drawn. On Windows the native layout-menu target sits
 * over Maximize (`window_frame/snap.rs`): this keeps it on the button's box
 * and lights the button while the pointer is on the target.
 */
import { setOwnedTimeout } from "@lib/dom";
import { isWindowsDesktop } from "@lib/hostOs";
import type { FrameState, SnapPointer, WindowFrame } from "../../platform/contracts/windowFrame";
import { windowFrameText } from "../../i18n/windowFrame";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 10x10 glyphs, one device pixel wide, like the system's. */
const GLYPHS = {
  minimize: "M0 5.5h10",
  maximize: "M.5.5h9v9h-9z",
  restore: "M2.5.5h7v7M.5 2.5h7v7h-7z",
  close: "M.5.5l9 9M9.5.5l-9 9",
} as const;

type Glyph = keyof typeof GLYPHS;

function glyph(name: Glyph): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", "10");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-glyph", name);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", GLYPHS[name]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1");
  svg.appendChild(path);
  return svg;
}

function button(kind: string, label: string, name: Glyph, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `window-control window-control-${kind}`;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.dataset["testid"] = `window-${kind}`;
  btn.appendChild(glyph(name));
  btn.addEventListener("click", onClick);
  return btn;
}

/** Shows Maximize or Restore on `btn` for `maximized`. */
export function drawMaximize(btn: HTMLButtonElement, maximized: boolean): void {
  const label = windowFrameText(maximized ? "restore" : "maximize");
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.replaceChildren(glyph(maximized ? "restore" : "maximize"));
}

/** The button's box in window pixels, or null when it is not on screen. */
export function snapRectOf(el: Element, ratio: number) {
  const box = el.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  return {
    x: Math.round(box.left * ratio),
    y: Math.round(box.top * ratio),
    width: Math.round(box.width * ratio),
    height: Math.round(box.height * ratio),
  };
}

const POINTER_CLASSES: Readonly<Record<SnapPointer, readonly [string, boolean][]>> = {
  enter: [["is-hover", true]],
  leave: [
    ["is-hover", false],
    ["is-pressed", false],
  ],
  down: [["is-pressed", true]],
  up: [["is-pressed", false]],
};

/** Keeps the layout-menu target on `maxBtn` while `signal` lives; returns its re-place. */
function followSnapTarget(
  frame: WindowFrame,
  maxBtn: HTMLButtonElement,
  signal: AbortSignal,
): () => void {
  let last = "";
  const place = (): void => {
    if (signal.aborted) return;
    const rect = maxBtn.isConnected ? snapRectOf(maxBtn, window.devicePixelRatio || 1) : null;
    const key = JSON.stringify(rect);
    if (key === last) return;
    last = key;
    void frame.setSnapTarget(rect);
  };
  // A layout pass first: the bar may still be moving into place.
  const later = (): void => {
    setOwnedTimeout(signal, place, 0);
  };
  window.addEventListener("resize", later, { signal });
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(later);
    observer.observe(maxBtn);
    if (maxBtn.parentElement !== null) observer.observe(maxBtn.parentElement);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }
  frame.onSnapPointer((pointer) => {
    for (const [name, on] of POINTER_CLASSES[pointer]) maxBtn.classList.toggle(name, on);
  }, signal);
  signal.addEventListener("abort", () => void frame.setSnapTarget(null), { once: true });
  later();
  return later;
}

export interface WindowControls {
  readonly element: HTMLDivElement;
  /** Re-reads where Maximize is, after the controls moved to another bar. */
  readonly relayout: () => void;
}

/** Builds the buttons; their subscriptions end with `signal`. */
export function createWindowControls(opts: {
  readonly frame: WindowFrame;
  readonly tiling: boolean;
  readonly signal: AbortSignal;
  /** The window's state on every change (maximized, full screen). */
  readonly onState?: (state: FrameState) => void;
}): WindowControls {
  const { frame, signal } = opts;
  const element = document.createElement("div");
  element.className = "window-controls";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", windowFrameText("controls.label"));
  element.dataset["testid"] = "window-controls";
  const close = button("close", windowFrameText("close"), "close", () => void frame.close());
  const max = opts.tiling
    ? null
    : button(
        "maximize",
        windowFrameText("maximize"),
        "maximize",
        () => void frame.toggleMaximize(),
      );
  if (max === null) {
    element.append(close);
  } else {
    const minimize = (): void => void frame.minimize();
    element.append(
      button("minimize", windowFrameText("minimize"), "minimize", minimize),
      max,
      close,
    );
  }
  // Watched with only Close too: full screen still hides the bar.
  const apply = (state: FrameState): void => {
    if (max !== null) drawMaximize(max, state.maximized);
    opts.onState?.(state);
  };
  void frame.state().then((state) => {
    if (!signal.aborted) apply(state);
  });
  frame.watch(apply, signal);
  const relayout =
    max !== null && isWindowsDesktop() ? followSnapTarget(frame, max, signal) : () => undefined;
  return { element, relayout };
}
