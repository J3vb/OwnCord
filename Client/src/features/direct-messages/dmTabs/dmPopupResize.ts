/**
 * The popup chat's resize: a grip at its top-left corner (width and height)
 * and a handle along its top edge (height only), by pointer or, on the grip,
 * by keyboard. The popup is anchored bottom-right, so dragging up and left
 * grows it. The size a drag or key sets is kept per server (popupSize.ts);
 * the window only ever clamps what is drawn, never what is kept.
 *
 * A drag owns its listeners (a Disposable of its own on the grabbed element)
 * and ends on pointer up (kept), or on pointer cancel, lost capture and
 * `cancelDrag` (not kept), so nothing outlives the drag or the chat.
 */
import { Disposable } from "@lib/disposable";
import { createElement } from "@lib/dom";
import { requestsText } from "../../../i18n/requests";
import {
  POPUP_DEFAULT,
  clampSize,
  isResizeKey,
  loadPopupSize,
  popupSizeHost,
  savePopupSize,
  sizeAfterKey,
  type PopupBounds,
  type PopupSize,
} from "./popupSize";

export interface PopupResizeHost {
  /** The largest the popup can be now. */
  bounds(): PopupBounds;
  /** Draw the popup again at `PopupResize.apply`'s size. */
  redraw(): void;
}

export interface PopupResize {
  readonly grip: HTMLElement;
  readonly edge: HTMLElement;
  /** The size to draw: the drag's while one runs, else the kept size clamped. Syncs the grip's values. */
  apply(): PopupSize;
  /** Read the size kept for the current server again (the popup opens). */
  reload(): void;
  /** End a drag in progress without keeping its size. */
  cancelDrag(): void;
}

const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
// i18n-exempt: WAI-ARIA key names for aria-keyshortcuts, not text
const KEYS = [...ARROWS, ...ARROWS.map((k) => `Shift+${k}`), "Home"].join(" ");

function buildGrip(): HTMLElement {
  // A separator you can focus is ARIA's window splitter: it names a resizable
  // edge, takes the arrow keys and Home, and exposes a value. A button would
  // announce an action that Enter and Space do not have.
  return createElement("div", {
    class: "deck-dm-popup-grip",
    role: "separator",
    tabindex: "0",
    // One-dimensional on purpose: the divider is the popup's top edge, so aria-value*
    // is its height. The corner's width keys (Left, Right) are the keyboard extra,
    // announced through aria-keyshortcuts and aria-valuetext.
    "aria-orientation": "horizontal",
    "aria-label": requestsText("dm.popupResize"),
    "aria-keyshortcuts": KEYS,
    title: requestsText("dm.popupResizeHint"),
    "data-testid": "deck-dm-popup-grip",
  });
}

function buildEdge(): HTMLElement {
  return createElement("div", {
    class: "deck-dm-popup-edge",
    "aria-hidden": "true",
    "data-testid": "deck-dm-popup-edge",
  });
}

export function createPopupResize(host: PopupResizeHost, scope: Disposable): PopupResize {
  const grip = buildGrip();
  const edge = buildEdge();
  let kept: PopupSize = loadPopupSize();
  /** The server `kept` was read for: a key or a release under another one reads it again first. */
  let keptHost = popupSizeHost();
  /** A key repeat changed `kept` and its write waits for the key to come up. */
  let dirty = false;
  /** The size of the drag in progress; null when none runs. */
  let live: PopupSize | null = null;
  let drag: Disposable | null = null;

  function sync(): void {
    const now = popupSizeHost();
    if (now === keptHost) return;
    keptHost = now;
    kept = loadPopupSize();
    dirty = false;
  }

  function shown(): PopupSize {
    sync();
    return live ?? clampSize(kept, host.bounds());
  }

  function apply(): PopupSize {
    sync();
    const bounds = host.bounds();
    const size = live ?? clampSize(kept, bounds);
    grip.setAttribute("aria-valuenow", String(size.height));
    // Never above the value: a window too short for 470 px draws a shorter popup.
    grip.setAttribute("aria-valuemin", String(Math.min(POPUP_DEFAULT.height, size.height)));
    grip.setAttribute("aria-valuemax", String(Math.max(size.height, Math.round(bounds.maxHeight))));
    grip.setAttribute(
      "aria-valuetext",
      requestsText("dm.popupResizeValue", { width: size.width, height: size.height }),
    );
    return size;
  }

  function persist(): void {
    dirty = false;
    savePopupSize(kept);
  }

  function keep(size: PopupSize, deferWrite = false): void {
    sync();
    kept = clampSize(size, host.bounds());
    if (deferWrite) dirty = true;
    else persist();
    host.redraw();
  }

  function cancelDrag(): void {
    live = null;
    const d = drag;
    drag = null;
    d?.destroy();
  }

  function finish(commit: boolean, startHost: string | null): void {
    const size = live;
    if (drag === null) return;
    cancelDrag();
    // A drag that began under another server is not kept under this one.
    if (commit && size !== null && popupSizeHost() === startHost) keep(size);
    else host.redraw();
  }

  function startDrag(el: HTMLElement, e: PointerEvent, bothAxes: boolean): void {
    if (e.button !== 0 || drag !== null) return;
    e.preventDefault();
    const start = shown();
    const startHost = keptHost;
    const d = new Disposable();
    drag = d;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // No capture (a pointer that is already gone): the drag then ends on cancel.
    }
    d.addCleanup(() => {
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
    });
    const { signal } = d;
    el.addEventListener(
      "pointermove",
      (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        live = clampSize(
          {
            width: bothAxes ? start.width + e.clientX - ev.clientX : start.width,
            height: start.height + e.clientY - ev.clientY,
          },
          host.bounds(),
        );
        host.redraw();
      },
      { signal },
    );
    // Another pointer's events are not this drag's, whichever they are.
    const own = (end: boolean): ((ev: PointerEvent) => void) => {
      return (ev) => {
        if (ev.pointerId === e.pointerId) finish(end, startHost);
      };
    };
    el.addEventListener("pointerup", own(true), { signal });
    el.addEventListener("pointercancel", own(false), { signal });
    el.addEventListener("lostpointercapture", own(false), { signal });
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!isResizeKey(e.key) || e.ctrlKey || e.altKey || e.metaKey || drag !== null) return;
    e.preventDefault();
    e.stopPropagation();
    // A held key writes once when it goes down and once when it comes up, not per repeat.
    keep(sizeAfterKey(shown(), e.key, e.shiftKey), e.repeat);
  }

  function onKeyUp(): void {
    if (dirty) persist();
  }

  const { signal } = scope;
  grip.addEventListener("pointerdown", (e) => startDrag(grip, e, true), { signal });
  edge.addEventListener("pointerdown", (e) => startDrag(edge, e, false), { signal });
  grip.addEventListener("keydown", onKeyDown, { signal });
  grip.addEventListener("keyup", onKeyUp, { signal });
  grip.addEventListener("blur", onKeyUp, { signal });
  grip.addEventListener("dblclick", () => keep(POPUP_DEFAULT), { signal });
  scope.addCleanup(cancelDrag);

  return {
    grip,
    edge,
    apply,
    reload: () => {
      keptHost = popupSizeHost();
      kept = loadPopupSize();
      dirty = false;
    },
    cancelDrag,
  };
}
