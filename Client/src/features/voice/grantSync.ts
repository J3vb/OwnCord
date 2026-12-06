// Reactions to the SFU's publish grant changing mid-call, split from mediaControl.ts: the mic
// follows a Speak grant lost and regained, and media the grant no longer carries is dropped.
import { Track } from "livekit-client";
import { setGrantMuted, setLocalMuted, voiceStore } from "../../stores/voice.store";
import { voiceText } from "../../i18n/voice";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
import { isMicPolicyGated } from "./deviceManager";
import { announceMute, publishAllowed } from "./publishGrant";
import type { WsClient } from "../../lib/ws";

/** What the mic follow-up needs from the session. */
export interface SpeakGrantHost {
  getWs(): WsClient | null;
  getCurrentChannelId(): number | null;
  getPendingMicrophoneRoom(): VoiceRoom | null;
  setPendingMicrophoneRoom(room: VoiceRoom | null): void;
  getOnError(): ((message: string) => void) | null;
}

/** An unmute while the grant leaves out the microphone is refused with the reason, rather than
 *  showing an open mic that carries nothing. True when refused. */
export function refuseUnmute(room: VoiceRoom | null, host: SpeakGrantHost): boolean {
  if (room === null || publishAllowed(room, Track.Source.Microphone)) return false;
  host.getOnError()?.(voiceText("widget.control.speakDenied"));
  return true;
}

/** A moderator's release reaches us over OwnCord's socket, LiveKit's updated grant over its own,
 *  so the grant may still deny the mic. Only a member's own unmute is refused for that; here the
 *  mute stays and the room is remembered, and the grant's arrival (syncSpeak) opens the mic.
 *  True when waiting. */
export function holdForGrant(room: VoiceRoom | null, host: SpeakGrantHost): boolean {
  if (room === null || publishAllowed(room, Track.Source.Microphone)) return false;
  if (voiceStore.getState().localDeafened) return false;
  host.setPendingMicrophoneRoom(room);
  return true;
}

/** The SFU's microphone grant changed mid-call. A grant lost while the mic was open mutes the
 *  user locally (not announced, since a server mute or deafen drops the grant too) and remembers that the mic should reopen; a grant
 *  returning for that room unmutes again, unless a moderator's mute or a deafen arrived
 *  meanwhile. The caller has checked `room` is the session's own. A reconnect while Speak is
 *  denied clears the waiting room, so a later re-grant leaves the mic muted (it fails safe). */
export function syncSpeak(room: VoiceRoom, host: SpeakGrantHost): void {
  const voice = voiceStore.getState();
  if (!publishAllowed(room, Track.Source.Microphone)) {
    if (isMicPolicyGated() || voice.listenOnly) return;
    host.setPendingMicrophoneRoom(room);
    // The grant drops the mic for a server mute or deafen as well, and this socket may hear
    // of that first: the mute is held locally and not announced, so a moderator's mute that
    // follows is still recorded as the moderator's and its release can reopen the mic.
    setLocalMuted(true);
    setGrantMuted(true);
    return;
  }
  if (host.getPendingMicrophoneRoom() !== room || !voice.localMuted) return;
  if (voice.localServerMuted === true || voice.localDeafened || voice.inAfkChannel === true) {
    host.setPendingMicrophoneRoom(null);
    return;
  }
  setLocalMuted(false);
  announceMute(host.getWs(), host.getCurrentChannelId(), false);
}

/** Stop the camera, share or music the grant no longer allows. */
export function dropDenied(
  room: VoiceRoom,
  media: { disableCamera(): Promise<void>; disableScreenshare(): Promise<void> },
  stopMusic: () => void,
): void {
  const { localCamera, localScreenshare, localMusic } = voiceStore.getState();
  if (localCamera && !publishAllowed(room, Track.Source.Camera)) void media.disableCamera();
  if (localScreenshare && !publishAllowed(room, Track.Source.ScreenShare))
    void media.disableScreenshare();
  if (localMusic === true && !publishAllowed(room, Track.Source.ScreenShareAudio)) stopMusic();
}
