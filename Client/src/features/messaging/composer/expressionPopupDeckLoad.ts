/**
 * Loads the Command Deck placement of the composer's expression popup before
 * it is needed: on the first pointer or focus on one of its buttons, in Deck
 * on a desktop. An open that finds it loaded places the popup at once; one
 * that comes first keeps the popup transparent while it loads, for at most
 * DECK_LOAD_CAP_MS, and shows it where it sits today if the load fails.
 */
import { setOwnedTimeout } from "@lib/dom";
import { isDeckDesktop } from "@lib/ui/deckMode";

type DeckModule = typeof import("./expressionPopupDeck");

/** The longest an open waits for the placement before it shows the popup. */
export const DECK_LOAD_CAP_MS = 300;

export interface DeckPopupLoader {
  /** Start the load on the first pointer or focus on `buttons` in Deck on a desktop. */
  warmOn(buttons: ReadonlyArray<HTMLElement | null>, signal: AbortSignal): void;
  /** Open `popup` as a Deck popover; the arguments are openDeckExpressionPopup's. */
  open(popup: HTMLElement, button: HTMLElement, signal: AbortSignal, close: () => void): void;
}

export function createDeckPopupLoader(
  load: () => Promise<DeckModule> = () => import("./expressionPopupDeck"),
): DeckPopupLoader {
  let loading: Promise<DeckModule | null> | null = null;
  let loaded: DeckModule | null = null;

  function warm(): Promise<DeckModule | null> {
    loading ??= load().then(
      (m) => (loaded = m),
      () => {
        // A failed load is tried again on the next warm-up or open.
        loading = null;
        return null;
      },
    );
    return loading;
  }

  const onFirst = (): void => {
    if (loading === null && isDeckDesktop()) void warm();
  };

  return {
    warmOn(buttons, signal) {
      for (const btn of buttons) {
        btn?.addEventListener("pointerenter", onFirst, { signal });
        btn?.addEventListener("focus", onFirst, { signal });
      }
    },
    open(popup, button, signal, close) {
      if (loaded !== null) {
        loaded.openDeckExpressionPopup(popup, button, signal, close);
        return;
      }
      // Transparent, not hidden, so the tab that holds focus keeps it.
      popup.style.opacity = "0";
      const show = (): void => {
        popup.style.removeProperty("opacity");
      };
      setOwnedTimeout(signal, show, DECK_LOAD_CAP_MS);
      void warm().then((m) => {
        m?.openDeckExpressionPopup(popup, button, signal, close);
        show();
      });
    },
  };
}
