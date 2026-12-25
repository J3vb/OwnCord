// The Linux native room's local video: the camera and screen-share captures
// the host runs, their preview tracks and their publications. NativeRoom owns
// one and hands it the session it is connected to; disconnect() releases it.
import { createLogger } from "../../../lib/logger";
import { loadPref } from "../../../lib/prefs/preferences";
import { desktop } from "../../../platform/desktop";
import { NativeCameraTrack } from "./nativeCameraTrack";
import { CameraDeviceUnusable, CameraSwitchUnavailable } from "../cameraSwitch";
import { NativeScreenAudioTrack } from "./screenAudioTrack";
import { NativeScreenTrack, startError, pickerDismissed } from "./screenTrack";
import { noteChangedSource, pickChangeSource, pickScreenSource } from "./screenPicker";
import {
  CAMERA_NO_FRAME,
  forgetCameraAndStop,
  forgetScreenAndStop,
  forgetScreenAudioAndUnpublish,
} from "./nativeCaptureStops";
import {
  changeNativeScreenQuality,
  publishNativeScreen,
  publishNativeScreenAudio,
  type NativeScreenDeps,
} from "./nativeScreenPublish";
import {
  nativeCodec,
  unsupported,
  type NativeLocalPublication,
  type NativeVideoHost,
  type PublishableTrack,
  type PublishOptions,
} from "./nativeVideoTypes";

const log = createLogger("nativeRoom");

export { unsupported } from "./nativeVideoTypes";
export type {
  NativeLocalPublication,
  NativeVideoHost,
  PublishableTrack,
  PublishOptions,
} from "./nativeVideoTypes";

export class NativeLocalVideo {
  /** The live screen capture's track; null when not capturing. */
  private screen: NativeScreenTrack | null = null;
  /** The share's audio track while one exists; it follows `screen`. */
  private screenAudio: NativeScreenAudioTrack | null = null;
  /** The live camera capture's track; null when off. Its preview is the
   *  self-view and settings preview source. */
  private camera: NativeCameraTrack | null = null;
  /** The last capture the host ended, in case it ended before its track
   *  existed (the event and the start result travel separately). */
  private endedCapture: number | null = null;
  /** The last camera capture the host ended, as `endedCapture` for screens. */
  private endedCamera: number | null = null;

  constructor(private readonly host: NativeVideoHost) {}

  /** Drops the camera and screen tracks on disconnect; the session close
   *  releases the host captures. */
  release(): void {
    this.camera = null;
    this.endedCamera = null;
    // The session close releases the host capture; this is the preview.
    this.screen?.stop();
    this.screen = null;
    this.screenAudio?.stop();
    this.screenAudio = null;
    this.endedCapture = null;
  }

  /** The host ended a screen capture, perhaps before its track existed. */
  screenEnded(capture: number): void {
    this.endedCapture = capture;
    if (this.screen?.capture === capture) this.screen.end();
  }

  /** The host ended a camera capture, as `screenEnded` for screens. */
  cameraEnded(capture: number): void {
    this.endedCamera = capture;
    if (this.camera?.capture === capture) this.camera.end();
  }

  /** Start native camera capture: the shared `enableCamera` calls this in
   *  place of `createLocalVideoTrack`, then publishes the returned track. The
   *  capture runs in the host and keeps running while the window is hidden;
   *  the self-view preview reads it back over the frame socket's `camera`
   *  route. */
  async createCameraTracks(options: PublishOptions): Promise<NativeCameraTrack[]> {
    const session = this.host.sessionId();
    // i18n-exempt: internal native-room state guard, never rendered
    if (session === null) throw new Error("native room is not connected");
    const savedDevice = loadPref<string>("videoInputDevice", "");
    const captureRequest = {
      fps: options.videoEncoding?.maxFramerate ?? 30,
      maxWidth: options.resolution?.width ?? 0,
      maxHeight: options.resolution?.height ?? 0,
    };
    const started = await desktop.nativeVoice
      .startCamera(session, savedDevice, captureRequest)
      .catch((err: unknown) => {
        throw startError(err);
      });
    if (this.host.sessionId() !== session) {
      // Disconnected meanwhile: the session (and its capture) is gone.
      // i18n-exempt: internal native-room state guard, never rendered
      throw new Error("native room disconnected during camera start");
    }
    const track = new NativeCameraTrack(
      started,
      `${this.host.frames()}/camera`,
      (t) => this.stopCamera(session, t),
      savedDevice,
      captureRequest,
      (t, deviceId) => this.changeCameraDevice(session, t, deviceId),
    );
    this.camera?.stop();
    this.camera = track;
    if (this.endedCamera === track.capture) track.end();
    return [track];
  }

