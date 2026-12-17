/**
 * Live quality and stream-mode changes for an active screen share
 * (`setScreenshareQuality`, `setScreenshareMode`), extracted from
 * `screenshareChange.ts`.
 *
 * Updates track `contentHint`, `RTCRtpSender` `degradationPreference`, bitrate/FPS
 * caps, and constraints dynamically without restarting capture on Web / Windows.
 */

import { Track, type LocalTrack, type LocalVideoTrack } from "livekit-client";
import type { WsClient } from "../../lib/ws";
import { createLogger } from "../../lib/logger";
import {
  applyScreenShareContentHint,
  budgetedRate,
  getEffectiveScreenShareFps,
  getScreenShareCaptureOptions,
  getScreenShareFps,
  getScreenShareMaxBitrate,
  getScreenShareMode,
  getScreenShareQuality,
  screenShareDegradation,
  SCREENSHARE_PRESETS,
} from "../../lib/voice/videoPresets";
import { getShareMotionPolicy, shareMotionArm } from "../../lib/voice/shareFlags";
import { gpuH264SizeCap } from "../../lib/voice/h264Profile";
import { recordSenderLayers, setSenderTop } from "../../lib/voice/senderLayers";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
import { bumpLocalShareRev } from "../../stores/voice.store";
import { voiceText } from "../../i18n/voice";
import { channelPeerDecode } from "./peerDecode";
import { h264GpuPublish, resolveCodecChoice, type CodecChoice } from "./videoCodec";
import { liveVideoBudget } from "./videoBudgetNow";
import {
  disableScreenshare,
  inPlaceQualityChange,
  republishVideo,
  type InPlaceQualityChange,
  type ScreenShareMode,
  type ScreenTrackState,
  type StreamQuality,
  type VideoTrackDeps,
} from "./screenShare";

const log = createLogger("screenShare");

export interface LiveShare {
  readonly room: VoiceRoom;
  readonly ws: WsClient;
  readonly video: LocalVideoTrack;
  readonly tracks: LocalTrack[];
  readonly quality: StreamQuality;
  readonly fps: number;
  readonly mode: ScreenShareMode;
  readonly generation: number;
}

/** The published share, or null while it is starting, stopping or already
 *  changing (one change at a time). */
export function liveShare(state: ScreenTrackState, deps: VideoTrackDeps): LiveShare | null {
  const room = deps.getRoom();
  const ws = deps.getWs();
  const video = state.manualScreenTracks.find((t) => t.kind === Track.Kind.Video);
  if (room === null || ws === null || video === undefined) return null;
  if (state.quality === undefined || state.changing === true) return null;
  return {
    room,
    ws,
    video: video as LocalVideoTrack,
    tracks: state.manualScreenTracks,
    quality: state.quality,
    fps: state.fps ?? getScreenShareFps(),
    mode: state.mode ?? getScreenShareMode(),
    generation: state.generation ?? 0,
  };
}

/** A stop, a reconnect or a new session took the share while a change waited. */
export function superseded(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
): boolean {
  return (
    (state.generation ?? 0) !== live.generation ||
    state.manualScreenTracks !== live.tracks ||
    deps.getRoom() !== live.room ||
    deps.getWs() !== live.ws
  );
}

/** A quality change the host could not complete, by its `stage`
 *  (`ScreenQualityError`): "publish" means the share's video is gone. */
function isPublishFailure(err: unknown): boolean {
  return err instanceof Error && (err as { stage?: unknown }).stage === "publish";
}

async function applyFallbackDegradation(
  video: LocalVideoTrack,
  preference: RTCDegradationPreference,
): Promise<void> {
  if (video.sender !== undefined) return;
  const trackWithSetter = video as Partial<{
    setDegradationPreference(pref: RTCDegradationPreference): Promise<void>;
  }>;
  if (typeof trackWithSetter.setDegradationPreference === "function") {
    await trackWithSetter.setDegradationPreference(preference).catch((err: unknown) => {
      log.debug("setDegradationPreference on track failed (non-fatal)", err);
    });
  }
}

function inPlaceStale(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  generation: number,
  tracks: LocalTrack[],
  room: VoiceRoom,
  ws: WsClient,
): boolean {
  return (
    (state.generation ?? 0) !== generation ||
    state.manualScreenTracks !== tracks ||
    deps.getRoom() !== room ||
    deps.getWs() !== ws
  );
}

