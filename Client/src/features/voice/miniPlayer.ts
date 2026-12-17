/**
 * Mini-player (Discord-style): the stream you are watching, kept playing in a
 * small floating player over the app while you read a text channel. It can be
 * dragged anywhere inside the window's safe area (or moved with the arrow
 * keys) and stays there for the rest of the session. The safe area leaves out
 * a phone's status bar, camera cutout and gesture bar, where its controls
 * could not be tapped.
 *
 * Like the pop-out window, the tile's own <video> moves in with its
 * MediaStream: no second subscription. The caller puts it back on close.
 */
import { createElement } from "../../lib/dom";
import { Disposable } from "../../lib/disposable";
import { createIcon, type IconName } from "../../lib/icons";
import { syncVideoSurface } from "../../lib/voice/videoSurface";
import { voiceText } from "../../i18n/voice";
import { isAndroidApp } from "@lib/hostOs";

/** How far one arrow key press moves the player. */
const KEY_STEP_PX = 24;
/** A press that travels less than this is a click (back to the stream), not
 *  a drag; a finger shakes more than a mouse. */
const CLICK_SLOP_PX = 5;
const TOUCH_SLOP_PX = 10;
/** The first placement: bottom right, clear of the composer's buttons. */
const EDGE_GAP_PX = 16;
const BOTTOM_GAP_PX = 96;

export interface MiniPlayerOptions {
  /** The streamer's name. */
  readonly name: string;
  readonly video: HTMLVideoElement;
  /** Back to the full stream view (a click on it, its control, or Enter). */
  readonly onReturn: () => void;
  /** Into the pop-out window instead. */
  readonly onPopout: () => void;
  readonly onStopWatching: () => void;
  /** The player is gone: the video is the caller's to put back. Called once.
   *  `hadFocus`: focus was inside it, so it is the caller's to move. */
  readonly onClosed: (hadFocus: boolean) => void;
  /** The mini-player dimensions changed (used by `syncViews`). */
  readonly onResize?: () => void;
}

export interface MiniPlayer {
  readonly element: HTMLElement;
  close(): void;
}

/** Where the player sits, kept for the session (not across restarts). */
let position: { left: number; top: number } | null = null;

/**
 * Forget the session's position (tests).
 * @public
 */
export function resetMiniPlayerPosition(): void {
  position = null;
}

