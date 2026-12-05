// A reload whose page stops short of the rows the reader is on, with a gap
// between: the reader keeps those rows as a detached window instead of the page
// replacing them. reduceSetMessages runs for every other install.
import type { MessageResponse } from "../../lib/types";
import { MAX_MESSAGES_PER_CHANNEL, messageResponseToMessage } from "./messageModel";
import type { Message, MessagesState } from "./messageModel";
import { endLoadJournal } from "./loadJournal";
import { carryRows, pageReaches, withChannelWindow } from "./historyWindowParts";

/**
 * The loaded rows a splice keeps when its page stops short of them, with a gap
 * between, while the reader is on one of them (`anchorId`): the rows below the
 * gap and the optimistic rows the page does not echo. Null when the page
 * replaces the window instead: no reader is held there, the page reaches the
 * loaded rows, or it is the whole channel.
 */
function keptAcrossGap(
  prev: MessagesState,
  channelId: number,
  previous: readonly Message[],
  trimmed: readonly Message[],
  hasMore: boolean,
  anchorId: number | null,
): Message[] | null {
  const minId = trimmed[0]?.id;
  if (anchorId === null || minId === undefined || !hasMore) return null;
  if (anchorId >= minId || pageReaches(prev, channelId, previous, minId)) return null;
  if (!previous.some((m) => m.status === "sent" && m.id === anchorId)) return null;
  // Rows newer than the gap (a live row that landed meanwhile) belong with
  // the page, which this window no longer shows. So does a pending row whose
  // echo the page holds: it was delivered, and Jump to Present shows it.
  const pending = carryRows(previous, trimmed, Infinity);
  return [...previous.filter((m) => m.status === "sent" && m.id < minId), ...pending];
}

/** The state with `kept` as the channel's window: loaded and detached, so
 *  "Jump to Present" reaches the page's newer rows and no live row lands
 *  across the gap. */
function holdRows(prev: MessagesState, channelId: number, kept: readonly Message[]): MessagesState {
  const previous = prev.messagesByChannel.get(channelId) ?? [];
  const rows =
    kept.length === previous.length && kept.every((m, i) => m === previous[i]) ? previous : kept;
  const next = withChannelWindow(prev, channelId, rows, prev.hasMore.get(channelId) ?? true, true);
  const updatedWatermark = new Map(prev.loadWatermark ?? []);
  updatedWatermark.delete(channelId);
  return endLoadJournal({ ...next, loadWatermark: updatedWatermark }, channelId);
}

/**
 * setMessages' reducer for a splice (`splice`) whose newest-first page stops
 * short of the loaded rows while the reader is on one of them (`anchorId`):
 * the window keeps the reader's rows, detached, and the page is left out. Null
 * when the page installs as usual (reduceSetMessages).
 */
export function reduceHoldAcrossGap(
  prev: MessagesState,
  channelId: number,
  messages: readonly MessageResponse[],
  hasMore: boolean,
  splice: boolean,
  anchorId: number | null,
): MessagesState | null {
  if (!splice || anchorId === null) return null;
  const converted = messages.map(messageResponseToMessage).toReversed();
  const trimmed = converted.slice(Math.max(0, converted.length - MAX_MESSAGES_PER_CHANNEL));
  const previous = prev.messagesByChannel.get(channelId) ?? [];
  const kept = keptAcrossGap(prev, channelId, previous, trimmed, hasMore, anchorId);
  return kept === null ? null : holdRows(prev, channelId, kept);
}