function unchangedInPlace(
  state: ScreenTrackState,
  share: InPlaceQualityChange,
  quality: StreamQuality,
  targetMode: ScreenShareMode,
  fps: number,
): boolean {
  return (
    state.quality === quality &&
    (state.mode ?? targetMode) === targetMode &&
    (state.fps ?? share.fps) === fps
  );
}

async function applyInPlaceQuality(
  state: ScreenTrackState,
  share: InPlaceQualityChange,
  quality: StreamQuality,
  fps: number,
  targetMode: ScreenShareMode,
  explicitMode: boolean,
): Promise<void> {
  const codec = state.published ?? "vp8";
  await (explicitMode
    ? share.setQuality(quality, fps, codec, targetMode)
    : share.setQuality(quality, fps, codec));
}

/** Auto's codec for the share's new mode, or null when it can't be read.
 *  Runs while the change still holds `state.changing`, so no other change can
 *  start (or pick a codec for another mode) until the republish below takes over. */
async function codecForMode(
  video: MediaStreamTrack,
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode,
): Promise<CodecChoice | null> {
  try {
    return await resolveCodecChoice(
      video,
      getEffectiveScreenShareFps(quality, fps),
      getScreenShareMaxBitrate(quality, fps, mode),
      () => channelPeerDecode(),
      { kind: "screen", mode },
    );
  } catch (err) {
    log.debug("Codec choice for the new stream mode unavailable", err);
    return null;
  }
}

/** Pick the new mode's codec and record it as preferred, or null when a stop
 *  or another session took the share meanwhile. */
async function adoptModeCodec(
  state: ScreenTrackState,
  video: MediaStreamTrack,
  quality: StreamQuality,
  fps: number,
  mode: ScreenShareMode,
  stale: () => boolean,
): Promise<CodecChoice | null> {
  const choice = await codecForMode(video, quality, fps, mode);
  if (choice === null || stale()) return null;
  state.preferred = choice.preferred;
  return choice;
}

/** Republish for the new mode's codec. Call it in the same tick the change
 *  releases `state.changing`: `republishVideo` takes the flag again before its
 *  first await, so nothing can start in between. */
async function republishForMode(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  choice: CodecChoice | null,
): Promise<void> {
  if (choice === null || choice.codec === state.published) return;
  await republishVideo("screen", state, deps, choice.codec);
}

async function failInPlaceQuality(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  generation: number,
  tracks: LocalTrack[],
  room: VoiceRoom,
  ws: WsClient,
  err: unknown,
): Promise<void> {
  if (inPlaceStale(state, deps, generation, tracks, room, ws)) return;
  log.error("Failed to change screenshare quality", err);
  if (isPublishFailure(err)) await disableScreenshare(state, deps);
  deps.onError(voiceText("share.qualityFailed"));
}

async function qualityInPlace(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  share: InPlaceQualityChange,
  quality: StreamQuality,
  nextMode?: ScreenShareMode,
  nextFps?: number,
): Promise<void> {
  const room = deps.getRoom();
  const ws = deps.getWs();
  if (state.changing === true || room === null || ws === null || state.quality === undefined) {
    return;
  }
  const targetMode = nextMode ?? state.mode ?? getScreenShareMode();
  const fps = nextFps ?? state.fps ?? share.fps;
  if (unchangedInPlace(state, share, quality, targetMode, fps)) return;
  const generation = state.generation ?? 0;
  const tracks = state.manualScreenTracks;
  const video = tracks.find((t) => t.kind === Track.Kind.Video);
  let choice: CodecChoice | null = null;
  state.changing = true;
  try {
    await applyInPlaceQuality(state, share, quality, fps, targetMode, nextMode !== undefined);
    if (inPlaceStale(state, deps, generation, tracks, room, ws)) return;
    state.quality = quality;
    state.fps = fps;
    state.mode = targetMode;
    bumpLocalShareRev();
    log.info("Screenshare quality changed", { quality, fps, inPlace: true });
    if (nextMode !== undefined && video !== undefined) {
      choice = await adoptModeCodec(state, video.mediaStreamTrack, quality, fps, targetMode, () =>
        inPlaceStale(state, deps, generation, tracks, room, ws),
      );
    }
  } catch (err) {
    await failInPlaceQuality(state, deps, generation, tracks, room, ws, err);
  } finally {
    state.changing = false;
  }
  await republishForMode(state, deps, choice);
}

