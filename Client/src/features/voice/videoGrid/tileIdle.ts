/**
 * Someone else's screen share keeps its controls off the picture: they show
 * while the pointer moves over the tile (or a tap lands on it) and go after a
 * short idle, or at once when the mouse leaves. Focus in the tile shows them
 * too (CSS). They stay while they are in use: a held pointer (the volume
 * slider), the stream info box, "..." open, or a tile menu up.
 */
import { setOwnedTimeout } from "@lib/dom";
import type { CellEntry } from "./gridShared";

export const TILE_IDLE_MS = 2500;
export const AUTOHIDE_CLASS = "video-cell--autohide";
export const ACTIVE_CLASS = "video-cell--active";

const noop = (): void => {};

function inUse(cell: HTMLElement, pressed: boolean): boolean {
  if (pressed) return true;
  if (cell.querySelector('.video-stats, [aria-expanded="true"]') !== null) return true;
  return cell.ownerDocument.querySelector(".video-tile-menu") !== null;
}

export function bindTileIdle(entry: CellEntry): void {
  const cell = entry.el;
  const { signal } = entry.listeners;
  let pressed = false;
  let cancel = noop;

  const settle = (): void => {
    if (inUse(cell, pressed)) arm();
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

  cell.classList.add(AUTOHIDE_CLASS);
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
  ): void => cell.addEventListener(type, fn, { signal });
  on("pointermove", (e) => {
    pressed = e.buttons !== 0;
    wake();
  });
  on("pointerdown", () => {
    pressed = true;
    wake();
  });
  on("pointerup", () => {
    pressed = false;
  });
  on("pointercancel", () => {
    pressed = false;
  });
  // A touch pointer leaves as the finger lifts: the tap keeps its idle period.
  on("pointerleave", (e) => {
    if (e.pointerType !== "mouse" || e.buttons !== 0 || inUse(cell, false)) return;
    pressed = false;
    cancel();
    cell.classList.remove(ACTIVE_CLASS);
  });
  // Focus leaving for a menu opened from the keyboard keeps the controls up.
  on("focusout", () => {
    if (inUse(cell, pressed)) wake();
  });
}
