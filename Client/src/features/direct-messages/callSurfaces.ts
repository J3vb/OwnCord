/**
 * Which DM's incoming ring is up, and which DM's outgoing ring is going out,
 * for the surfaces that draw them without owning them (the popup chat's tab).
 * A UI mirror of the page's `RingController` and `OutgoingCall`, not server
 * state. Each field has one writer: `noteRinging`, called by the page's
 * `syncRingSurfaces`, and `noteOutgoing`, called from the outgoing call's
 * `onChange`, so neither is ahead of or behind the banner or the panel.
 */
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { createStore } from "@lib/store";
import type { OutgoingCallState } from "@lib/voice/callRing";

export const callSurfaces = createStore<{
  readonly ringingChannelId: number | null;
  /** The DM your own ring is still going out to (not one that was declined or timed out). */
  readonly callingChannelId: number | null;
}>({ ringingChannelId: null, callingChannelId: null });

/** The ring is for `channelId`'s call; null when none rings. */
export function noteRinging(channelId: number | null): void {
  if (callSurfaces.getState().ringingChannelId === channelId) return;
  callSurfaces.setState((s) => ({ ...s, ringingChannelId: channelId }));
}

/** Your outgoing ring, as the page's `OutgoingCall` has it; only the ringing phase counts. */
export function noteOutgoing(out: OutgoingCallState | null): void {
  const channelId = out?.phase === "ringing" ? out.channelId : null;
  if (callSurfaces.getState().callingChannelId === channelId) return;
  callSurfaces.setState((s) => ({ ...s, callingChannelId: channelId }));
}

void registerSessionReset("callSurfaces:ringing", () => {
  noteRinging(null);
  noteOutgoing(null);
}); // app-lifetime
