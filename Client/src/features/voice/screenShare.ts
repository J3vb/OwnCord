/**
 * Screen share and camera track management: the public facade over the
 * camera, screen share and republish modules in this folder, plus the stream
 * getters.
 *
 * Provides stream quality presets and functions for publishing/unpublishing
 * local camera and screenshare tracks via a LiveKit Room.
 */

import { Track } from "livekit-client";
import type { ShareSenderSample, SenderStatsTrack } from "./shareSenderStats";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
export {
  CAMERA_PRESETS,
  CAMERA_PUBLISH_BITRATES,
  SCREENSHARE_AUDIO_PUBLISH,
  getCameraQuality,
  getScreenShareQuality,
  getScreenShareMode,
  isScreenShareSimulcast,
  getScreenShareFps,
  getEffectiveScreenShareFps,
  getScreenShareMaxBitrate,
  getScreenShareCaptureOptions,
  screenShareDegradation,
} from "../../lib/voice/videoPresets";
export type { StreamQuality, ScreenShareMode } from "../../lib/voice/videoPresets";

export {
  bumpGeneration,
  rollbackPendingVideo,
  unpublishManualTrack,
  inPlaceQualityChange,
  inPlaceSourceChange,
  type VideoTrackDeps,
  type CameraTrackState,
  type ScreenTrackState,
  type InPlaceSourceChange,
  type InPlaceQualityChange,
} from "./videoTrackState";
export { stopManualCameraTrack, enableCamera, disableCamera } from "./cameraTrack";
export { watchScreenEnded, stopManualScreenTracks, disableScreenshare } from "./screenTrackStop";
export { enableScreenshare } from "./screenTrackEnable";
export {
  republishVideo,
  cameraLiveCodec,
  screenLiveCodec,
  reconcileVideoFlags,
  type LiveCodec,
} from "./videoRepublish";

export function getLocalCameraStream(room: VoiceRoom | null): MediaStream | null {
  if (room === null) return null;
  const cameraPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
  if (cameraPub?.track?.mediaStreamTrack)
    return new MediaStream([cameraPub.track.mediaStreamTrack]);
  return null;
}

export function getLocalScreenshareStream(room: VoiceRoom | null): MediaStream | null {
  if (room === null) return null;
  const screenPub = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
  if (screenPub?.track?.mediaStreamTrack)
    return new MediaStream([screenPub.track.mediaStreamTrack]);
  return null;
}

async function readTrackSample(
  room: VoiceRoom | null,
  source: Track.Source.ScreenShare | Track.Source.Camera,
): Promise<ShareSenderSample | null> {
  const track = room?.localParticipant.getTrackPublication(source)?.track as
    SenderStatsTrack | undefined;
  if (track === undefined) return null;
  const report = track.sender?.getStats?.();
  const layers = report === undefined ? track.getSenderStats?.() : undefined;
  if (report === undefined && layers === undefined) return null;
  const [, { readSenderSample }] = await Promise.all([
    report ?? layers,
    import("./shareSenderStats"),
  ]);
  return readSenderSample(track, { report, layers });
}

/** What your screen share is sending and why it falls short (its own tile's
 *  readout), or null where the track has no sender stats (the Linux
 *  native track publishes in the backend) or nothing is shared. */
export function getLocalScreenshareStats(
  room: VoiceRoom | null,
): Promise<ShareSenderSample | null> {
  return readTrackSample(room, Track.Source.ScreenShare);
}

/** Sender evidence for camera encoder checks, using the same stats reader as shares. */
export function getLocalCameraStats(room: VoiceRoom | null): Promise<ShareSenderSample | null> {
  return readTrackSample(room, Track.Source.Camera);
}
