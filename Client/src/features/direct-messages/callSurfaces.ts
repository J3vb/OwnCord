/**
 * Which DM's incoming ring is up, for the surfaces that draw it without
 * owning it (the popup chat's tab). A UI mirror of the page's `RingController`,
 * not server state: its one writer is `noteRinging`, called by the page's
 * `syncRingSurfaces`, so it is never ahead of or behind the banner.
 */
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { createStore } from "@lib/store";

export const callSurfaces = createStore<{ readonly ringingChannelId: number | null }>({
  ringingChannelId: null,
});

/** The ring is for `channelId`'s call; null when none rings. */
export function noteRinging(channelId: number | null): void {
  if (callSurfaces.getState().ringingChannelId === channelId) return;
  callSurfaces.setState(() => ({ ringingChannelId: channelId }));
}

void registerSessionReset("callSurfaces:ringing", () => noteRinging(null)); // app-lifetime
