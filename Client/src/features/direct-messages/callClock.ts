/**
 * When the call you are in began: the moment someone else was first in your
 * room, so every surface (the DM call panel, the popup's strip, a chat tab)
 * times the same call and not its own time since it mounted.
 *
 * `syncCallsWithVoice` reads it on every voice change, so the stamp is taken
 * when the room fills even while no surface is mounted. A read is idempotent
 * for one voice state: any number of readers get the same answer.
 *
 * shortcut: a later joiner of a group call still counts from their own join;
 * matching them needs per-member join times from the server.
 */
import { registerSessionReset } from "@lib/net/sessionRegistry";
import type { VoiceState } from "@stores/voice.store";

/** The call room someone else has been in since you joined, to tell "bob
 *  left" from "nobody has come yet". */
let peerRoom: number | null = null;
let answeredAt: number | null = null;

/** Forget the call, for the next one (a session reset, or a test). */
export function resetCallClock(): void {
  peerRoom = null;
  answeredAt = null;
}

/** When someone else was first in the room you are in (the call's start), or
 *  null while nobody has come, and once you have left the room. */
export function readCallClock(voice: VoiceState, selfId: number): number | null {
  const room = voice.currentChannelId;
  if (room !== peerRoom) resetCallClock();
  const roster = room === null ? undefined : voice.voiceUsers.get(room);
  if (room !== null && roster !== undefined && [...roster.keys()].some((id) => id !== selfId)) {
    if (peerRoom === null) answeredAt = Date.now();
    peerRoom = room;
  }
  return answeredAt;
}

void registerSessionReset("callClock:stamp", resetCallClock); // app-lifetime
