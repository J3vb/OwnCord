// Counts what this client plays against what it receives, for the diagnostic
// event log. How to read the counts for a voice heard twice:
// docs/architecture/client-diagnostics.md, "Who emits what".

import type { VoiceRoom } from "@lib/voice/voiceRoom";

export interface PlaybackCount {
  /** Remote participants whose voice is received. */
  voices: number;
  /** Their microphone tracks; more than `voices` means one is sent twice. */
  voice_tracks: number;
  /** Stream sound and music tracks received. */
  other_tracks: number;
  /** Players on the page whose element is not silenced. */
  players_audible: number;
  /** Players on the page kept silent: a boosted voice (its gain node plays
   *  it), a muted user or a muted stream. */
  players_silent: number;
  /** Voices above 100% volume, played by a gain node beside their player. */
  boosted: number;
}

function isLivePlayer(el: HTMLAudioElement): boolean {
  // Read from the page, not the app's own bookkeeping, so a player it lost
  // track of still counts while it is in the document.
  const stream = el.srcObject as MediaStream | null;
  return !el.paused && (stream?.getAudioTracks().some((t) => t.readyState === "live") ?? false);
}

export function countPlayback(room: VoiceRoom, boosted: number): PlaybackCount {
  const count: PlaybackCount = {
    voices: 0,
    voice_tracks: 0,
    other_tracks: 0,
    players_audible: 0,
    players_silent: 0,
    boosted,
  };
  for (const participant of room.remoteParticipants.values()) {
    let mics = 0;
    for (const pub of participant.audioTrackPublications.values()) {
      if (pub.track === undefined) continue;
      if (pub.source === "microphone") mics++;
      else count.other_tracks++;
    }
    if (mics > 0) count.voices++;
    count.voice_tracks += mics;
  }
  for (const el of document.querySelectorAll("audio")) {
    if (!isLivePlayer(el)) continue;
    if (el.muted || el.volume === 0) count.players_silent++;
    else count.players_audible++;
  }
  return count;
}