async function applyLiveShareQuality(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  quality: StreamQuality,
  mode: ScreenShareMode,
  fps: number,
): Promise<void> {
  const frameRate = getEffectiveScreenShareFps(quality, fps);
  const maxBitrate = budgetedRate(
    getScreenShareMaxBitrate(quality, fps, mode),
    liveVideoBudget().screen,
  );
  const codec = state.published ?? "vp8";
  const preset = SCREENSHARE_PRESETS[quality].resolution;
  const size = h264GpuPublish(codec) ? gpuH264SizeCap(preset) : preset;
  const captureOptions = getScreenShareCaptureOptions(quality, fps, mode);
  const degradationPreference =
    shareMotionArm(getShareMotionPolicy()).degradation ?? screenShareDegradation(mode);
  const mst = live.video.mediaStreamTrack;

  const sizeChanged = live.quality !== quality;
  if (sizeChanged || live.fps !== fps) {
    await mst.applyConstraints(
      size === undefined
        ? { frameRate }
        : { width: { max: size.width }, height: { max: size.height }, frameRate },
    );
    if (superseded(state, deps, live)) return;
  }

  applyScreenShareContentHint(mst, captureOptions, codec);
  live.video.publishOptions = {
    ...live.video.publishOptions,
    screenShareEncoding: { maxBitrate, maxFramerate: frameRate },
    degradationPreference,
  };

  if (sizeChanged) {
    await live.video.replaceTrack(mst, { userProvidedTrack: false });
    recordSenderLayers(live.video.sender);
  }
  await applyFallbackDegradation(live.video, degradationPreference);
  await setSenderTop(live.video.sender, maxBitrate, frameRate, degradationPreference);
  if (superseded(state, deps, live)) return;

  if (live.mode !== mode && state.stopResolutionRecovery !== undefined) {
    void import("../../lib/voice/shareResolutionRecovery")
      .then(({ watchShareResolutionRecovery }) => {
        if (superseded(state, deps, live)) return;
        state.stopResolutionRecovery?.();
        state.stopResolutionRecovery = watchShareResolutionRecovery(
          live.video,
          degradationPreference,
        );
      })
      .catch((err: unknown) => log.debug("Share resolution recovery refresh unavailable", err));
  }

  state.quality = quality;
  state.fps = fps;
  state.mode = mode;
  bumpLocalShareRev();
  log.info("Screenshare quality changed", { quality, fps: frameRate, maxBitrate });
}

/** Change the live share's quality (and optionally stream mode/FPS) without
 *  a new picker: updates contentHint, degradationPreference, constraints, and
 *  sender bitrate/FPS dynamically without restarting the capture. */
export async function setScreenshareQuality(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  quality: StreamQuality,
  nextMode?: ScreenShareMode,
  nextFps?: number,
): Promise<void> {
  const inPlace = inPlaceQualityChange(state);
  if (inPlace !== null) {
    await qualityInPlace(state, deps, inPlace, quality, nextMode, nextFps);
    return;
  }
  const live = liveShare(state, deps);
  if (live === null) return;
  const mode = nextMode ?? live.mode;
  const fps = nextFps ?? live.fps;
  if (live.quality === quality && live.mode === mode && live.fps === fps) return;
  const modeChanged = live.mode !== mode;
  let choice: CodecChoice | null = null;
  state.changing = true;
  try {
    await applyLiveShareQuality(state, deps, live, quality, mode, fps);
    if (modeChanged && !superseded(state, deps, live)) {
      choice = await adoptModeCodec(state, live.video.mediaStreamTrack, quality, fps, mode, () =>
        superseded(state, deps, live),
      );
    }
  } catch (err) {
    if (superseded(state, deps, live)) return;
    log.error("Failed to change screenshare quality", err);
    deps.onError(voiceText("share.qualityFailed"));
  } finally {
    state.changing = false;
  }
  await republishForMode(state, deps, choice);
}

/** Switch live stream mode (`"detail"` Crisp Text vs `"motion"` Smooth Motion)
 *  on the running screen share without restarting capture. */
export async function setScreenshareMode(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  mode: ScreenShareMode,
): Promise<void> {
  const quality = state.quality ?? getScreenShareQuality(mode);
  const fps = mode === "motion" ? 60 : 30;
  await setScreenshareQuality(state, deps, quality, mode, fps);
}
