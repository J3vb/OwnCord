/**
 * Where the call view's Deck chrome sits: the room the status strip takes on
 * top and the dock below, and the tab order that puts the strip first.
 * Without the Deck chrome every answer is today's.
 */
import { CALL_BAR_SPACE } from "./gridShared";
import { STRIP_CLASS } from "./gridPeopleStrip";
import type { GridState } from "./gridState";

/** The status strip (30 px) and its gap above the tiles (`deck-stage.css`). */
export const DECK_STRIP_SPACE = 38;

/** The dock (60 px) and its gap below the tiles (`deck-stage.css`). */
export const DECK_DOCK_SPACE = 68;

/** The room the tiles leave free on top. */
export function topSpaceOf(st: GridState): number {
  return st.deckChrome === null ? 0 : DECK_STRIP_SPACE;
}

/** The room the call view's bar takes below the tiles on a desktop. */
export function bottomSpaceOf(st: GridState): number {
  return st.deckChrome === null ? CALL_BAR_SPACE : DECK_DOCK_SPACE;
}

/** A node of the run after the tiles: the control bar, the people strip, and
 *  (without the Deck chrome) the View bar. New tiles go before it. */
export function isTrailingChrome(st: GridState, node: Element): boolean {
  if (node === st.callBar || node.classList.contains(STRIP_CLASS)) return true;
  return st.deckChrome === null && node === st.viewBar;
}

/** The bar that goes before the tiles: the status strip, under the Deck chrome. */
export function stripFirst(st: GridState): HTMLElement | null {
  return st.deckChrome === null ? null : st.viewBar;
}
