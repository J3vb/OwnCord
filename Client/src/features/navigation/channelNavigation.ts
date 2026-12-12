/**
 * Single entry point for "open this channel", so every affordance that can
 * navigate (sidebar item, quick switcher, #channel link in a message) clears
 * the same badges and leaves the app in the same state.
 */

import {
  setActiveChannel,
  clearUnread,
  channelsStore,
  categoryGroups,
  isTextChatOpen,
} from "@stores/channels.store";
import { withPinnedGroup } from "@stores/channelGroups";
import { pinnedIds } from "@stores/sidebarPins.store";
import { pinnedFirst } from "../direct-messages/pinnedFirst";
import { addDmToChannelsStore, clearDmUnread, dmStore, dmDisplayName } from "@stores/dm.store";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { isCategoryCollapsed, setActiveDmUser, uiStore } from "@stores/ui.store";
import { isChannelMuted } from "@lib/prefs/channelMutes";
import { visibleCategories } from "@stores/permissions";
import { hiddenByMute } from "@lib/prefs/hideMutedChannels";
import { hasUnread } from "@stores/readState";
import { loadedThreadsStore, withThreadsStore } from "@stores/threadsLoader";
import { ApiClientError, type ApiClient } from "@lib/api";
import type { ThreadInfo } from "@lib/types";

const reselectListeners = new Set<(channelId: number) => void>();

/**
 * Run `cb` when navigation lands on the channel already open, which changes
 * no store (so no subscriber sees it): the user asked to see that channel, so
 * whatever covers it (the stream view) gets out of the way. Returns the
 * unsubscribe.
 */
export function onChannelReselect(cb: (channelId: number) => void): () => void {
  reselectListeners.add(cb);
  return () => reselectListeners.delete(cb);
}

export interface ChannelWarmHandler {
  warm(channelId: number): void;
  cancel(channelId: number): void;
}

let warmHandler: ChannelWarmHandler | null = null;

/**
 * Register what a press on a channel row starts and what a drag or leave
 * cancels. One owner at a time (the message controller); returns the unregister.
 */
export function setChannelWarmHandler(handler: ChannelWarmHandler): () => void {
  warmHandler = handler;
  return () => {
    if (warmHandler === handler) warmHandler = null;
  };
}

/** The mouse button went down on a row for `channelId`: it may be about to open. */
export function warmChannel(channelId: number): void {
  warmHandler?.warm(channelId);
}

/** The press on `channelId`'s row will not become a click. */
export function cancelChannelWarm(channelId: number): void {
  warmHandler?.cancel(channelId);
}

/**
 * Activate `channelId`, clearing its unread and mention badges.
 *
 * A channel absent from channelsStore is not necessarily invisible to the
 * user: a DM's row there is only synthesized on open (addDmToChannelsStore),
 * while dmStore carries every DM the user is a member of from the moment
 * `ready` lands. Fall back to dmStore and synthesize the mirror row so a
 * jump (permalink, search hit, pinned, reply) into a DM the user has not
 * clicked yet this session still lands, instead of degrading as if the
 * channel did not exist. True no-op only when neither store has it: the
 * caller resolved an id that no longer exists, and blanking the active
 * channel would be worse than staying put.
 */
export function navigateToChannel(channelId: number): void {
  // A voice channel whose text chat is off has no chat to open.
  if (!isTextChatOpen(channelId)) return;
  const reselect = channelsStore.getState().activeChannelId === channelId;
  if (!channelsStore.getState().channels.has(channelId)) {
    const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
    if (dm === undefined) return;
    addDmToChannelsStore(dm);
  }
  setActiveChannel(channelId);
  clearUnread(channelId);
  // findChannelById does not filter out DM mirrors, so a jump (permalink,
  // search, pinned, reply) can land on a `type: "dm"` channel. Its unread
  // badge lives in dmStore, not channelsStore — clearUnread alone leaves the
  // DM sidebar row lit while the user is reading it. No-op for a non-DM id
  // (dmStore has no matching channel), mirroring markChannelRead's dual
  // clear (readState.ts).
  clearDmUnread(channelId);
  if (reselect) for (const cb of reselectListeners) cb(channelId);
}

