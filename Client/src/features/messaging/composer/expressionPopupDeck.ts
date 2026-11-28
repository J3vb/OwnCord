/**
 * The composer's expression popup as a Command Deck popover: above the emoji
 * button, kept inside the window, with its arrow over the button. The popup
 * keeps its own open, close and focus logic (inputPopups.ts); this only
 * places it, and closes it when the window moves onto the phone layout, where
 * the popup lives in a bottom sheet instead.
 */
import { onPhoneLayoutChange } from "@lib/ui/bottomSheet";
import { placePopover } from "@lib/ui/deckPlacement";

/** The inline styles placement writes, cleared when the popup falls back. */
const PLACED = ["left", "bottom", "max-height", "--deck-pop-arrow"] as const;

/** Whether the button has a box to point at. */
function laidOut(el: HTMLElement): boolean {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

/** Place `popup` above `emojiButton`, or where it sits today, with no arrow,
 *  when the button is folded away. */
export function placeDeckExpressionPopup(popup: HTMLElement, emojiButton: HTMLElement): void {
  const pointed = laidOut(emojiButton);
  popup.classList.toggle("deck-pop", pointed);
  if (!pointed) {
    for (const prop of PLACED) popup.style.removeProperty(prop);
    return;
  }
  const spot = placePopover(emojiButton.getBoundingClientRect(), popup.offsetWidth, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
  popup.style.left = `${spot.left}px`;
  popup.style.bottom = `${spot.bottom}px`;
  // A short window caps the popup; its picker scrolls inside, the arrow stays.
  popup.style.maxHeight = `${spot.maxHeight}px`;
  popup.style.setProperty("--deck-pop-arrow", `${spot.arrow}px`);
}

/**
 * Open `popup` as a Deck popover. `signal` is the open popup's lifetime;
 * `close` runs when the window moves onto the phone layout. The composer
 * loads this module on open, so a popup closed meanwhile is left alone.
 */
export function openDeckExpressionPopup(
  popup: HTMLElement,
  emojiButton: HTMLElement,
  signal: AbortSignal,
  close: () => void,
): void {
  // The popup closed while this module loaded.
  if (signal.aborted) return;
  popup.classList.add("xp-deck");
  placeDeckExpressionPopup(popup, emojiButton);
  window.addEventListener("resize", () => placeDeckExpressionPopup(popup, emojiButton), {
    signal,
  });
  onPhoneLayoutChange(() => close(), signal);
}
