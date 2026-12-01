/**
 * What a tile menu gains under the Deck chrome: the stage words for the
 * Focus row, and, when "..." opened it, that button's expanded state and a
 * close when the button goes.
 */
import { callDeckText } from "../../../i18n/callDeck";
import type { CellEntry } from "./gridShared";
import type { GridState } from "./gridState";
import type { TileFocusWords } from "./tileMenu";

interface DeckMenuExtras {
  readonly focusWords?: TileFocusWords;
  readonly signal?: AbortSignal;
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
  // A menu "..." opened closes when "..." goes (the chrome drops).
  const more = entry.moreOwner?.signal;
  return {
    focusWords,
    ...(more === undefined ? {} : { signal: AbortSignal.any([entry.listeners.signal, more]) }),
    onOpened: () => opener.setAttribute("aria-expanded", "true"),
    onClosed: () => {
      opener.setAttribute("aria-expanded", "false");
      // The tile or "..." went with its menu: keep keyboard focus in the grid.
      if (entry.listeners.signal.aborted || !opener.isConnected) st.root?.focus();
    },
  };
}
