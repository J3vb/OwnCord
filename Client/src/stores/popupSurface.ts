/**
 * The Command Deck's popup chat as a read surface: the DM it shows while it is
 * expanded, else null. A minimised or closed popup shows nothing, so it is not
 * one. The places that ask "is this the channel on screen?" (read marking,
 * unread counting, read_state, notifications, the ready and unload marks) read
 * it next to `activeChannelId`. Only the popup writes it.
 */
import { createStore } from "@lib/store";
import { registerSessionReset } from "@lib/net/sessionRegistry";

export const popupSurfaceStore = createStore<{ readonly channelId: number | null }>({
  channelId: null,
});

/** The DM the expanded popup shows, or null. */
export function popupSurfaceId(): number | null {
  return popupSurfaceStore.getState().channelId;
}

/** Whether `channelId` is the DM on screen in the expanded popup. */
export function isPopupSurface(channelId: number): boolean {
  return popupSurfaceStore.getState().channelId === channelId;
}

/** The popup expanded on `channelId`, or (null) minimised or closed. */
export function setPopupSurface(channelId: number | null): void {
  if (popupSurfaceStore.getState().channelId === channelId) return;
  popupSurfaceStore.setState(() => ({ channelId }));
}

void registerSessionReset("popup-surface", () => setPopupSurface(null)); // app-lifetime
