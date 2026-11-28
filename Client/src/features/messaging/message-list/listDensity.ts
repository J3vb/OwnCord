/**
 * The density a message list is drawn in right now, and what it changes in the
 * list's height bookkeeping: the inputs of the row estimate, the key a
 * measured height is remembered under, and when a resize pass must estimate
 * the unmeasured rows again.
 *
 * The density is read from the classes the DOM has, never from the stored
 * preference: the rows on screen are drawn by the classes, so a height
 * measured or estimated in one look is never taken for another.
 */
import { AVERAGE_CHAR_WIDTH, ROW_HORIZONTAL_PADDING, TEXT_LINE_HEIGHT } from "./estimateTerms";
import { SCROLL_BOTTOM_THRESHOLD } from "./listShared";
import type { VirtualItem } from "./virtualItems";

export type ChatDensity = "cosy" | "compact";

/** The look `listRoot` is drawn in: Compact while the page has
 *  `html.compact-mode`, else Cosy. A list not mounted yet reads the
 *  main document. */
export function appliedDensity(listRoot: Element | null): ChatDensity {
  const html = (listRoot?.ownerDocument ?? document).documentElement;
  return html.classList.contains("compact-mode") ? "compact" : "cosy";
}

/** What a message row's estimate is built from in one density, in px. */
export interface DensityInputs {
  /** A first row holding one line of text, with its top margin. */
  readonly firstBase: number;
  /** A grouped row holding one line of text, with its top margin. */
  readonly groupedBase: number;
  /** Each further wrapped line of text. */
  readonly lineHeight: number;
  /** The text column's width. */
  readonly textWidth: number;
  /** Average glyph width of the message font. */
  readonly charWidth: number;
}

/** Cosy: a first row is `min-height` 2.75rem (44 px) plus its 17 px top margin;
 *  a grouped row is 1.375rem (22 px) with no margin (messages.css). */
const COSY_FIRST_PX = 61;
const COSY_GROUPED_PX = 22;

/** Compact, as `compact-mode.css` draws it at 16 px text, measured in the
 *  browser suite (compact-estimate.test.ts): a line of `--font-size-sm` text
 *  at line-height 1.25 is 16.25 px; a grouped row is one line and its 2 + 2 px
 *  padding (20 px); a first row adds the header line (40 px) and its 4 px top
 *  margin, which it keeps under a day divider too. */
const COMPACT_FIRST_PX = 44;
const COMPACT_GROUPED_PX = 20;
const COMPACT_LINE_PX = 16.25;

export function densityInputs(density: ChatDensity, listWidth: number): DensityInputs {
  const textWidth = listWidth - ROW_HORIZONTAL_PADDING;
  if (density === "compact") {
    return {
      firstBase: COMPACT_FIRST_PX,
      groupedBase: COMPACT_GROUPED_PX,
      lineHeight: COMPACT_LINE_PX,
      textWidth,
      charWidth: AVERAGE_CHAR_WIDTH,
    };
  }
  return {
    firstBase: COSY_FIRST_PX,
    groupedBase: COSY_GROUPED_PX,
    lineHeight: TEXT_LINE_HEIGHT,
    textWidth,
    charWidth: AVERAGE_CHAR_WIDTH,
  };
}

/** The list's own top padding in each density (`.messages-container` in
 *  chat-area.css, and in compact-mode.css): the rows start this far down. */
const LIST_PAD_TOP_PX: Readonly<Record<ChatDensity, number>> = { cosy: 16, compact: 8 };
/** A first row's top margin (messages.css `--message-group-spacing`, and
 *  compact-mode.css); a grouped row has none. */
const FIRST_ROW_MARGIN_PX: Readonly<Record<ChatDensity, number>> = { cosy: 17, compact: 4 };

/** The top margin of item `index` in `density`. Cosy drops a first row's
 *  margin under a day divider; Compact's own rule keeps it. */
function topMargin(items: readonly VirtualItem[], index: number, density: ChatDensity): number {
  const item = items[index];
  if (item?.kind !== "message" || item.isGrouped) return 0;
  if (density === "cosy" && items[index - 1]?.kind === "divider") return 0;
  return FIRST_ROW_MARGIN_PX[density];
}

