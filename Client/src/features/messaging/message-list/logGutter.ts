/**
 * The sizes of the Log chat density, in px: a gutter at the left of each row
 * holds the clock time, the 18 px avatar and the name, and the message flows
 * to its right. `deck-chat.css` draws these numbers and the row estimate
 * (listDensity.ts) adds them up; tests/unit/deck/deck-chat-css.test.ts keeps
 * the two equal.
 */

/** The time column: fits "12:59 PM" and "23:59" at the largest text size. */
export const LOG_TIME_PX = 72;
/** The one gap, between the time and the avatar. */
export const LOG_GAP_PX = 8;
/** The avatar, a 7 px gap and the name. */
export const LOG_WHO_PX = 112;
export const LOG_GUTTER_PX = LOG_TIME_PX + LOG_GAP_PX + LOG_WHO_PX;
/** The tight step (`log-tight`): no avatar, and a shorter column for the name
 *  alone; the time column is unchanged. */
export const LOG_TIGHT_WHO_PX = 72;
export const LOG_TIGHT_GUTTER_PX = LOG_TIME_PX + LOG_GAP_PX + LOG_TIGHT_WHO_PX;

/** A line of message text, and a row's minimum height with its 2 + 2 px padding. */
export const LOG_LINE_PX = 21;
export const LOG_ROW_MIN_PX = 25;
export const LOG_ROW_PAD_Y_PX = 2;
/** The row's right padding. */
export const LOG_ROW_PAD_X_PX = 6;
/** The top margin of a row that starts a group. */
export const LOG_FIRST_MARGIN_PX = 6;
/** The reply quote's 20 px line and its 2 px top margin. */
export const LOG_REPLY_PX = 22;
/** The list's own left and right padding together (10 and 14). */
export const LOG_LIST_PAD_X_PX = 24;
/** The row's left border, kept from Cosy (messages.css). */
const ROW_BORDER_PX = 2;
/** What the list's width loses before the text column: its padding, the
 *  row's border, the gutter and the row's right padding. */
export const LOG_TEXT_INSET_PX =
  LOG_LIST_PAD_X_PX + ROW_BORDER_PX + LOG_GUTTER_PX + LOG_ROW_PAD_X_PX;
export const LOG_TIGHT_TEXT_INSET_PX =
  LOG_LIST_PAD_X_PX + ROW_BORDER_PX + LOG_TIGHT_GUTTER_PX + LOG_ROW_PAD_X_PX;

/** A main chat list at least this wide takes Log, and keeps it until it is
 *  narrower than the leave width (a scrollbar's width lower, so neither a
 *  scrollbar appearing nor a small drag flips it). */
export const LOG_FULL_ENTER_PX = 560;
export const LOG_FULL_LEAVE_PX = 544;
/** Below full Log, a main chat list at least this wide takes the tight step,
 *  and keeps Log (tight) until it is narrower than the leave width. */
export const LOG_FIT_ENTER_PX = 360;
export const LOG_FIT_LEAVE_PX = 344;
