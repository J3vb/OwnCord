/**
 * Change source and Quality for a live screen share, loaded on first
 * use from the stream card.
 *
 * Change source swaps the capture under the published track
 * (`LocalTrack.replaceTrack`), so the publication and its sid stay: viewers
 * keep watching, and the server hears no `voice_screenshare` at all. Quality
 * re-sizes the running capture and re-sets its encoding, with no new picker.
 * The Linux native capture cannot do either in the webview, so its track does
 * both itself: Change source (`inPlaceSourceChange`) has the host swap the
 * capture under the same publication, and Quality (`inPlaceQualityChange`) has
 * the host re-size the running capture and republish it (a new publication, so
 * viewers see the codec switch's short blip).
 */

import {
  Track,
  createLocalScreenTracks,
  type LocalTrack,
  type LocalVideoTrack,
} from "livekit-client";
import { createLogger } from "../../lib/logger";
import {
  SCREENSHARE_AUDIO_PUBLISH,
  disableScreenshare,
  inPlaceSourceChange,
  getScreenShareCaptureOptions,
  unpublishManualTrack,
  watchScreenEnded,
  type InPlaceSourceChange,
  type ScreenTrackState,
  type VideoTrackDeps,
} from "./screenShare";
import { bumpLocalShareRev } from "../../stores/voice.store";
import { isLinuxDesktop } from "@lib/hostOs";
import { isHostCaptureTrack } from "../../lib/voice/hostCaptureMark";
import { fitGpuH264Share, setH264GpuProfiles } from "../../lib/voice/h264Profile";
import { h264GpuPublish } from "./videoCodec";
import {
  startAppShareAudio,
  wantsAppAudio,
  type AppShareAudio,
} from "../../lib/voice/appAudioShare";
import { voiceText } from "../../i18n/voice";
import { applyScreenShareContentHint } from "../../lib/voice/videoPresets";
import { recordEvent } from "../../lib/diagnostics/eventSink";
import {
  liveShare,
  superseded,
  setScreenshareQuality,
  setScreenshareMode,
  type LiveShare,
} from "./screenshareQualityChange";

export { setScreenshareQuality, setScreenshareMode };

const log = createLogger("screenShare");

/** The diagnostic event log's record of a swap under the same publication.
 *  Never throws: a failed read must not undo a swap that already worked. */
function recordSourceChanged(media: MediaStreamTrack | undefined): void {
  let s: string | undefined;
  try {
    s = media?.getSettings().displaySurface;
  } catch {
    s = undefined;
  }
  recordEvent("share.source_changed", {
    surface: s === "monitor" || s === "window" || s === "browser" ? s : "unknown",
  });
  recordEvent("track.replaced", { source: "screen_share" });
}

/** A backup-codec sender (VP9/AV1 publishes one for viewers who cannot decode
 *  it) still carries the old capture after replaceTrack; the SDK only swaps
 *  them in restartTrack, so do the same here. */
async function swapBackupCodecs(video: LocalVideoTrack): Promise<void> {
  for (const sc of video.simulcastCodecs.values()) {
    if (sc.sender === undefined || sc.sender.transport?.state === "closed") continue;
    const prev = sc.mediaStreamTrack;
    sc.mediaStreamTrack = video.mediaStreamTrack.clone();
    // oxlint-disable-next-line no-await-in-loop -- one sender at a time, as the SDK does
    await sc.sender.replaceTrack(sc.mediaStreamTrack);
    prev.stop();
  }
}

/** What a Change source run created, for its failure path to release. */
interface SourceChangeRun {
  fresh: LocalTrack[];
  swapped: boolean;
  appShare: AppShareAudio | null;
}

/** The new capture's video once it is checked and shaped for the share's
 *  codec. Null when the run stops here: a stop took the share while the
 *  picker or the GPU fit was pending, or the capture already ended. The new
 *  capture is released then. */
async function prepareFreshVideo(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  run: SourceChangeRun,
  captureOptions: ReturnType<typeof getScreenShareCaptureOptions>,
): Promise<LocalTrack | null> {
  const freshVideo = run.fresh.find((t) => t.kind === Track.Kind.Video);
  if (
    superseded(state, deps, live) ||
    freshVideo === undefined ||
    freshVideo.mediaStreamTrack.readyState === "ended"
  ) {
    for (const t of run.fresh) t.stop();
    return null;
  }
  const codec = state.published ?? "vp8";
  applyScreenShareContentHint(freshVideo.mediaStreamTrack, captureOptions, codec);
  // A window swapped for a wide screen must still fit the GPU encoder.
  if (h264GpuPublish(codec)) {
    await fitGpuH264Share(freshVideo, captureOptions.resolution);
    if (superseded(state, deps, live)) {
      for (const t of run.fresh) t.stop();
      return null;
    }
  }
  return freshVideo;
}

