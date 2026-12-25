/**
 * The Command Deck's open DM tabs: which conversations have a tab in the
 * status bar, newest first. The list is kept on this device per server, under
 * the host the other per-server prefs use (`getChannelMutesHost`), so each
 * server reopens with its own tabs.
 *
 * Picking a conversation opens its tab, and x closes it. Picking one of the
 * tabs that did not fit promotes it to the newest, so it swaps into the row. A new message in a
 * conversation without a tab brings the tab back; a conversation that leaves
 * the DM list (left here or on another device) loses it.
 */
import { createStore } from "@lib/store";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { getChannelMutesHost } from "@lib/prefs/channelMutes";
import { loadPref, savePref } from "@lib/prefs/preferences";
import { dmStore } from "@stores/dm.store";
import type { DmChannel } from "@stores/dm.store";

/** More tabs than this are dropped from the end: the oldest go first. */
export const MAX_OPEN_TABS = 20;

interface OpenTabsState {
  /** The host the ids were read for; `undefined` until the first read. */
  readonly host: string | null | undefined;
  readonly ids: readonly number[];
}

const INITIAL: OpenTabsState = { host: undefined, ids: [] };
const openTabs = createStore<OpenTabsState>(INITIAL);

function storageKey(host: string | null): string {
  return host === null ? "deckDmTabs" : `deckDmTabs:${host}`;
}

function parseIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter((v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0);
  return [...new Set(ids)].slice(0, MAX_OPEN_TABS);
}

/** The state for the current server, reading the saved list when the server changed. */
function current(): OpenTabsState {
  const host = getChannelMutesHost();
  const state = openTabs.getState();
  if (state.host === host) return state;
  const next = { host, ids: parseIds(loadPref<unknown>(storageKey(host), [])) };
  openTabs.setState(() => next);
  return next;
}

function write(ids: readonly number[]): void {
  const { host } = current();
  const next = ids.slice(0, MAX_OPEN_TABS);
  openTabs.setState(() => ({ host, ids: next }));
  savePref(storageKey(host ?? null), next);
}

/** The open tabs' channel ids, newest first. */
export function openTabIds(): readonly number[] {
  return current().ids;
}

/** Give a conversation a tab. A tab already open keeps its place. */
export function openTab(channelId: number): void {
  const { ids } = current();
  if (ids.includes(channelId)) return;
  write([channelId, ...ids]);
}

/** Make a conversation's tab the newest, opening it when it has none. */
export function promoteTab(channelId: number): void {
  const { ids } = current();
  if (ids[0] === channelId) return;
  write([channelId, ...ids.filter((id) => id !== channelId)]);
}

/** Close several tabs in one change; ids without a tab are ignored. */
export function closeTabs(channelIds: readonly number[]): void {
  const { ids } = current();
  const next = ids.filter((id) => !channelIds.includes(id));
  if (next.length !== ids.length) write(next);
}

/** Close a conversation's tab; the conversation itself stays in the Direct panel. */
export function closeTab(channelId: number): void {
  const { ids } = current();
  if (!ids.includes(channelId)) return;
  write(ids.filter((id) => id !== channelId));
}

/** Calls `onChange` after the open tabs change. Returns the unsubscribe. */
export function subscribeOpenTabs(onChange: () => void): () => void {
  return openTabs.subscribeSelector((s) => s.ids, onChange);
}

/** Bumped by the session reset, so every watch takes the next list as a fresh baseline. */
let resetGeneration = 0;

function unreadOf(channels: readonly DmChannel[]): Map<number, number> {
  return new Map(channels.map((dm) => [dm.channelId, dm.unreadCount + dm.mentionCount]));
}

/**
 * One watch of the DM list, with its own baseline: a conversation whose unread
 * count rose gets its tab back, and an open tab whose conversation left the list
 * closes. The first list after a session reset only sets the baseline, so the
 * unread a server reports at connect opens nothing. An empty baseline (the list
 * a reset leaves before the server's arrives) is one too: a first DM that comes
 * with unread then waits for its next message to get a tab.
 */
export function createDmListWatch(
  initial: readonly DmChannel[] = [],
): (channels: readonly DmChannel[]) => void {
  let previous = unreadOf(initial);
  let generation = resetGeneration;
  return (channels) => {
    const next = unreadOf(channels);
    const before = previous;
    const fresh = generation !== resetGeneration;
    previous = next;
    generation = resetGeneration;
    if (fresh || before.size === 0) return;
    const { ids } = current();
    const gone = ids.filter((id) => before.has(id) && !next.has(id));
    const risen = channels
      .filter((dm) => !ids.includes(dm.channelId))
      .filter((dm) => (next.get(dm.channelId) ?? 0) > (before.get(dm.channelId) ?? 0))
      .map((dm) => dm.channelId);
    if (gone.length === 0 && risen.length === 0) return;
    write([...risen, ...ids.filter((id) => !gone.includes(id))]);
  };
}

/** Follows the DM list until `signal` ends; the tab row runs it while it is on screen. */
export function watchDmList(signal: AbortSignal): void {
  if (signal.aborted) return;
  const apply = createDmListWatch(dmStore.getState().channels);
  const unsub = dmStore.subscribeSelector((s) => s.channels, apply);
  signal.addEventListener("abort", unsub, { once: true });
}

/** A signed-out or switched session forgets the held list; the next read loads the new server's. */
export function resetOpenTabs(): void {
  openTabs.setState(() => INITIAL);
  resetGeneration += 1;
}
void registerSessionReset("dm-tabs:open", resetOpenTabs); // app-lifetime
