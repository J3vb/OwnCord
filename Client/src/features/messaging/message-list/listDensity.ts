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
import { isServerRowKind } from "@lib/text/messageKind";
import { SCROLL_BOTTOM_THRESHOLD } from "./listShared";
import type { VirtualItem, VirtualItemMessage } from "./virtualItems";
import {
  LOG_FIRST_MARGIN_PX,
  LOG_FIT_ENTER_PX,
  LOG_FIT_LEAVE_PX,
  LOG_FULL_ENTER_PX,
  LOG_FULL_LEAVE_PX,
  LOG_LINE_PX,
  LOG_REPLY_PX,
  LOG_ROW_MIN_PX,
  LOG_TEXT_INSET_PX,
  LOG_TIGHT_TEXT_INSET_PX,
} from "./logGutter";

export type ChatDensity = "cosy" | "compact" | "log" | "log-tight";

/** The look `listRoot` is drawn in: Log while the page has `html.chat-log`
 *  and the list `log-fit` (its tight step while the list also has
 *  `log-tight`), Compact while the page has `html.compact-mode`, else Cosy.
 *  A list not mounted yet reads the main document. */
export function appliedDensity(listRoot: Element | null): ChatDensity {
  const html = (listRoot?.ownerDocument ?? document).documentElement;
  if (html.classList.contains("chat-log") && listRoot?.classList.contains("log-fit") === true) {
    return listRoot.classList.contains("log-tight") ? "log-tight" : "log";
  }
  return html.classList.contains("compact-mode") ? "compact" : "cosy";
}

/** Where Log may be drawn: the main chat, not a feature view or the call chat
 *  (the thread panel is outside `.chat-area`). */
const MAIN_CHAT = ".chat-area:not(.feature-view):not(.chat-area--call-chat)";

/** Sets or removes `log-fit` and `log-tight` on the list root, in every
 *  density, so a list is ready the moment Log is picked. A list in the main
 *  chat is in full Log (`log-fit`) from `LOG_FULL_ENTER_PX`, kept down to
 *  `LOG_FULL_LEAVE_PX`; below that in the tight step (both classes) from
 *  `LOG_FIT_ENTER_PX`, a list already in Log keeping it down to
 *  `LOG_FIT_LEAVE_PX`; else in neither. Any other list never has them. A
 *  width of 0 (hidden, or not attached) changes nothing. */
export function syncLogFit(st: { readonly root: HTMLElement | null }): void {
  const root = st.root;
  const width = root?.clientWidth ?? 0;
  if (root === null || width === 0) return;
  const log = root.classList.contains("log-fit");
  const full = log && !root.classList.contains("log-tight");
  const fits =
    root.closest(MAIN_CHAT) !== null && width >= (log ? LOG_FIT_LEAVE_PX : LOG_FIT_ENTER_PX);
  root.classList.toggle("log-fit", fits);
  root.classList.toggle(
    "log-tight",
    fits && width < (full ? LOG_FULL_LEAVE_PX : LOG_FULL_ENTER_PX),
  );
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
  /** The reply quote's line above the text, on a row that replies. */
  readonly replyLine: number;
  /** The widest a media box is drawn; Infinity where it is not capped. */
  readonly mediaCap: number;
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

/** Log's average glyph width at 16 px text (14 px message text), measured in
 *  the browser suite (log-row-layout.test.ts, about 6.7) and rounded up, so a
 *  wrapped row is estimated a line too tall rather than too short. */
export const LOG_CHAR_WIDTH = 7;

/** What each Log step's text column loses from the list's width. */
const LOG_INSET: Partial<Record<ChatDensity, number>> = {
  log: LOG_TEXT_INSET_PX,
  "log-tight": LOG_TIGHT_TEXT_INSET_PX,
};

export function densityInputs(density: ChatDensity, listWidth: number): DensityInputs {
  const inset = LOG_INSET[density];
  if (inset !== undefined) {
    const textWidth = listWidth - inset;
    return {
      firstBase: LOG_FIRST_MARGIN_PX + LOG_ROW_MIN_PX,
      groupedBase: LOG_ROW_MIN_PX,
      lineHeight: LOG_LINE_PX,
      textWidth,
      charWidth: LOG_CHAR_WIDTH,
      replyLine: LOG_REPLY_PX,
      mediaCap: textWidth,
    };
  }
  const compact = density === "compact";
  return {
    firstBase: compact ? COMPACT_FIRST_PX : COSY_FIRST_PX,
    groupedBase: compact ? COMPACT_GROUPED_PX : COSY_GROUPED_PX,
    lineHeight: compact ? COMPACT_LINE_PX : TEXT_LINE_HEIGHT,
    textWidth: listWidth - ROW_HORIZONTAL_PADDING,
    charWidth: AVERAGE_CHAR_WIDTH,
    replyLine: 0,
    mediaCap: Infinity,
  };
}

/** The density a message row is drawn in: Log's rules skip a server row (a
 *  call, group, pin or welcome row), which keeps Cosy's look there. */
function rowDensity(item: VirtualItemMessage, density: ChatDensity): ChatDensity {
  return LOG_INSET[density] !== undefined && isServerRowKind(item.message.kind) ? "cosy" : density;
}

/** A message row's estimate inputs in `density`, with `base`: the row's
 *  height for one line of text, its reply quote line included. In Log the
 *  header is out of the row's flow, so a row of files with no text has no
 *  text line at all. */
export function rowEstimateInputs(
  item: VirtualItemMessage,
  density: ChatDensity,
  listWidth: number,
): DensityInputs & { readonly base: number } {
  const own = rowDensity(item, density);
  const inputs = densityInputs(own, listWidth);
  const { message } = item;
  const textless =
    LOG_INSET[own] !== undefined && message.content === "" && message.attachments.length > 0;
  let base = item.isGrouped ? inputs.groupedBase : inputs.firstBase;
  if (message.replyTo !== null) base += inputs.replyLine;
  if (textless) base -= inputs.lineHeight;
  return { ...inputs, base };
}

/** The list's own top padding in each density (`.messages-container` in
 *  chat-area.css, and in compact-mode.css): the rows start this far down. */
const LIST_PAD_TOP_PX: Readonly<Record<ChatDensity, number>> = {
  cosy: 16,
  compact: 8,
  log: 16,
  "log-tight": 16,
};
/** A first row's top margin (messages.css `--message-group-spacing`,
 *  compact-mode.css and deck-chat.css); a grouped row has none. */
const FIRST_ROW_MARGIN_PX: Readonly<Record<ChatDensity, number>> = {
  cosy: 17,
  compact: 4,
  log: LOG_FIRST_MARGIN_PX,
  "log-tight": LOG_FIRST_MARGIN_PX,
};

/** The top margin of item `index` in `density`. Cosy and Log drop a first
 *  row's margin under a day divider; Compact's own rule keeps it. */
function topMargin(items: readonly VirtualItem[], index: number, density: ChatDensity): number {
  const item = items[index];
  if (item?.kind !== "message" || item.isGrouped) return 0;
  const own = rowDensity(item, density);
  if (own !== "compact" && items[index - 1]?.kind === "divider") return 0;
  return FIRST_ROW_MARGIN_PX[own];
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