  /** Move the live camera `track` onto `deviceId`: the host starts the new
   *  capture beside the old one and swaps the publication's source once it
   *  has a frame (same sid, same preview socket). A host refusal leaves the
   *  old capture running and rejects `CameraSwitchUnavailable`, the cue for
   *  the restart path, or `CameraDeviceUnusable` when the new device opened
   *  but gave no frame, where a restart would not help; a stop or leave
   *  meanwhile is a plain error, which the caller drops because the camera it
   *  was switching is gone. */
  private async changeCameraDevice(
    session: number,
    track: NativeCameraTrack,
    deviceId: string,
  ): Promise<boolean> {
    const live = (): boolean => this.host.sessionId() === session && this.camera === track;
    // i18n-exempt: internal native-room state guard, never rendered
    if (!live()) throw new Error("camera is no longer live");
    if (deviceId === track.device) return true;
    const started = await desktop.nativeVoice
      .changeCamera(session, deviceId, track.captureRequest)
      .catch((err: unknown) => {
        // A stop or leave meanwhile is not an unavailable switch: no restart.
        // i18n-exempt: internal native-room state guard, never rendered
        if (!live()) throw new Error("camera ended during the device change");
        if (String(err).includes(CAMERA_NO_FRAME)) throw new CameraDeviceUnusable(err);
        throw new CameraSwitchUnavailable(err);
      });
    if (!live()) {
      // Stopped while the host swapped it in: a stop that reached the host
      // after the swap named the old capture, so stop the new one too (a
      // no-op when the stop came first).
      if (this.host.sessionId() === session)
        desktop.nativeVoice
          .stopCamera(session, started.capture)
          .catch((err) => log.warn("native stopCamera failed", { capture: started.capture, err }));
      // i18n-exempt: internal native-room state guard, never rendered
      throw new Error("camera ended during the device change");
    }
    track.retarget(started);
    track.device = deviceId;
    if (this.endedCamera === started.capture) track.end();
    return true;
  }

  /** Publish the already-started native camera capture: E2EE like the
   *  microphone. The capture keeps running for the self-view. */
  async publishCamera(
    track: NativeCameraTrack,
    options: PublishOptions,
  ): Promise<NativeLocalPublication> {
    const session = this.host.sessionId();
    // i18n-exempt: internal native-room state guard, never rendered
    if (session === null) throw new Error("native room is not connected");
    if (!(track instanceof NativeCameraTrack))
      // i18n-exempt: internal unsupported-path guard, never rendered
      throw unsupported("publishing a browser camera track");
    const encoding = options.videoEncoding;
    if (encoding?.maxFramerate === undefined)
      // i18n-exempt: internal publish-config guard, never rendered
      throw new Error("native camera publish needs videoEncoding.maxBitrate and maxFramerate");
    const sid = await desktop.nativeVoice
      .publishCamera(session, track.capture, {
        width: track.width,
        height: track.height,
        maxBitrate: encoding.maxBitrate,
        maxFramerate: encoding.maxFramerate,
        simulcast: options.simulcast ?? false,
        codec: nativeCodec(options),
      })
      .catch(async (err: unknown) => {
        await desktop.nativeVoice.stopCamera(session, track.capture).catch(() => {});
        track.stop();
        throw err;
      });
    if (this.host.sessionId() !== session) {
      // i18n-exempt: internal native-room state guard, never rendered
      throw new Error("native room disconnected during camera publish");
    }
    const publication: NativeLocalPublication = {
      trackSid: sid,
      source: "camera",
      kind: "video",
      isMuted: false,
      track,
    };
    this.host.publications.set("camera", publication);
    return publication;
  }

  /** A stopped camera track: forget its publication, then stop its host
   *  capture (a no-op for a capture a newer one replaced). */
  private stopCamera(session: number, track: NativeCameraTrack): void {
    if (this.camera === track) this.camera = null;
    forgetCameraAndStop(this.host, session, track);
  }

  /** `stopCapture` false unpublishes alone and leaves the capture, and the
   *  track that owns it, running (a codec republish publishes it again). */
  async unpublishCamera(stopCapture = true): Promise<void> {
    const camera = this.host.publications.get("camera");
    if (camera === undefined) return;
    this.host.publications.delete("camera");
    if (!stopCapture) {
      const id = this.host.sessionId();
      if (id !== null) await desktop.nativeVoice.unpublishCamera(id, camera.trackSid);
      return;
    }
    if (camera.track instanceof NativeCameraTrack) {
      // Stops the host capture (and, if still current, unpublishes).
      camera.track.stop();
      return;
    }
    const id = this.host.sessionId();
    if (id !== null) await desktop.nativeVoice.unpublishCamera(id, camera.trackSid);
  }