/** The audio the new source goes out with: its own, or on Windows a window's
 *  app sound as the "fresh audio". The host replaces the capture of the window
 *  being left; leaving a window for anything else stops it later. "stale" when
 *  a stop took the share while the start was pending. */
async function pickFreshAudio(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  run: SourceChangeRun,
  freshVideo: LocalTrack,
): Promise<LocalTrack | undefined | "stale"> {
  let freshAudio: LocalTrack | undefined = run.fresh.find((t) => t.kind === Track.Kind.Audio);
  if (
    !isLinuxDesktop() &&
    wantsAppAudio(state.appAudioOn, freshVideo.mediaStreamTrack, freshAudio !== undefined)
  ) {
    run.appShare = await startAppShareAudio(freshVideo.mediaStreamTrack, () =>
      superseded(state, deps, live),
    );
    if (superseded(state, deps, live)) {
      // startAppShareAudio already stopped a capture it opened.
      for (const t of run.fresh) t.stop();
      return "stale";
    }
    if (run.appShare !== null) freshAudio = run.appShare.track;
  }
  return freshAudio;
}

/** Move the share's audio onto the new source: swap it in place, drop it, or
 *  publish it. Returns the tracks the share holds afterwards. */
async function swapShareAudio(
  live: LiveShare,
  oldAudio: LocalTrack | undefined,
  freshAudio: LocalTrack | undefined,
): Promise<LocalTrack[]> {
  const tracks: LocalTrack[] = [live.video];
  if (oldAudio !== undefined && freshAudio !== undefined) {
    await oldAudio.replaceTrack(freshAudio.mediaStreamTrack, { userProvidedTrack: false });
    tracks.push(oldAudio);
  } else if (oldAudio !== undefined) {
    unpublishManualTrack(live.room, oldAudio);
    oldAudio.stop();
  } else if (freshAudio !== undefined) {
    await live.room.localParticipant.publishTrack(freshAudio, {
      source: Track.Source.ScreenShareAudio,
      ...SCREENSHARE_AUDIO_PUBLISH,
    });
    tracks.push(freshAudio);
  }
  return tracks;
}

/** A stop took the share during the swap. It already released the share's
 *  tracks; the new captures are the only ones it could not reach. */
function releaseSupersededSwap(
  live: LiveShare,
  run: SourceChangeRun,
  freshAudio: LocalTrack | undefined,
  tracks: LocalTrack[],
): void {
  for (const t of run.fresh) t.stop();
  run.appShare?.close();
  if (freshAudio !== undefined && tracks.includes(freshAudio)) {
    unpublishManualTrack(live.room, freshAudio);
  }
}

/** The swap went through and no stop overtook it: the share now holds
 *  `tracks`, and the app's sound and the ended watch follow the new source. */
async function commitSourceChange(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  run: SourceChangeRun,
  tracks: LocalTrack[],
  freshAudio: LocalTrack | undefined,
): Promise<void> {
  // The `fresh` wrappers stay unstopped: stopping one would stop the
  // capture the published track now carries.
  state.manualScreenTracks = tracks;
  // The app's sound follows the window.
  const oldApp = state.appAudio;
  state.appAudio = run.appShare ?? undefined;
  // A newer start (window to window) already replaced the old capture on the
  // host, so closing the old one skips the stop; to a screen it stops.
  oldApp?.close();
  watchScreenEnded(state, deps, live.video, tracks, live.generation);
  if (live.video.mediaStreamTrack.readyState === "ended") {
    // The new capture ended while it was being swapped in, before the
    // watch above was listening.
    await disableScreenshare(state, deps);
    return;
  }
  deps.reapplyAudioPipeline();
  bumpLocalShareRev();
  recordSourceChanged(live.video.mediaStreamTrack);
  log.info("Screenshare source changed", { audio: freshAudio !== undefined });
}

/** The new source's capture: a share the app captures itself (Windows)
 *  picks from OwnCord's list again, any other from the browser's picker. */
