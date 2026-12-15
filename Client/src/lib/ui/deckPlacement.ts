/**
 * Placement for the Command Deck's anchored popovers: where a panel sits
 * above its button, kept inside the window, with its arrow over the button.
 */

/** Fired on `window` after the Deck frame moves a sidebar slot between the
 *  sidebar and the status bar, so an open popover anchored inside re-places. */
export const DECK_SLOT_MOVED = "deck-slot-moved";

/** Space kept between the panel and the window's edges. */
export const EDGE = 8;
/** Space between the panel's arrow tip and its button. */
export const GAP = 10;
/** The arrow never sits closer than this to the panel's rounded corners. */
export const ARROW_INSET = 18;

/** Centred on the button where the window allows, otherwise pushed in from
 *  the nearer edge, with the arrow kept over the button. */
function across(
  anchor: DOMRect,
  panelWidth: number,
  viewportWidth: number,
): { left: number; arrow: number } {
  const centre = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(EDGE, viewportWidth - panelWidth - EDGE);
  const left = Math.min(Math.max(centre - panelWidth / 2, EDGE), maxLeft);
  const arrow = Math.min(Math.max(centre - left, ARROW_INSET), panelWidth - ARROW_INSET);
  return { left, arrow };
}

/** Where the panel goes: above `top` (the top of the status bar, or of the
 *  button itself), placed across as `across` says. */
export function placePopover(
  anchor: DOMRect,
  panelWidth: number,
  viewport: { width: number; height: number },
  top = anchor.top,
): { left: number; bottom: number; maxHeight: number; arrow: number } {
  const { left, arrow } = across(anchor, panelWidth, viewport.width);
  const bottom = viewport.height - top + GAP;
  const maxHeight = Math.max(0, top - GAP - EDGE);
  return { left, bottom, maxHeight, arrow };
}

/** Where a dropdown goes: under its field, placed across as `across` says,
 *  as tall as the window leaves below it. */
export function placeBelow(
  anchor: DOMRect,
  panelWidth: number,
  viewport: { width: number; height: number },
): { left: number; top: number; maxHeight: number; arrow: number } {
  const { left, arrow } = across(anchor, panelWidth, viewport.width);
  const top = anchor.bottom + GAP;
  const maxHeight = Math.max(0, viewport.height - top - EDGE);
  return { left, top, maxHeight, arrow };
}