/** The window's safe-area insets in px; all 0 on a desktop. */
export interface SafeArea {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

const NO_INSETS: SafeArea = { top: 0, right: 0, bottom: 0, left: 0 };

/** A computed length in px, or 0 where the browser gives none. */
function px(value: string): number {
  return Number.parseFloat(value) || 0;
}

/** Measure the safe-area insets: script cannot read env() directly, so a
 *  hidden probe takes the --safe-* tokens (shell.css) as padding, which also
 *  count the insets the Android app hands over and the gesture bar Chrome on
 *  Android can report as 0. */
export function readSafeArea(): SafeArea {
  const probe = createElement("div", {
    "aria-hidden": "true",
    style:
      "position:fixed;visibility:hidden;pointer-events:none;" +
      "padding:var(--safe-top,0px) var(--safe-right,0px) " +
      "var(--safe-bottom,0px) var(--safe-left,0px)",
  });
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const insets: SafeArea = {
    top: px(style.paddingTop),
    right: px(style.paddingRight),
    bottom: px(style.paddingBottom),
    left: px(style.paddingLeft),
  };
  probe.remove();
  return insets;
}

/** Keep `left`/`top` inside the window's safe area for an element of `width`×`height`. */
export function clampToWindow(
  left: number,
  top: number,
  width: number,
  height: number,
  safe: SafeArea = NO_INSETS,
): { left: number; top: number } {
  return {
    left: Math.max(safe.left, Math.min(left, window.innerWidth - safe.right - width)),
    top: Math.max(safe.top, Math.min(top, window.innerHeight - safe.bottom - height)),
  };
}

/** The first placement's bottom edge: above the composer when one is on
 *  screen (a phone's sits higher than the fixed gap allows for), and never
 *  nearer the safe bottom than the fixed gap. */
function firstBottom(safe: SafeArea): number {
  const fallback = window.innerHeight - safe.bottom - BOTTOM_GAP_PX;
  const composer = document.querySelector(".input-slot")?.getBoundingClientRect();
  if (composer === undefined || composer.height <= 0) return fallback;
  return Math.min(fallback, composer.top - EDGE_GAP_PX);
}

/** The pointer has left the press point by more than a click's slop. */
function travelled(e: PointerEvent, from: { x: number; y: number }): boolean {
  const slop = e.pointerType === "touch" ? TOUCH_SLOP_PX : CLICK_SLOP_PX;
  return Math.hypot(e.clientX - from.x, e.clientY - from.y) >= slop;
}

export function openMiniPlayer(opts: MiniPlayerOptions): MiniPlayer {
  const listeners = new Disposable();
  const { signal } = listeners;
  const root = createElement("div", {
    class: "stream-mini",
    role: "region",
    "aria-label": voiceText("mini.label", { name: opts.name }),
    "aria-describedby": "stream-mini-hint",
    tabindex: "0",
    "data-testid": "stream-mini-player",
  });
  const hint = createElement(
    "span",
    { id: "stream-mini-hint", class: "sr-only" },
    voiceText("mini.hint"),
  );
  const name = createElement("div", { class: "stream-mini__name" }, opts.name);
  const controls = createElement("div", { class: "stream-mini__controls" });

  function control(label: string, icon: IconName, id: string, onClick: () => void): void {
    const btn = createElement("button", {
      type: "button",
      class: "video-tile-btn",
      "aria-label": label,
      title: label,
      "data-testid": `stream-mini-${id}`,
    });
    btn.appendChild(createIcon(icon, 16));
    btn.addEventListener("click", onClick, { signal });
    controls.appendChild(btn);
  }
  control(voiceText("mini.return"), "maximize", "return", opts.onReturn);
  // The Android app has one window, so there is nothing to pop out to.
  if (!isAndroidApp()) {
    control(voiceText("tile.popOut"), "picture-in-picture-2", "popout", opts.onPopout);
  }
  control(voiceText("tile.stopWatching"), "eye-off", "stop", opts.onStopWatching);

  root.append(opts.video, name, controls, hint);
  syncVideoSurface(opts.video);
  document.body.appendChild(root);
  void opts.video.play()?.catch(() => {});

  let safe = readSafeArea();
  function place(left: number, top: number): void {
    const next = clampToWindow(left, top, root.offsetWidth, root.offsetHeight, safe);
    root.style.left = `${next.left}px`;
    root.style.top = `${next.top}px`;
    position = next;
  }
  if (position !== null) place(position.left, position.top);
  else
    place(
      window.innerWidth - safe.right - root.offsetWidth - EDGE_GAP_PX,
      firstBottom(safe) - root.offsetHeight,
    );

  // Drag from anywhere but a control; a press that stays put is a click,
  // which returns to the stream. Pointer capture keeps the drag when the
  // pointer outruns the player.
  let drag: { dx: number; dy: number; x: number; y: number; id: number; moved: boolean } | null =
    null;
  root.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || (e.target as Element).closest("button") !== null) return;
      e.preventDefault();
      root.focus();
      drag = {
        dx: e.clientX - root.offsetLeft,
        dy: e.clientY - root.offsetTop,
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        moved: false,
      };
      root.setPointerCapture?.(e.pointerId);
      root.classList.add("stream-mini--dragging");
    },
    { signal },
  );
  root.addEventListener(
    "pointermove",
    (e) => {
      if (drag === null || e.pointerId !== drag.id) return;
      // Once past the slop it stays a drag for the rest of the press.
      if (!drag.moved && !travelled(e, drag)) return;
      drag.moved = true;
      place(e.clientX - drag.dx, e.clientY - drag.dy);
    },
    { signal },
  );
  const endDrag = (e: PointerEvent): boolean => {
    if (drag === null || e.pointerId !== drag.id) return false;
    const click = !drag.moved && !travelled(e, drag);
    drag = null;
    root.classList.remove("stream-mini--dragging");
    return click;
  };
  root.addEventListener(
    "pointerup",
    (e) => {
      if (endDrag(e)) opts.onReturn();
    },
    { signal },
  );
  root.addEventListener("pointercancel", endDrag, { signal });
  // The keyboard way to move it (dragging is never the only way), and Enter
  // back to the full view.
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.target !== root) return;
      const move: Record<string, [number, number]> = {
        ArrowLeft: [-KEY_STEP_PX, 0],
        ArrowRight: [KEY_STEP_PX, 0],
        ArrowUp: [0, -KEY_STEP_PX],
        ArrowDown: [0, KEY_STEP_PX],
      };
      const step = move[e.key];
      if (step !== undefined) {
        e.preventDefault();
        place(root.offsetLeft + step[0], root.offsetTop + step[1]);
      } else if (e.key === "Enter") {
        e.preventDefault();
        opts.onReturn();
      }
    },
    { signal },
  );
  // A smaller or rotated window keeps it in view, inside the insets it has now.
  window.addEventListener(
    "resize",
    () => {
      safe = readSafeArea();
      place(root.offsetLeft, root.offsetTop);
      opts.onResize?.();
    },
    { signal },
  );
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => opts.onResize?.());
    ro.observe(root);
    signal.addEventListener("abort", () => ro.disconnect(), { once: true });
  }

  return {
    element: root,
    close(): void {
      if (signal.aborted) return;
      const hadFocus = root.contains(document.activeElement);
      listeners.destroy();
      root.remove();
      opts.onClosed(hadFocus);
    },
  };
}
