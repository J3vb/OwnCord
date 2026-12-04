/**
 * What the thread surfaces need to decide and to send: who may change
 * a thread, why its composer is closed, and the `thread_*` frames. Loaded with
 * the lazy panel, dialog and popover, never at startup.
 *
 * A thread has no permission state of its own, so "moderator" is read from its
 * parent channel's server verdict (`canDeleteOthers`, which is MANAGE_MESSAGES
 * there), falling back to the role on a server that never said.
 */

import { channelBitOrRole } from "@stores/permissions";
import { channelsStore } from "@stores/channels.store";
import { uiStore } from "@stores/ui.store";
import type { WsClient } from "@lib/ws";
import type { ThreadAutoArchiveMinutes, ThreadInfo, ThreadUpdatePayload } from "@lib/types";
import { threadsText } from "../../i18n/threads";

/** The periods the dialog offers, shortest first; 24 hours is the default. */
export const AUTO_ARCHIVE_CHOICES: readonly ThreadAutoArchiveMinutes[] = [60, 1440, 4320, 10080];
export const DEFAULT_AUTO_ARCHIVE: ThreadAutoArchiveMinutes = 1440;
const PERIOD_KEYS = {
  60: "period.60",
  1440: "period.1440",
  4320: "period.4320",
  10080: "period.10080",
} as const satisfies Record<ThreadAutoArchiveMinutes, string>;

/** The label of an idle period. */
export function periodLabel(minutes: ThreadAutoArchiveMinutes): string {
  return threadsText(PERIOD_KEYS[minutes]);
}

/** The server's limit on a thread name, in characters. */
export const THREAD_NAME_MAX = 100;

/** Whether the viewer moderates the thread's parent channel. */
export function isThreadModerator(thread: Pick<ThreadInfo, "parent_id">): boolean {
  return channelBitOrRole(channelsStore.getState().channels.get(thread.parent_id)?.canDeleteOthers);
}

/** Rename and archive: the thread's owner or a moderator (a locked thread is the moderator's). */
export function canManageThread(thread: ThreadInfo, userId: number): boolean {
  if (isThreadModerator(thread)) return true;
  return !thread.locked && thread.owner_id !== null && thread.owner_id === userId;
}

/** Why the composer is closed for a locked thread; null when it is open. */
export function threadComposerReason(thread: ThreadInfo): string | null {
  return thread.locked && !isThreadModerator(thread) ? threadsText("composer.locked") : null;
}

/** The name as the server will take it: trimmed, 1..100 characters, or null. */
export function cleanThreadName(raw: string): string | null {
  const name = raw.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= THREAD_NAME_MAX ? name : null;
}

/** The default name for a thread started on `content`: its first line, cut to fit. */
export function suggestThreadName(content: string): string {
  const line = content.split("\n").find((l) => l.trim() !== "") ?? "";
  return Array.from(line.trim()).slice(0, THREAD_NAME_MAX).join("").trim();
}

/** Whether the socket can take a frame now (a dropped one would be lost silently). */
export function isConnected(): boolean {
  return uiStore.getState().connectionStatus === "connected";
}

type UpdateFields = Omit<ThreadUpdatePayload, "thread_id">;

/** Send a `thread_update`; false when the socket is down. The new state arrives as `thread_changed`. */
export function sendThreadUpdate(ws: WsClient, threadId: number, fields: UpdateFields): boolean {
  if (!isConnected()) return false;
  ws.send({ type: "thread_update", payload: { thread_id: threadId, ...fields } });
  return true;
}

/**
 * What a settings save must send: only the fields that differ from the thread (a patch that changes
 * nothing is not sent). `tagIds` is null for a thread that is not a forum post.
 */
export function threadEditChanges(
  thread: ThreadInfo,
  next: { readonly minutes: ThreadAutoArchiveMinutes; readonly tagIds: readonly number[] | null },
): UpdateFields | null {
  const fields: { auto_archive_minutes?: ThreadAutoArchiveMinutes; tag_ids?: number[] } = {};
  if (next.minutes !== thread.auto_archive_minutes) fields.auto_archive_minutes = next.minutes;
  const have = (thread.post?.tag_ids ?? []).toSorted((a, b) => a - b);
  const want = next.tagIds === null ? have : next.tagIds.toSorted((a, b) => a - b);
  if (
    next.tagIds !== null &&
    (have.length !== want.length || have.some((id, i) => id !== want[i]))
  ) {
    fields.tag_ids = want;
  }
  return Object.keys(fields).length === 0 ? null : fields;
}

/** Send a `thread_delete` (moderators only); false when the socket is down. */
export function sendThreadDelete(ws: WsClient, threadId: number): boolean {
  if (!isConnected()) return false;
  ws.send({ type: "thread_delete", payload: { thread_id: threadId } });
  return true;
}

/** Send a `thread_follow`; false when the socket is down. The new state arrives as `thread_follow_update`. */
export function sendThreadFollow(ws: WsClient, threadId: number, follow: boolean): boolean {
  if (!isConnected()) return false;
  ws.send({ type: "thread_follow", payload: { thread_id: threadId, follow } });
  return true;
}
