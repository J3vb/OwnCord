/**
 * Where the user profile card sits on screen. Pure: the caller measures the
 * card and the window and writes the result.
 *
 * `placeNearPoint` is the card beside a click point, the way it has always
 * opened. `placeBeside` is the Command Deck card beside the row or name it
 * came from, with an arrow pointing back at it.
 */

/** The window's size in CSS px. */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** The card's size in CSS px. */
export interface PanelSize {
  readonly width: number;
  readonly height: number;
}

/** Keeps the card clear of the window edges on both axes. */
const VIEWPORT_MARGIN = 8;
/** Breathing room between the click point and the card. */
const ANCHOR_GAP = 8;

/**
 * Place the card beside the anchor, flipping and clamping so it always lands
 * fully on screen — Discord opens its popout away from whichever edge the
 * clicked row is nearest.
 */
export function placeNearPoint(
  anchorX: number,
  anchorY: number,
  size: PanelSize,
  viewport: Viewport,
): { left: number; top: number } {
  const vw = viewport.width;
  const vh = viewport.height;
  const width = size.width;
  const height = size.height;

  // Prefer the right of the anchor and flip left when there is no room. The
  // member list sits against the right edge, so flipping is the usual case.
  let left = anchorX + ANCHOR_GAP;
  if (left + width > vw - VIEWPORT_MARGIN) {
    left = anchorX - width - ANCHOR_GAP;
  }
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - width - VIEWPORT_MARGIN));

  // Align the top with the click, then lift the card just enough to fit.
  let top = anchorY;
  if (top + height > vh - VIEWPORT_MARGIN) {
    top = vh - height - VIEWPORT_MARGIN;
  }
  top = Math.max(VIEWPORT_MARGIN, top);
  return { left, top };
}

/** Space kept between the card and the window's edges. */
const EDGE = 8;
/** Space between the card's edge and the rect it points at; the arrow fills it. */
const GAP = 10;
/** The arrow never sits closer than this to the card's rounded corners. */
const ARROW_INSET = 18;

/** Which side of the rect the card sits on. */
export type BesideSide = "left" | "right";

export interface BesidePlacement {
  readonly left: number;
  readonly top: number;
  /** The tallest the card may be; its body scrolls past it. */
  readonly maxHeight: number;
  /** The arrow's vertical offset from the card's top, at the rect's middle. */
  readonly arrow: number;
  readonly side: BesideSide;
}

/**
 * The card beside `anchor`: to its right when it fits, else to its left, else
 * on the roomier side pushed inside the window. The top lines up with the
 * rect's top and is pushed in from the window's edges; the arrow points at
 * the rect's middle, kept off the card's corners.
 */
export function placeBeside(
  anchor: DOMRect,
  panel: PanelSize,
  viewport: Viewport,
): BesidePlacement {
  const rightLeft = anchor.right + GAP;
  const leftLeft = anchor.left - GAP - panel.width;
  const fitsRight = rightLeft + panel.width <= viewport.width - EDGE;
  const fitsLeft = leftLeft >= EDGE;
  const roomRight = viewport.width - anchor.right;
  const side: BesideSide = fitsRight || (!fitsLeft && roomRight >= anchor.left) ? "right" : "left";
  const maxLeft = Math.max(EDGE, viewport.width - panel.width - EDGE);
  const left = Math.min(Math.max(side === "right" ? rightLeft : leftLeft, EDGE), maxLeft);

  const maxHeight = Math.max(0, viewport.height - 2 * EDGE);
  const height = Math.min(panel.height, maxHeight);
  const top = Math.max(EDGE, Math.min(anchor.top, viewport.height - EDGE - height));

  const middle = anchor.top + anchor.height / 2 - top;
  const arrow = Math.min(
    Math.max(middle, ARROW_INSET),
    Math.max(ARROW_INSET, height - ARROW_INSET),
  );
  return { left, top, maxHeight, arrow, side };
}
