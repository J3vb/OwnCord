/**
 * Opening a thread, or a channel's Threads list, from outside the channel view:
 * a followed thread's sidebar row, or a parent's "N more" row.
 *
 * Both need the parent channel mounted first, and the channel view only exists
 * once navigation lands, so a request waits here until the channel controller
 * says the parent is mounted. A request for a parent that never mounts is
 * dropped by the next channel that does.
 */

import { channelsStore } from "../../stores/channels.store";
import { navigateToChannel } from "../navigation/channelNavigation";

export type ThreadNavigationRequest =
  | { readonly kind: "thread"; readonly threadId: number; readonly parentId: number }
  | { readonly kind: "list"; readonly parentId: number };

/** The channel view's side of the hand-off. */
export interface ThreadNavigationConsumer {
  /** The channel mounted now, or null. */
  readonly currentChannelId: number | null;
  open(request: ThreadNavigationRequest): void;
}

let consumer: ThreadNavigationConsumer | null = null;
let pending: ThreadNavigationRequest | null = null;

/** A message to scroll to once a thread's panel is up (a link into the thread). */
let pendingJump: { readonly threadId: number; readonly messageId: number } | null = null;
/** A panel that is already open for its thread takes a jump at once; true when it did. */
type ThreadJumpListener = (threadId: number, messageId: number) => boolean;
const jumpListeners = new Set<ThreadJumpListener>();

/** An open thread panel listens for jumps to its own messages; returns the way to stop. */
export function onThreadJump(listener: ThreadJumpListener): () => void {
  jumpListeners.add(listener);
  return () => void jumpListeners.delete(listener);
}

/** The panel just mounted for `threadId` asks for the message a link named, once. */
export function takeThreadJump(threadId: number): number | undefined {
  const jump = pendingJump;
  if (jump?.threadId !== threadId) return undefined;
  pendingJump = null;
  return jump.messageId;
}

/** The channel controller registers itself while it exists. */
export function setThreadNavigationConsumer(next: ThreadNavigationConsumer | null): void {
  consumer = next;
  pending = null;
  // A jump belongs to the open that set it; a new controller starts clean.
  pendingJump = null;
}

/** The channel controller calls this once `channelId` is mounted. */
export function settleThreadNavigation(channelId: number): void {
  const waiting = pending;
  pending = null;
  if (waiting !== null && waiting.parentId === channelId) {
    consumer?.open(waiting);
    return;
  }
  // The waiting open was dropped by another channel mounting: its jump goes with it.
  if (waiting !== null) pendingJump = null;
}

/** False when the parent is not one the reader can list, so nothing was opened. */
function submit(next: ThreadNavigationRequest): boolean {
  // A parent the reader cannot list has no row to come from; do nothing.
  if (!channelsStore.getState().channels.has(next.parentId)) {
    pendingJump = null;
    return false;
  }
  if (consumer?.currentChannelId === next.parentId) {
    consumer.open(next);
    return true;
  }
  pending = next;
  navigateToChannel(next.parentId);
  return true;
}

/**
 * Open the parent channel and the thread's panel, scrolled to `messageId` when given.
 * False when the parent is not in the reader's channel list and nothing opened.
 */
export function requestOpenThread(threadId: number, parentId: number, messageId?: number): boolean {
  pendingJump = null;
  if (messageId !== undefined && ![...jumpListeners].some((l) => l(threadId, messageId))) {
    pendingJump = { threadId, messageId };
  }
  return submit({ kind: "thread", threadId, parentId });
}

/** Open the parent channel and its Threads list. */
export function requestOpenThreadList(parentId: number): void {
  // A different open supersedes a jump still waiting for its panel.
  pendingJump = null;
  submit({ kind: "list", parentId });
}
