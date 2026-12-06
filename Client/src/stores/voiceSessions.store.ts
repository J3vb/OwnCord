/**
 * Each occupied server voice channel's running session: since when someone has
 * been in it (server clock) and the status line people in it set.
 *
 * Written only from the voice wsRoutes (features/voice/channelSessions.ts):
 * `ready` replaces the map, a `voice_channel_session` frame replaces one entry
 * when its `rev` is newer, and a channel whose last participant left loses its
 * entry in the same dispatch as that leave, so a later join never shows the
 * old timer or status before the new session's frame lands.
 */

import { createStore } from "@lib/store";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import type { VoiceChannelSessionPayload } from "@lib/types";

export interface VoiceChannelSession {
  /** Server-clock unix ms; 0 when the server sent none. */
  readonly startedAtMs: number;
  /** "" for none. */
  readonly status: string;
  /** Who set the status; 0 with none. */
  readonly statusBy: number;
  readonly rev: number;
}

export type VoiceSessionsState = ReadonlyMap<number, VoiceChannelSession>;

export const voiceSessionsStore = createStore<VoiceSessionsState>(new Map());

/** The last rev of each pruned channel: a frame from that ended session that
 *  lands after the prune (a status set racing the last leave) stays out. */
const prunedRevs = new Map<number, number>();

function fromPayload(p: VoiceChannelSessionPayload): VoiceChannelSession {
  return {
    startedAtMs: p.started_at_ms,
    status: p.status,
    statusBy: p.status === "" ? 0 : p.status_by,
    rev: p.rev,
  };
}

/** Keep `p` unless the store already has the same or a newer rev for its channel. */
export function applyVoiceChannelSession(p: VoiceChannelSessionPayload): void {
  const held = voiceSessionsStore.getState().get(p.channel_id)?.rev ?? prunedRevs.get(p.channel_id);
  if (held !== undefined && held >= p.rev) return;
  prunedRevs.delete(p.channel_id);
  voiceSessionsStore.setState((prev) => new Map(prev).set(p.channel_id, fromPayload(p)));
}

/** A full `ready`: its list is the whole truth (absent from an older server). */
export function replaceVoiceChannelSessions(list: readonly VoiceChannelSessionPayload[]): void {
  prunedRevs.clear();
  const next = new Map<number, VoiceChannelSession>();
  for (const p of list) next.set(p.channel_id, fromPayload(p));
  voiceSessionsStore.setState(() => next);
}

/** Drop the sessions of channels `occupied` says are empty now. */
export function pruneVoiceChannelSessions(occupied: (channelId: number) => boolean): void {
  const prev = voiceSessionsStore.getState();
  const gone = Array.from(prev.keys()).filter((id) => !occupied(id));
  if (gone.length === 0) return;
  for (const id of gone) prunedRevs.set(id, prev.get(id)?.rev ?? 0);
  voiceSessionsStore.setState((cur) => {
    const next = new Map(cur);
    for (const id of gone) next.delete(id);
    return next;
  });
}

function resetVoiceSessions(): void {
  prunedRevs.clear();
  voiceSessionsStore.setState(() => new Map());
}

void registerSessionReset("voiceSessions:store", resetVoiceSessions); // app-lifetime
