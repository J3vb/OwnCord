// Screen share on Linux: the capture runs in the Rust session
// (`src-tauri/src/native_voice/screen.rs`), so the webview never holds the
// captured pixels as a browser track. `NativeScreenTrack` stands in for the
// `LocalVideoTrack` that `createLocalScreenTracks` returns on the web path:
// its `mediaStreamTrack` is the local preview (the frame socket's `/screen`
// route, drawn by a `NativeVideoRenderer`), `stop()` stops the host capture,
// and `end()` raises the `ended` event the shared screen-share code listens
// for when the OS stops a capture. The share's audio is a separate track
// (`screenAudioTrack.ts`) that the host captures from the other applications'
// sound streams and publishes beside this video.
//
// Lifecycle: the shared screen-share state owns the track and stops
// it on disable/leave; `NativeRoom` also stops it when it disconnects.
// stop() is idempotent.
import type {
  NativeVoiceScreenCapture,
  NativeVoiceScreenSource,
  NativeVoiceScreenStarted,
  NativeVoiceSenderLayer,
  NativeVoiceStats,
} from "../../../platform/contracts/nativeVoice";
import type { PublishCodec } from "../videoCodec";
import type { ScreenShareMode, StreamQuality } from "../screenShare";
import { PICKER_DISMISSED, PORTAL_NOT_STARTED } from "@lib/hostOs";
import { describeShareTrack } from "@lib/voice/shareTrackInfo";
import { nativeCounters } from "./counters";
import { NativeVideoRenderer } from "./videoRenderer";

/** The capture-option slice of livekit-client's `ScreenShareCaptureOptions`
 *  that the shared screen-share code sets. */
export interface ScreenCaptureRequest {
  resolution?: { width: number; height: number; frameRate?: number };
}

/** Map the web path's capture options onto the host's. A zero size is
 *  livekit's "no cap", which Source sends at every frame rate (the host then
 *  captures at the source's own size); an unset resolution is what
 *  `createLocalScreenTracks` turns into 1080p at 30 fps. */
export function captureOptions(options: ScreenCaptureRequest): NativeVoiceScreenCapture {
  const resolution = options.resolution ?? { width: 1920, height: 1080, frameRate: 30 };
  return {
    fps: resolution.frameRate ?? 30,
    maxWidth: resolution.width,
    maxHeight: resolution.height,
  };
}

/** The rejection a dismissed picker raises, as a dismissed browser picker's:
 *  the shared code keeps it silent. */
export function pickerDismissed(): DOMException {
  return new DOMException(PICKER_DISMISSED, "NotAllowedError");
}

/** A host start failure as the shared code classifies getDisplayMedia's: a
 *  portal capture that never started is a `NotAllowedError` the shared code
 *  answers with a soft notice; any other failure (a capturer that failed, no
 *  first frame in time) stays an error it reports. */
export function startError(err: unknown): unknown {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(PORTAL_NOT_STARTED)
    ? new DOMException(PORTAL_NOT_STARTED, "NotAllowedError")
    : err;
}

/** A device switch the host actually completed by falling back to the default
 *  (capture.rs/playout.rs report it as a rejection). The caller should treat
 *  it as success, not a switch failure (voice #19). */
export function isDeviceFallback(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("switched to the default");
}

/** A live quality change the host did not complete: `refused` changed nothing
 *  and the share goes on; `publish` means the republish failed, so the share's
 *  video is no longer published and the caller ends the share. */
export class ScreenQualityError extends Error {
  constructor(
    readonly stage: "refused" | "publish",
    message: string,
  ) {
    super(message);
    this.name = "ScreenQualityError";
  }
}

/** The publish encoding the picker chose for this share. */
export interface ScreenPublishEncoding {
  readonly maxBitrate: number;
  readonly maxFramerate: number;
  readonly simulcast: boolean;
  readonly degradationPreference?: RTCDegradationPreference;
}