  async createScreenTracks(): Promise<Array<NativeScreenTrack | NativeScreenAudioTrack>> {
    const session = this.host.sessionId();
    // i18n-exempt: internal native-room state guard, never rendered
    if (session === null) throw new Error("native room is not connected");
    const pick = await pickScreenSource();
    if (pick === null) throw pickerDismissed();
    if (this.host.sessionId() !== session) {
      // i18n-exempt: internal native-room state guard, never rendered
      throw new Error("native room disconnected during screen pick");
    }
    // The picker resolved the capture pacing and size from the quality and fps
    // chosen in the dialog (defaulted from the saved prefs).
    const started = await desktop.nativeVoice
      .startScreen(session, pick.source, pick.capture)
      .catch((err: unknown) => {
        throw startError(err);
      });
    if (this.host.sessionId() !== session) {
      // Disconnected meanwhile: the session (and its capture) is gone.
      // i18n-exempt: internal native-room state guard, never rendered
      throw new Error("native room disconnected during screen capture");
    }
    const track = new NativeScreenTrack(
      started,
      `${this.host.frames()}/screen`,
      (t) => this.stopScreen(session, t),
      {
        maxBitrate: pick.maxBitrate,
        maxFramerate: pick.maxFramerate,
        simulcast: pick.simulcast,
        degradationPreference: pick.degradationPreference,
      },
      pick.capture,
      pick.quality,
      pick.fps,
      (t) => this.changeScreenSource(session, t),
      (t, q, fps, published, mode) =>
        changeNativeScreenQuality(this.screenDeps(), session, t, q, fps, published, mode),
      () => this.host.readStats(),
      pick.mode,
    );
    track.describeSource(pick.sourceInfo);
    this.screen?.stop();
    this.screen = track;
    if (pick.audio !== true) {
      if (this.endedCapture === track.capture) track.end();
      return [track];
    }
    const audioTrack = new NativeScreenAudioTrack((t) => this.stopScreenAudio(session, t));
    this.screenAudio = audioTrack;
    if (this.endedCapture === track.capture) track.end();
    return [track, audioTrack];
  }

  private async changeScreenSource(session: number, track: NativeScreenTrack): Promise<void> {
    const live = (): boolean => this.host.sessionId() === session && this.screen === track;
    // i18n-exempt: internal native-room state guard, never rendered
    if (!live()) throw new Error("screen share is no longer live");
    const pick = await pickChangeSource();
    if (pick === null) throw pickerDismissed();
    // i18n-exempt: internal native-room state guard, never rendered
    if (!live()) throw new Error("screen share ended during the pick");
    const started = await desktop.nativeVoice
      .changeScreen(session, pick.source, track.captureRequest)
      .catch((err: unknown) => {
        throw startError(err);
      });
    if (!live()) {
      if (this.host.sessionId() === session)
        desktop.nativeVoice
          .stopScreen(session, started.capture)
          .catch((err) => log.warn("native stopScreen failed", { capture: started.capture, err }));
      return;
    }
    track.retarget(started);
    track.describeSource(pick.sourceInfo);
    noteChangedSource(pick);
    if (this.endedCapture === track.capture) track.end();
  }

  private screenDeps(): NativeScreenDeps {
    return {
      host: this.host,
      getScreen: () => this.screen,
      getScreenAudio: () => this.screenAudio,
      getEndedCapture: () => this.endedCapture,
      stopScreenAudio: (s, t) => this.stopScreenAudio(s, t),
    };
  }

  private stopScreen(session: number, track: NativeScreenTrack): void {
    const current = this.screen === track;
    if (current) this.screen = null;
    forgetScreenAndStop(this.host, session, track, current ? this.screenAudio : null);
  }

  async publishScreen(
    track: PublishableTrack,
    options: PublishOptions,
  ): Promise<NativeLocalPublication> {
    return publishNativeScreen(this.screenDeps(), track, options);
  }

  async publishScreenAudio(track: PublishableTrack): Promise<NativeLocalPublication> {
    return publishNativeScreenAudio(this.screenDeps(), track);
  }

  async unpublishScreenAudio(): Promise<void> {
    const pubs = this.host.publications;
    const audio = pubs.get("screen_share_audio");
    if (audio === undefined) return;
    pubs.delete("screen_share_audio");
    const id = this.host.sessionId();
    if (id !== null) await desktop.nativeVoice.unpublishScreenAudio(id, audio.trackSid);
  }

  private stopScreenAudio(session: number, track: NativeScreenAudioTrack): void {
    if (this.screenAudio === track) this.screenAudio = null;
    forgetScreenAudioAndUnpublish(this.host, session, track);
  }

  async unpublishScreen(stopCapture = true): Promise<void> {
    const screen = this.host.publications.get("screen_share");
    if (screen === undefined) return;
    this.host.publications.delete("screen_share");
    if (!stopCapture) {
      const id = this.host.sessionId();
      if (id !== null && screen.track instanceof NativeScreenTrack)
        await desktop.nativeVoice.unpublishScreen(id, screen.track.capture);
      return;
    }
    if (screen.track instanceof NativeScreenTrack) screen.track.stop();
  }
}
