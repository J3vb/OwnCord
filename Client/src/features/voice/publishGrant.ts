// SFU publish-grant checks and the mute fallback announcement, split from
// mediaControl.ts. Both are whole synchronous helpers.
import { Track } from "livekit-client";
import type { WsClient } from "../../lib/ws";
import { setCameraDenied, setShareDenied } from "../../stores/voice.store";
import type { VoiceRoom } from "@lib/voice/voiceRoom";

/** Whether the SFU grant lets this room publish `source`; an empty source
 *  list means every source. */
export function publishAllowed(room: VoiceRoom, source: Track.Source): boolean {
  const permissions = room.localParticipant.permissions;
  return (
    permissions === undefined ||
    (permissions.canPublish &&
      (permissions.canPublishSources.length === 0 ||
        permissions.canPublishSources.includes(Track.sourceToProto(source))))
  );
}

/** Whether the grant lets this room publish a camera. */
export function cameraPublishAllowed(room: VoiceRoom): boolean {
  return publishAllowed(room, Track.Source.Camera);
}

/** Mirror the grant's screen-share and camera permissions into the store for the buttons. */
export function syncPublishGrants(room: VoiceRoom): void {
  setShareDenied(!publishAllowed(room, Track.Source.ScreenShare));
  setCameraDenied(!publishAllowed(room, Track.Source.Camera));
}

/** Tell the server (and so every peer's roster) the mute state this client now holds. */
export function announceMute(
  ws: WsClient | null,
  currentChannelId: number | null,
  muted: boolean,
): void {
  if (ws === null || ws.getState() !== "connected") return;
  if (currentChannelId === null) return;
  ws.send({ type: "voice_mute", payload: { muted } });
}

/** The unmute toggle already sent voice_mute{muted:false}; restate the
 *  fallback's mute so the server row and every peer's roster match. */
export function announceFallbackMute(ws: WsClient | null, currentChannelId: number | null): void {
  announceMute(ws, currentChannelId, true);
}
