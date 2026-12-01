/**
 * The Deck call view's parts on tiles: while the stage is laid out, the stage
 * tile's Pop out carries its word. Drawing writes only what changed, and the
 * parts leave with the Deck chrome.
 */
import { createElement } from "@lib/dom";
import { voiceText } from "../../../i18n/voice";
import type { CellEntry } from "./gridShared";
import type { GridState } from "./gridState";

const LABEL_CLASS = "deck-btn-label";

/** The focused tile while the stage is laid out; in the fallback, none. */
export function stageEntry(st: GridState): CellEntry | null {
  if (st.focusedTileId === null || st.root?.classList.contains("video-grid--stage") !== true) {
    return null;
  }
  return st.cells.get(st.focusedTileId) ?? null;
}

/** Give the stage tile's Pop out its label, and take it off every other tile. */
export function syncDeckTileParts(st: GridState, stage = stageEntry(st)): void {
  for (const entry of st.cells.values()) {
    const pip = entry.el.querySelector("[data-tile-control='pip']");
    const label = pip?.querySelector(`.${LABEL_CLASS}`) ?? null;
    if (entry !== stage) label?.remove();
    else if (pip != null && label === null) {
      pip.appendChild(createElement("span", { class: LABEL_CLASS }, voiceText("tile.popOut")));
    }
  }
}
