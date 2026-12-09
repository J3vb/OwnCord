/**
 * Sidebar pins — the channels and DMs the signed-in user pinned to the top of
 * their own sidebar. The server keeps the list (so it follows the user across
 * devices) and sends the whole of it after every change, oldest pin first.
 *
 * `rev` is the server's revision of that list. An update older than the one
 * held is dropped, so two devices changing pins at once, or frames arriving
 * out of order, can never bring back an older list. `ready` is a new
 * connection and always replaces, whatever the revision.
 *
 * The dispatcher is the only writer. The sender is bound once per session by
 * `pages/main-page/sessionHooks.ts`, like `readState`'s.
 */

import { createStore } from "@lib/store";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { showToast } from "@lib/ui/toast";
import { connectText } from "../i18n/connect";
import type { ClientMessage } from "@lib/types";
import { uiStore } from "./ui.store";

export interface SidebarPinsState {
  /** Pinned channel and DM ids, oldest pin first. */
  readonly ids: readonly number[];
  /** The server's revision of `ids`. */
  readonly rev: number;
  /** The server understands pins: false hides every Pin entry. */
  readonly supported: boolean;
}

const INITIAL: SidebarPinsState = { ids: [], rev: 0, supported: false };

export const sidebarPinsStore = createStore<SidebarPinsState>(INITIAL);

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, i) => b[i] === id);
}

/**
 * Apply `sidebar_pins_update`. A list older than the one held is ignored; an
 * equal revision replaces (it is the same list again, or a retry).
 */
export function applySidebarPins(ids: readonly number[], rev: number): void {
  sidebarPinsStore.setState((prev) => {
    if (rev < prev.rev) return prev;
    if (rev === prev.rev && sameIds(prev.ids, ids)) return prev;
    return { ...prev, ids: [...ids], rev };
  });
}

/**
 * Apply the pins slice of `ready`: a new connection, so it replaces whatever is
 * held and restarts the revision. A server without the capability leaves the
 * feature off and the list empty. A server with it that leaves the slice out
 * could not read the pins this time, so the list already held stays.
 */
export function applyReadySidebarPins(
  pins: { readonly channel_ids: readonly number[]; readonly rev: number } | undefined,
  supported: boolean,
): void {
  sidebarPinsStore.setState((prev) => {
    if (!supported) return { ids: [], rev: 0, supported };
    if (pins === undefined) return { ...prev, supported };
    return { ids: [...pins.channel_ids], rev: pins.rev, supported };
  });
}

/** Forget the previous server's pins and capability. */
export function resetSidebarPins(): void {
  sidebarPinsStore.setState(() => INITIAL);
}
void registerSessionReset("sidebar-pins:store", resetSidebarPins); // app-lifetime

/** Whether this channel or DM is pinned. */
export function isPinned(channelId: number): boolean {
  return sidebarPinsStore.getState().ids.includes(channelId);
}

/** The pinned ids, oldest pin first. */
export function pinnedIds(): readonly number[] {
  return sidebarPinsStore.getState().ids;
}

/** Whether the server supports pins (the menus show their Pin entry only then). */
export function sidebarPinsSupported(): boolean {
  return sidebarPinsStore.getState().supported;
}

/** Sends one `sidebar_pin` over the socket. */
export type SidebarPinSender = (channelId: number, pinned: boolean) => void;

let sender: SidebarPinSender | null = null;

/** Bind the live socket's sender; null when the page is torn down. */
export function setSidebarPinSender(next: SidebarPinSender | null): void {
  sender = next;
}

/** Bind the sender to a live socket; the answer is the pins update. */
export function bindSidebarPinSocket(ws: { send(message: ClientMessage): unknown }): void {
  setSidebarPinSender((channelId, pinned) =>
    ws.send({ type: "sidebar_pin", payload: { channel_id: channelId, pinned } }),
  );
}

/**
 * Pin or unpin a channel or DM. Not optimistic: the server's
 * `sidebar_pins_update` follows at once and is what changes the list. With no
 * socket the user is told, since the frame would be lost.
 */
export function setSidebarPin(channelId: number, pinned: boolean): void {
  if (sender === null || uiStore.getState().connectionStatus !== "connected") {
    showToast(connectText("channel.pinNotConnected"), "error");
    return;
  }
  sender(channelId, pinned);
}
