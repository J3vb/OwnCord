/**
 * Support-bundle evidence for the call's Pop out / Bring back button: each
 * press on it, a press something else took (what it landed on), a press no
 * click followed, and each time the call's window opens or closes. It records
 * only; nothing changes for the user.
 */
import { recordEvent } from "@lib/diagnostics/eventSink";
import { setOwnedTimeout } from "@lib/dom";
import type { GridState } from "./gridState";

/** A press on the button with no click this long after it counts as lost. */
export const POPOUT_CLICK_WAIT_MS = 1000;

const POP_SELECTOR = "[data-grid-control='popout']";

type PressResult = "clicked" | "covered" | "no_click";

/** The call's pop button, when it is drawn in `doc`. */
function popButton(st: GridState, doc: Document): HTMLElement | null {
  const btn = st.viewBar?.querySelector<HTMLElement>(POP_SELECTOR) ?? null;
  return btn !== null && btn.ownerDocument === doc ? btn : null;
}

/** What a press landed on, as a short token: the element's first class, else
 *  its tag. The window's own realm owns the node, so no instanceof. */
function targetToken(target: EventTarget | null): string {
  const el = target as Partial<Element> | null;
  if (el?.tagName === undefined) return "none";
  const name = el.classList?.[0] ?? el.tagName.toLowerCase();
  return name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 48) || "none";
}

function inside(btn: HTMLElement, x: number, y: number): boolean {
  const r = btn.getBoundingClientRect();
  return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

type PressState = {
  popped: boolean;
  window_closed: boolean;
  in_popout: boolean;
  app_hidden: boolean;
  target: string;
};

/** The call's state as a press finds it. */
function pressState(st: GridState, doc: Document, target: EventTarget | null): PressState {
  return {
    popped: st.callPop !== null,
    window_closed: st.callPop?.isClosed() ?? false,
    in_popout: doc !== document,
    app_hidden: document.hidden,
    target: targetToken(target),
  };
}

function recordPress(result: PressResult, state: PressState): void {
  recordEvent("voice.call_popout_press", { result, ...state });
}

/** A click on a pop button in `doc`: the one drawn now, or one a redraw
 *  replaced between the press and the click. */
function onPopButton(doc: Document, target: EventTarget | null): boolean {
  const el = target as Partial<Element> | null;
  return el?.ownerDocument === doc && el.closest?.(POP_SELECTOR) != null;
}

/** Watch presses on the pop button in `doc` (the app's document, or the call
 *  window's on each draw), owned by `signal`. Capture listeners on the
 *  document, so they hear a press even where the button's own do not. */
export function watchPopoutPresses(st: GridState, doc: Document, signal: AbortSignal): void {
  let cancelWait: (() => void) | null = null;
  const stopWaiting = (): void => {
    cancelWait?.();
    cancelWait = null;
  };
  doc.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      const btn = popButton(st, doc);
      if (btn === null || !inside(btn, e.clientX, e.clientY)) return;
      const target = e.target;
      const state = pressState(st, doc, target);
      if (!btn.contains(target as Node | null)) {
        recordPress("covered", state);
        return;
      }
      stopWaiting();
      cancelWait = setOwnedTimeout(
        signal,
        () => {
          cancelWait = null;
          // The window loaded its page again since: this document is gone.
          if (popButton(st, doc) === null) return;
          recordPress("no_click", state);
        },
        POPOUT_CLICK_WAIT_MS,
      );
    },
    { capture: true, signal },
  );
  doc.addEventListener(
    "click",
    (e) => {
      if (!onPopButton(doc, e.target)) return;
      stopWaiting();
      recordPress("clicked", pressState(st, doc, e.target));
    },
    { capture: true, signal },
  );
}

/** The call's window opened, was refused, drew the call into its page (again
 *  when it loads), or closed (`restore`: the call view came back to the app
 *  window; `byUser`: the system closed it). */
export function recordCallPopout(
  action: "opened" | "refused" | "drawn" | "closed",
  restore = false,
  byUser = false,
): void {
  recordEvent("voice.call_popout", { action, restore, by_user: byUser });
}