/** How far item `index`'s box moves down the scroller when the list's look
 *  goes from the one `basis` was estimated in to `density`, with its offset
 *  in the heights unchanged. The heights count a row from the top of its
 *  margin and leave out the list's padding, and both differ between looks,
 *  so a pass that holds the reader's row adds this. */
export function anchorShift(
  basis: EstimateBasis,
  density: ChatDensity,
  items: readonly VirtualItem[],
  index: number,
): number {
  const from = basis.estimateDensity;
  const pad = LIST_PAD_TOP_PX[density] - LIST_PAD_TOP_PX[from];
  return pad + topMargin(items, index, density) - topMargin(items, index, from);
}

/** The key a measured row height is remembered under in `density`: Cosy keeps
 *  `baseKey` as it is, every other density is a key of its own, so a height
 *  drawn in one look never seeds another. */
export function densityKey(baseKey: string, density: ChatDensity): string {
  return density === "cosy" ? baseKey : `${baseKey}|${density}`;
}

/** The width and density a list's unmeasured rows were last estimated at. */
export interface EstimateBasis {
  estimateWidth: number | undefined;
  estimateDensity: ChatDensity;
  readonly heightCache: Map<string, number>;
}

/** What a resize pass that finds the list `width` px wide in `density` must
 *  redo: nothing, the estimates for a new width, or every height for a new
 *  density. A width of 0 is a list with no layout (hidden), which says
 *  nothing about its width. */
export type Reseed = "none" | "width" | "density";

export function needsReseed(basis: EstimateBasis, width: number, density: ChatDensity): Reseed {
  if (density !== basis.estimateDensity) return "density";
  return width > 0 && width !== basis.estimateWidth ? "width" : "none";
}

/** What the list last knew of the reader's place: the scroll position and the
 *  distance from the bottom at the last scroll event or pass. */
export interface ReaderRecord {
  readerScrollTop: number;
  bottomGapBeforeResize: number;
}

/** False between a change of look and the pass that handles it: a scroll
 *  event then is the browser clamping the shortened content, not the reader,
 *  and must not replace the place recorded before the change. */
export function lookSettled(st: EstimateBasis & { readonly root: Element | null }): boolean {
  return appliedDensity(st.root) === st.estimateDensity;
}

/** A scroll event's record of the reader's place (`gap` is its distance from
 *  the bottom): kept only while the list is laid out and its look settled. */
export function recordReaderPlace(
  st: ReaderRecord & EstimateBasis & { readonly root: Element | null },
  m: { readonly scrollTop: number; readonly clientHeight: number },
  gap: number,
): void {
  if (m.clientHeight === 0 || !lookSettled(st)) return;
  st.bottomGapBeforeResize = gap;
  st.readerScrollTop = m.scrollTop;
}

/** Where the reader was before what this pass is handling. Rows that shrink
 *  to a new look make the content shorter, and the browser clamps the scroll
 *  position at layout, before the pass: a reader a few hundred px up then
 *  reads as at the bottom. So under a new look the place is the one recorded
 *  before it; otherwise the live one, with a row that grew near the bottom
 *  not unpinning a reader who was at it. */
export function readerPlace(
  record: ReaderRecord,
  reseed: Reseed,
  live: { readonly scrollTop: number; readonly nearBottom: boolean },
): { scrollTop: number; atBottom: boolean } {
  const wasAtBottom = record.bottomGapBeforeResize < SCROLL_BOTTOM_THRESHOLD;
  if (reseed === "density") return { scrollTop: record.readerScrollTop, atBottom: wasAtBottom };
  return { scrollTop: live.scrollTop, atBottom: live.nearBottom || wasAtBottom };
}

/** Makes `width` and `density` the basis the next estimates use. Under a new
 *  density every measured height is stale, the rows off screen too, so they
 *  are dropped and estimated again; a new width keeps them, as each row is
 *  measured again when it is drawn. */
export function takeEstimateBasis(basis: EstimateBasis, width: number, density: ChatDensity): void {
  if (width > 0) basis.estimateWidth = width;
  if (density !== basis.estimateDensity) basis.heightCache.clear();
  basis.estimateDensity = density;
}