/**
 * Resolve a visible channel by id, for affordances that carry an id rather
 * than a name (message permalinks). Returns null when the channel is not in
 * this user's channel list — a permalink to somewhere they cannot see must
 * degrade quietly, not render a chip that goes nowhere.
 *
 * Falls back to dmStore when channelsStore has no row: a DM's channelsStore
 * mirror is synthesized only on open (addDmToChannelsStore), but dmStore
 * already knows every DM the user belongs to from `ready`. Without this, a
 * jump into a DM never opened this session reads as "not visible" even
 * though the user is a member and the server will happily serve its
 * messages.
 */
export function findChannelById(
  channelId: number,
): { id: number; name: string; isDm: boolean } | null {
  const ch = channelsStore.getState().channels.get(channelId);
  if (ch !== undefined) return { id: ch.id, name: ch.name, isDm: ch.type === "dm" };
  // A thread or forum post is no channel of the sidebar, yet its messages carry its id.
  const thread = loadedThreadsStore()?.getThread(channelId);
  if (thread !== undefined) return { id: thread.id, name: thread.name, isDm: false };
  const dm = dmStore.getState().channels.find((c) => c.channelId === channelId);
  return dm === undefined ? null : { id: dm.channelId, name: dmDisplayName(dm), isDm: true };
}

/**
 * What a link's thread id turned out to be: the thread, not there for this reader (missing, deleted
 * or hidden: the server answers alike), not known for lack of an answer, or overtaken by a session
 * change while the lookup ran.
 */
export type ThreadLookup =
  | { readonly kind: "found"; readonly thread: ThreadInfo }
  | { readonly kind: "missing" }
  | { readonly kind: "unknown" }
  | { readonly kind: "stale" };

/** How long a lookup waits for the threads store to take the thread before giving up. */
const STORE_WRITE_WAIT_MS = 3000;

/** Counts session ends, so a lookup begun for one server never writes into the next one's store. */
let sessionEpoch = 0;
void registerSessionReset(
  "navigation:threadLookup",
  () => {
    sessionEpoch++;
  },
  { phase: "session" },
); // app-lifetime

/**
 * Hand a fetched thread to the threads store, which may still be loading. Settles false when the
 * session ended meanwhile (nothing is written), or when the store never took it (a reset cleared
 * its queue, or its chunk failed to load) within STORE_WRITE_WAIT_MS.
 */
function recordThread(thread: ThreadInfo, epoch: number): Promise<boolean> {
  return new Promise<boolean>((settle) => {
    const timer = setTimeout(() => settle(false), STORE_WRITE_WAIT_MS);
    withThreadsStore((m) => {
      clearTimeout(timer);
      if (epoch !== sessionEpoch) {
        settle(false);
        return;
      }
      m.adoptThreadSnapshots([thread]);
      settle(true);
    });
  });
}

/**
 * Ask the server for a thread a link names when no store knows it (a cold start, or a thread
 * made since the lists loaded). A found thread is recorded as a snapshot in the threads store
 * before this resolves, so the panel that opens for it can read it. The server answers 404 for
 * a missing thread and one this reader may not see alike; any other failure is "unknown".
 */
export async function lookupThreadById(
  api: Pick<ApiClient, "getThread">,
  threadId: number,
): Promise<ThreadLookup> {
  const epoch = sessionEpoch;
  let thread: ThreadInfo;
  try {
    thread = await api.getThread(threadId);
  } catch (err) {
    if (epoch !== sessionEpoch) return { kind: "stale" };
    return err instanceof ApiClientError && err.status === 404
      ? { kind: "missing" }
      : { kind: "unknown" };
  }
  if (epoch !== sessionEpoch) return { kind: "stale" };
  return (await recordThread(thread, epoch))
    ? { kind: "found", thread }
    : { kind: epoch === sessionEpoch ? "unknown" : "stale" };
}

