/**
 * The newer-page failure mark of `messages.store`: a "load newer" fetch below a
 * detached window failed, so the list offers Retry at its bottom and stops
 * paging on its own. It sits beside the store, not in it, because `messages.store.ts`
 * is at its 500-line cap; the older-page mark is `setOlderLoadFailed` there.
 *
 * The mark remembers the newest delivered row it failed at and counts only
 * while the window is still detached and still ends at that row. Replacing the
 * window (a jump, a tail reload, a content clear) therefore ends it with no
 * reducer having to clear it.
 */
import type { MessagesState } from "../features/messaging/messageModel";
import { messagesStore } from "./messages.store";

function newestSentRow(state: MessagesState, channelId: number): number {
  return state.messagesByChannel.get(channelId)?.findLast((m) => m.id > 0)?.id ?? 0;
}

/** Whether `channelId`'s newer-page failure still applies to its window in `state`. */
export function isNewerLoadFailed(state: MessagesState, channelId: number): boolean {
  const at = state.newerLoadFailed?.get(channelId);
  return (
    at !== undefined &&
    state.detachedChannels.has(channelId) &&
    newestSentRow(state, channelId) === at
  );
}

/** Record that the channel's newer-page fetch failed at its current newest row
 *  (the list offers Retry at its bottom), or clear the mark. */
export function setNewerLoadFailed(channelId: number, failed: boolean): void {
  messagesStore.setState((prev) => {
    const at = failed ? newestSentRow(prev, channelId) : undefined;
    if (prev.newerLoadFailed?.get(channelId) === at) return prev;
    const next = new Map(prev.newerLoadFailed);
    if (at === undefined) next.delete(channelId);
    else next.set(channelId, at);
    return { ...prev, newerLoadFailed: next };
  });
}

/** Whether the channel's last newer-page fetch failed and its window has not changed since. */
export function hasNewerLoadFailed(channelId: number): boolean {
  return messagesStore.select((s) => isNewerLoadFailed(s, channelId));
}
