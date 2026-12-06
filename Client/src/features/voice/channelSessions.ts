// The voice channel session frames (time in channel, status line) and the
// prune that drops a channel's session once its roster is empty.
import { voiceStore } from "../../stores/voice.store";
import {
  applyVoiceChannelSession,
  pruneVoiceChannelSessions,
} from "../../stores/voiceSessions.store";
import type { Payload } from "../connection/dispatchContext";

export function handleVoiceChannelSession(payload: Payload<"voice_channel_session">): void {
  applyVoiceChannelSession(payload);
}

/** After a roster change: a channel nobody is in any more ends its session. */
export function pruneEmptyVoiceSessions(): void {
  const rosters = voiceStore.getState().voiceUsers;
  pruneVoiceChannelSessions((id) => (rosters.get(id)?.size ?? 0) > 0);
}
