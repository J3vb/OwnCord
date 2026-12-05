// The pieces of a history-window install shared by the reducers in
// historyWindows.ts and historyGap.ts: which loaded rows outlive a fetched page,
// whether a page reaches the loaded rows, and the state a window install leaves.
import type { Message, MessagesState } from "./messageModel";
import { isUnreconciledEcho } from "./echoReconcile";

/** The rows of the loaded window that outlive a fetched page: live rows newer
 *  than the fetch floor, and optimistic rows the page does not echo. */
export function carryRows(
  previous: readonly Message[],
  trimmed: readonly Message[],
  carryFloor: number,
): Message[] {
  const snapshotIds = new Set(trimmed.map((m) => m.id));
  // A pending/OFFLINE-failed row whose chat_send_ok ack was lost to the same
  // disconnect that forced this resync would otherwise survive forever
  // (its id stays 0, so it can never collide with the real id above) while
  // the fresh snapshot already carries its persisted echo — drop it rather
  // than show both. Each snapshot row is consumed by at most one carried
  // row so two genuinely distinct sends with identical text each keep a row.
  const consumedEchoes = new Set<number>();
  return previous.filter((m) => {
    if (snapshotIds.has(m.id)) return false;
    if (m.status === "sent") return m.id > carryFloor;
    const echoIdx = trimmed.findIndex((s, i) => !consumedEchoes.has(i) && isUnreconciledEcho(m, s));
    if (echoIdx === -1) return true;
    consumedEchoes.add(echoIdx);
    return false;
  });
}

/** Whether a page whose oldest row is `minId` reaches what was loaded at fetch
 *  start, or the unbroken tail an install left since, with no gap between. */
export function pageReaches(
  prev: MessagesState,
  channelId: number,
  previous: readonly Message[],
  minId: number,
): boolean {
  const tail = prev.loadedChannels.has(channelId) && !prev.detachedChannels.has(channelId);
  return (
    minId <= (prev.loadWatermark?.get(channelId) ?? 0) ||
    (tail && previous.some((m) => m.status === "sent" && m.id >= minId))
  );
}

/** The state after a history window replaced one channel's rows: loaded, no
 *  longer loading, `hasMore` and `detached` as given. */
export function withChannelWindow(
  prev: MessagesState,
  channelId: number,
  merged: readonly Message[],
  hasMoreAbove: boolean,
  detached: boolean,
): MessagesState {
  const updatedMessages = new Map(prev.messagesByChannel);
  updatedMessages.set(channelId, merged);

  const updatedLoaded = new Set(prev.loadedChannels);
  updatedLoaded.add(channelId);

  const updatedHasMore = new Map(prev.hasMore);
  updatedHasMore.set(channelId, hasMoreAbove);

  const updatedLoadState = new Map(prev.historyLoadState);
  updatedLoadState.delete(channelId);

  const updatedDetached = new Set(prev.detachedChannels);
  if (detached) updatedDetached.add(channelId);
  else updatedDetached.delete(channelId);

  return {
    ...prev,
    messagesByChannel: updatedMessages,
    loadedChannels: updatedLoaded,
    hasMore: updatedHasMore,
    historyLoadState: updatedLoadState,
    detachedChannels: updatedDetached,
  };
}