/**
 * Resolve a channel by name (case-insensitive), as written in a `#name` token.
 * DM channels are excluded — they are addressed through the DM sidebar and
 * have no user-visible `#name`.
 */
export function findChannelByName(name: string): { id: number; name: string } | null {
  const wanted = name.toLowerCase();
  for (const ch of channelsStore.getState().channels.values()) {
    if (ch.type === "dm") continue;
    if (ch.name.toLowerCase() === wanted) return { id: ch.id, name: ch.name };
  }
  return null;
}

/**
 * The channels Alt+↑/↓ steps through, in the order they appear on screen.
 * While the DM view is open that is the DM list, in its recency order, so a
 * step never leaves the DMs for a server channel. Otherwise it is
 * the grouped channel list (categories as headers, rows by position), with
 * collapsed categories' hidden rows skipped. Voice channels are skipped too:
 * a pick on a voice row joins the call, which a keyboard step must never do.
 * (The call view reaches a voice channel's chat through navigateToChannel,
 * which has no such guard.) Muted
 * channels the sidebar hides (Hide Muted Channels) are skipped as well; the
 * Quick Switcher still lists them.
 *
 * The unread step (`unreadOnly`) looks inside collapsed categories, since an
 * unread channel there is exactly what it is for, and passes over a muted
 * channel that has no mention (its row looks read); a muted channel with a
 * mention still counts.
 */
function navigableChannelIds(unreadOnly: boolean): number[] {
  if (uiStore.getState().sidebarMode === "dms") {
    return pinnedFirst(dmStore.getState().channels, (c) => c.channelId, pinnedIds()).map(
      (c) => c.channelId,
    );
  }
  const ids: number[] = [];
  // The active channel always stays in, so a step starts from where you are.
  const active = channelsStore.getState().activeChannelId;
  // The Pinned group leads, exactly as the sidebar draws it.
  const groups = withPinnedGroup(
    categoryGroups(channelsStore.getState().channels, visibleCategories()),
    pinnedIds(),
  );
  for (const { key: category, channels } of groups) {
    if (!unreadOnly && category !== null && isCategoryCollapsed(category)) continue;
    for (const ch of channels) {
      if (ch.type === "voice" || hiddenByMute(ch, active)) continue;
      const quiet = isChannelMuted(ch.id) && ch.mentionCount === 0;
      if (unreadOnly && quiet && ch.id !== active) continue;
      ids.push(ch.id);
    }
  }
  return ids;
}

/**
 * Alt+↑/↓ moves to the previous or next channel, Alt+Shift+↑/↓ to the
 * previous or next unread channel. `direction` is 1 (down/next) or -1
 * (up/previous); the steps wrap at the ends, matching Discord.
 *
 * Unread is what a badge counts (`hasUnread`): an unread or mention count in
 * either store, except that the unread step also reaches into collapsed
 * categories and skips muted channels without a mention. No-op when nothing matches — an up step with the active
 * channel already at the top, or an unread step when nothing is unread.
 */
export function stepChannel(direction: 1 | -1, unreadOnly = false): void {
  const ids = navigableChannelIds(unreadOnly);
  if (ids.length === 0) return;
  const current = channelsStore.getState().activeChannelId;
  const from = current === null ? (direction === 1 ? -1 : 0) : ids.indexOf(current);
  // An active channel that is not in the list (a DM in channels mode, or a
  // channel filtered out) steps from the edge rather than bailing: Alt+↓ lands
  // on the first entry, Alt+↑ on the last.
  const start = from === -1 ? (direction === 1 ? -1 : ids.length) : from;
  for (let step = 1; step <= ids.length; step++) {
    const idx = (((start + direction * step) % ids.length) + ids.length) % ids.length;
    const id = ids[idx]!;
    if (!unreadOnly || (hasUnread(id) && id !== current)) {
      navigateToChannel(id);
      const dm = dmStore.getState().channels.find((c) => c.channelId === id);
      if (dm !== undefined) setActiveDmUser(dm.isGroup ? null : dm.recipient.id);
      return;
    }
  }
}
