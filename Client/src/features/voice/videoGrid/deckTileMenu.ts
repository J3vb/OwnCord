/**
 * What a tile menu gains under the Deck chrome: the stage words for the
 * Focus row, and, when "..." opened it, that button's expanded state.
 */
import { callDeckText } from "../../../i18n/callDeck";
import type { CellEntry } from "./gridShared";
import type { GridState } from "./gridState";
import type { TileFocusWords } from "./tileMenu";

interface DeckMenuExtras {
  readonly focusWords?: TileFocusWords;
  readonly onOpened?: () => void;
  readonly onClosed?: () => void;
}

export function deckMenuExtras(
  st: GridState,
  entry: CellEntry,
  opener?: HTMLElement,
): DeckMenuExtras {
  if (st.deckChrome === null) return {};
  const focusWords = {
    focus: callDeckText("tile.putOnStage"),
    back: callDeckText("tile.takeOffStage"),
  };
  if (opener === undefined) return { focusWords };
  return {
    focusWords,
    onOpened: () => opener.setAttribute("aria-expanded", "true"),
    onClosed: () => {
      opener.setAttribute("aria-expanded", "false");
      // The tile went with its menu: keep keyboard focus in the grid.
      if (entry.listeners.signal.aborted) st.root?.focus();
    },
  };
}