/** What a track carries after a live quality change: the choice and the
 *  capture and encoding it maps to (`shareSettings`). */
export interface ScreenQualitySettings {
  readonly quality: StreamQuality;
  readonly fps: number;
  readonly mode?: ScreenShareMode;
  readonly capture: NativeVoiceScreenCapture;
  readonly encoding: ScreenPublishEncoding;
}

export class NativeScreenTrack {
  readonly kind = "video";
  readonly source = "screen_share";
  /** The host capture going out; a Change source moves it (`retarget`). */
  capture: number;
  width: number;
  height: number;
  private readonly renderer: NativeVideoRenderer;
  private stopped = false;
  /** The X11 source being captured, or null for the portal's pick. */
  private picked: Pick<NativeVoiceScreenSource, "kind" | "title"> | null = null;

  constructor(
    started: NativeVoiceScreenStarted,
    previewUrl: string,
    private readonly onStop: (track: NativeScreenTrack) => void,
    public publishEncoding: ScreenPublishEncoding,
    public captureRequest: NativeVoiceScreenCapture,
    public quality: StreamQuality,
    public fps: number,
    private readonly onChangeSource: (track: NativeScreenTrack) => Promise<void>,
    private readonly onSetQuality: (
      track: NativeScreenTrack,
      quality: StreamQuality,
      fps: number,
      published: PublishCodec,
      mode?: ScreenShareMode,
    ) => Promise<void>,
    private readonly senderStats: () => Promise<NativeVoiceStats | null> = () =>
      Promise.resolve(null),
    public mode?: ScreenShareMode,
  ) {
    this.capture = started.capture;
    this.width = started.width;
    this.height = started.height;
    this.renderer = new NativeVideoRenderer(previewUrl);
    nativeCounters.screenTracks++;
    this.describe();
  }

  private describe(): void {
    const source = this.picked;
    describeShareTrack(this.mediaStreamTrack, {
      surface: source === null ? null : source.kind === "window" ? "window" : "monitor",
      title: source?.title ?? null,
      height: this.height,
      fps: this.captureRequest.fps,
    });
  }

  describeSource(source: Pick<NativeVoiceScreenSource, "kind" | "title"> | null): void {
    this.picked = source;
    this.describe();
  }

  get mediaStreamTrack(): MediaStreamTrack {
    return this.renderer.mediaStreamTrack;
  }

  async getSenderStats(): Promise<readonly NativeVoiceSenderLayer[]> {
    const layers = (await this.senderStats())?.localVideo.screen_share;
    if (this.stopped || layers === undefined || layers.length === 0) {
      // i18n-exempt: internal, caught by VideoGrid's poll
      throw new Error("native share stats unavailable");
    }
    return layers;
  }

  end(): void {
    if (this.stopped) return;
    this.mediaStreamTrack.stop();
    this.mediaStreamTrack.dispatchEvent(new Event("ended"));
  }

  changeSource(): Promise<void> {
    return this.onChangeSource(this);
  }

  setQuality(
    quality: StreamQuality,
    fps: number,
    published: PublishCodec,
    mode?: ScreenShareMode,
  ): Promise<void> {
    return this.onSetQuality(this, quality, fps, published, mode);
  }

  retargetQuality(size: { width: number; height: number }, settings: ScreenQualitySettings): void {
    this.width = size.width;
    this.height = size.height;
    this.quality = settings.quality;
    this.fps = settings.fps;
    if (settings.mode !== undefined) this.mode = settings.mode;
    this.captureRequest = settings.capture;
    this.publishEncoding = settings.encoding;
    this.describe();
  }

  /** The host moved this share onto capture `started`. The preview socket
   *  carries on, so the renderer and its track stay. */
  retarget(started: NativeVoiceScreenStarted): void {
    this.capture = started.capture;
    this.width = started.width;
    this.height = started.height;
    this.describe();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    nativeCounters.screenTracks--;
    this.renderer.dispose();
    this.onStop(this);
  }
}
