/**
 * Someone else's screen share keeps its controls off the picture: they show
 * while the pointer moves over the tile (or a tap lands on it) and go after a
 * short idle, or at once when the mouse leaves. Focus in the tile shows them
 * too (CSS). They stay while they are in use: a control held down (the volume
 * slider), the stream info box, "..." open, or the tile's own menu up.
 */
import { setOwnedTimeout } from "@lib/dom";
import { Disposable } from "@lib/disposable";
import type { CellEntry } from "./gridShared";

export const TILE_IDLE_MS = 2500;
export const AUTOHIDE_CLASS = "video-cell--autohide";
export const ACTIVE_CLASS = "video-cell--active";

const noop = (): void => {};

interface MenuHooks {
  readonly onOpened?: () => void;
  readonly onClosed?: () => void;
}

/** The tile's menu options, also noting on the tile while that menu is up. */
export function trackTileMenu<T extends MenuHooks>(
  entry: CellEntry,
  opts: T,
): T & Required<MenuHooks> {
  return {
    ...opts,
    onOpened: () => {
      entry.menuOpen = true;
      opts.onOpened?.();
    },
    onClosed: () => {
      entry.menuOpen = false;
      opts.onClosed?.();
    },
  };
}

function inUse(entry: CellEntry, pressed: boolean): boolean {
  if (pressed || entry.menuOpen === true) return true;
  return entry.el.querySelector('.video-stats, [aria-expanded="true"]') !== null;
}

/** A primary press on one of the tile's own controls: a slider drag or a
 *  button held down. */
function holdsControl(e: PointerEvent, cell: HTMLElement): boolean {
  if (e.button !== 0 || !(e.target instanceof Element)) return false;
  const control = e.target.closest("input, button");
  return control !== null && cell.contains(control);
}

export function bindTileIdle(entry: CellEntry): void {
  const cell = entry.el;
  const { signal } = entry.listeners;
  let press: Disposable | null = null;
  let cancel = noop;

  const settle = (): void => {
    if (inUse(entry, press !== null)) arm();
    else cell.classList.remove(ACTIVE_CLASS);
  };
  function arm(): void {
    cancel();
    cancel = setOwnedTimeout(signal, settle, TILE_IDLE_MS);
  }
  const wake = (): void => {
    cell.classList.add(ACTIVE_CLASS);
    arm();
  };
  const release = (): void => {
    press?.destroy();
    press = null;
  };
  // The release can land anywhere (off the tile, in another window): the
  // document and the window hear it while the press lasts.
  const hold = (): void => {
    if (press !== null) return;
    press = new Disposable();
    const opts = { signal: AbortSignal.any([signal, press.signal]) };
    const doc = cell.ownerDocument;
    doc.addEventListener("pointerup", release, opts);
    doc.addEventListener("pointercancel", release, opts);
    doc.defaultView?.addEventListener("blur", release, opts);
  };

  cell.classList.add(AUTOHIDE_CLASS);
  cell.addEventListener("pointermove", wake, { signal });
  cell.addEventListener(
    "pointerdown",
    (e) => {
      if (holdsControl(e, cell)) hold();
      wake();
    },
    { signal },
  );
  // A touch pointer leaves as the finger lifts: the tap keeps its idle period.
  cell.addEventListener(
    "pointerleave",
    (e) => {
      if (e.pointerType !== "mouse" || inUse(entry, press !== null)) return;
      cancel();
      cell.classList.remove(ACTIVE_CLASS);
    },
    { signal },
  );
  // Focus leaving for a menu opened from the keyboard keeps the controls up.
  cell.addEventListener(
    "focusout",
    () => {
      if (inUse(entry, press !== null)) wake();
    },
    { signal },
  );
}