async function freshCapture(
  live: LiveShare,
  captureOptions: ReturnType<typeof getScreenShareCaptureOptions>,
): Promise<LocalTrack[]> {
  if (!isHostCaptureTrack(live.video.mediaStreamTrack))
    return createLocalScreenTracks(captureOptions);
  const { createHostChangeTracks } = await import("./hostShare");
  return createHostChangeTracks(captureOptions);
}

/** Capture the new source and put it under the published track. */
async function swapSource(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  run: SourceChangeRun,
): Promise<void> {
  const captureOptions = getScreenShareCaptureOptions(live.quality, live.fps, live.mode);
  run.fresh = await freshCapture(live, captureOptions);
  const freshVideo = await prepareFreshVideo(state, deps, live, run, captureOptions);
  if (freshVideo === null) return;
  const oldAudio = live.tracks.find((t) => t.kind === Track.Kind.Audio);
  const freshAudio = await pickFreshAudio(state, deps, live, run, freshVideo);
  if (freshAudio === "stale") return;
  run.swapped = true;
  state.screenTrackEndedCleanup?.();
  // The SDK stops the old capture once the sender carries the new one.
  await live.video.replaceTrack(freshVideo.mediaStreamTrack, { userProvidedTrack: false });
  // A reconnect republishes the share with this capture: keep its H.264
  // profiles.
  setH264GpuProfiles(freshVideo.mediaStreamTrack, h264GpuPublish(state.published ?? "vp8"));
  await swapBackupCodecs(live.video);
  const tracks = await swapShareAudio(live, oldAudio, freshAudio);
  if (superseded(state, deps, live)) {
    releaseSupersededSwap(live, run, freshAudio, tracks);
    return;
  }
  await commitSourceChange(state, deps, live, run, tracks, freshAudio);
}

/** A failed Change source: release what the run created, then either leave
 *  the old source going (nothing swapped) or end the share (half swapped). */
async function failSourceChange(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  live: LiveShare,
  run: SourceChangeRun,
  err: unknown,
): Promise<void> {
  for (const t of run.fresh) t.stop();
  if (run.appShare !== null && state.appAudio !== run.appShare) run.appShare.close();
  if (superseded(state, deps, live)) return;
  if (!run.swapped) {
    // The picker was closed (not a failure) or could not open: the old
    // source is still going out untouched.
    if (!(err instanceof DOMException && err.name === "NotAllowedError")) {
      log.error("Failed to open a new screenshare source", err);
      deps.onError(voiceText("share.changeFailed"));
    }
    return;
  }
  // Half swapped: what goes out is unknown, so end the share cleanly.
  log.error("Failed to change screenshare source", err);
  deps.onError(voiceText("share.changeFailed"));
  await disableScreenshare(state, deps);
}

/** Share something else without stopping: the OS picker opens, and the old
 *  source keeps going until the new one is picked. Cancelling the picker
 *  changes nothing. */
export async function changeScreenshareSource(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
): Promise<void> {
  const inPlace = inPlaceSourceChange(state);
  if (inPlace !== null) {
    await changeInPlace(state, deps, inPlace);
    return;
  }
  const live = liveShare(state, deps);
  if (live === null) return;
  state.changing = true;
  const run: SourceChangeRun = { fresh: [], swapped: false, appShare: null };
  try {
    await swapSource(state, deps, live, run);
  } catch (err) {
    await failSourceChange(state, deps, live, run, err);
  } finally {
    state.changing = false;
  }
}

/** Change source on a track that swaps its own capture: the publication, the
 *  tracks and the ended watch all stay, and a failed or cancelled pick leaves
 *  the old source going. */
async function changeInPlace(
  state: ScreenTrackState,
  deps: VideoTrackDeps,
  share: InPlaceSourceChange,
): Promise<void> {
  const room = deps.getRoom();
  if (state.changing === true || room === null) return;
  const generation = state.generation ?? 0;
  const tracks = state.manualScreenTracks;
  const stale = (): boolean =>
    (state.generation ?? 0) !== generation ||
    state.manualScreenTracks !== tracks ||
    deps.getRoom() !== room;
  state.changing = true;
  try {
    await share.changeSource();
    if (stale()) return;
    bumpLocalShareRev();
    recordSourceChanged(undefined);
    log.info("Screenshare source changed", { inPlace: true });
  } catch (err) {
    if (stale()) return;
    if (!(err instanceof DOMException && err.name === "NotAllowedError")) {
      log.error("Failed to change screenshare source", err);
      deps.onError(voiceText("share.changeFailed"));
    }
  } finally {
    state.changing = false;
  }
}
