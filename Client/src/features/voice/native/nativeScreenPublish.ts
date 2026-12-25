/**
 * Screen-share publish, quality change, and audio publish helpers extracted from
 * nativeLocalVideo.ts.
 */
import { createLogger } from "../../../lib/logger";
import { desktop } from "../../../platform/desktop";
import { NativeScreenAudioTrack } from "./screenAudioTrack";
import { NativeScreenTrack, ScreenQualityError } from "./screenTrack";
import { budgetedShareEncoding } from "../videoBudgetNow";
import { noteChangedQuality, shareSettings } from "./screenPicker";
import type { ScreenShareMode, StreamQuality } from "../screenShare";
import type { PublishCodec } from "../videoCodec";
import {
  nativeCodec,
  unsupported,
  type NativeLocalPublication,
  type NativeVideoHost,
  type PublishableTrack,
  type PublishOptions,
} from "./nativeVideoTypes";

const log = createLogger("nativeRoom");

export interface NativeScreenDeps {
  readonly host: NativeVideoHost;
  getScreen(): NativeScreenTrack | null;
  getScreenAudio(): NativeScreenAudioTrack | null;
  getEndedCapture(): number | null;
  stopScreenAudio(session: number, track: NativeScreenAudioTrack): void;
}

export async function publishNativeScreen(
  deps: NativeScreenDeps,
  track: PublishableTrack,
  options: PublishOptions,
): Promise<NativeLocalPublication> {
  const session = deps.host.sessionId();
  // i18n-exempt: internal native-room state guard, never rendered
  if (session === null) throw new Error("native room is not connected");
  if (!(track instanceof NativeScreenTrack))
    // i18n-exempt: internal unsupported-path guard, never rendered
    throw unsupported("publishing a browser screen track");
  const encoding = budgetedShareEncoding(track.publishEncoding);
  const degradation = track.publishEncoding.degradationPreference ?? options.degradationPreference;
  const sid = await desktop.nativeVoice.publishScreen(session, track.capture, {
    width: track.width,
    height: track.height,
    maxBitrate: encoding.maxBitrate,
    maxFramerate: encoding.maxFramerate,
    simulcast: encoding.simulcast,
    codec: nativeCodec(options),
    ...(degradation === undefined ? {} : { degradationPreference: degradation }),
  });
  if (deps.host.sessionId() !== session)
    // i18n-exempt: internal native-room state guard, never rendered
    throw new Error("native room disconnected during screen publish");
  const publication: NativeLocalPublication = {
    trackSid: sid,
    source: "screen_share",
    kind: "video",
    isMuted: false,
    track,
  };
  deps.host.publications.set("screen_share", publication);
  return publication;
}

export async function publishNativeScreenAudio(
  deps: NativeScreenDeps,
  track: PublishableTrack,
): Promise<NativeLocalPublication> {
  const session = deps.host.sessionId();
  // i18n-exempt: internal native-room state guard, never rendered
  if (session === null) throw new Error("native room is not connected");
  if (!(track instanceof NativeScreenAudioTrack))
    // i18n-exempt: internal unsupported-path guard, never rendered
    throw unsupported("publishing a browser screen audio track");
  const capture = deps.getScreen()?.capture;
  // i18n-exempt: internal native-room state guard, never rendered
  if (capture === undefined) throw new Error("screen share is not running");
  // i18n-exempt: internal native-room state guard, never rendered
  if (track.isStopped || deps.getScreenAudio() !== track) throw new Error("screen audio is stale");
  const sid = await desktop.nativeVoice.publishScreenAudio(session, capture);
  if (deps.host.sessionId() !== session)
    // i18n-exempt: internal native-room state guard, never rendered
    throw new Error("native room disconnected during screen audio publish");
  const publication: NativeLocalPublication = {
    trackSid: sid,
    source: "screen_share_audio",
    kind: "audio",
    isMuted: false,
    track,
  };
  if (track.isStopped || deps.getScreenAudio() !== track) {
    await desktop.nativeVoice
      .unpublishScreenAudio(session, sid)
      .catch((err: unknown) => log.warn("native unpublishScreenAudio failed", { sid, err }));
    return publication;
  }
  deps.host.publications.set("screen_share_audio", publication);
  return publication;
}

export async function changeNativeScreenQuality(
  deps: NativeScreenDeps,
  session: number,
  track: NativeScreenTrack,
  quality: StreamQuality,
  fps: number,
  published: PublishCodec,
  mode?: ScreenShareMode,
): Promise<void> {
  const live = (): boolean => deps.host.sessionId() === session && deps.getScreen() === track;
  // i18n-exempt: internal native-room state guard, never rendered
  if (!live()) throw new ScreenQualityError("refused", "screen share is no longer live");
  // A caller that names no mode keeps the share's own, not the saved one.
  const shareMode = mode ?? track.mode;
  const settings = shareSettings(quality, fps, shareMode);
  const result = await desktop.nativeVoice.setScreenQuality(
    session,
    track.capture,
    settings.capture,
    {
      width: track.width,
      height: track.height,
      ...budgetedShareEncoding(settings),
      codec: nativeCodec({ videoCodec: published }),
      degradationPreference: settings.degradationPreference,
    },
  );
  if (!result.ok) throw new ScreenQualityError(result.stage, result.message);
  if (!live()) {
    // i18n-exempt: internal native-room state guard, never rendered
    throw new ScreenQualityError("refused", "the share ended during the change");
  }
  track.retargetQuality(
    { width: result.width, height: result.height },
    {
      quality,
      fps,
      ...(shareMode === undefined ? {} : { mode: shareMode }),
      capture: settings.capture,
      encoding: {
        maxBitrate: settings.maxBitrate,
        maxFramerate: settings.maxFramerate,
        simulcast: settings.simulcast,
        degradationPreference: settings.degradationPreference,
      },
    },
  );
  noteChangedQuality(quality, fps, shareMode);
  const pubs = deps.host.publications;
  const old = pubs.get("screen_share");
  if (old?.track === track) pubs.set("screen_share", { ...old, trackSid: result.sid });
  if (deps.getEndedCapture() === track.capture) track.end();
}
