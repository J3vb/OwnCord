// Voice room lifecycle — extracted from livekitSession.ts.
// Owns building a Room (E2EE worker, room options, event wiring), pointing the
// extracted media modules at a room, and the full leave teardown. The session
// state and every collaborator stay owned by LiveKitSession; this module
// reaches them only through RoomLifecycleHost, and receives the room event
// handlers from it rather than importing the facade.
import { Room, RoomEvent, Track, type LocalAudioTrack } from "livekit-client";
import type { WsClient } from "../../lib/ws";
import { setLocalCamera, setLocalScreenshare, setVoiceStatus } from "../../stores/voice.store";
import { cancelPendingScreenPicks } from "./native/screenPickerSlot";
import { loadPref } from "@lib/prefs/preferences";
import { createLogger } from "../../lib/logger";
import {
  enhancedNoiseSuppressionEnabled,
  micProcessingOptions,
  type AudioPipeline,
} from "../../lib/voice/audioPipeline";
import type { AudioElements } from "../../features/voice/audioElements";
import { type DeviceManager, isMicPolicyGated } from "../../features/voice/deviceManager";
import type { E2EEManager } from "../../features/voice/livekitE2EE";
import type { VoiceTokenManager } from "../../lib/voice/voiceTokenManager";
import {
  type CameraTrackState,
  type ScreenTrackState,
  CAMERA_PRESETS,
  CAMERA_PUBLISH_BITRATES,
  getCameraQuality,
  getScreenShareQuality,
  getScreenShareFps,
  getEffectiveScreenShareFps,
  getScreenShareMaxBitrate,
  stopManualCameraTrack,
  stopManualScreenTracks,
  bumpGeneration,
} from "./screenShare";
import { attachDiagnosticListeners } from "./livekitDiagnostics";
import { recordVoiceLeft } from "../../lib/voice/voiceEventLog";
import { detachRoom, onRoom } from "./releaseRoom";
import type { RoomEventHandlers } from "../../features/voice/roomEventHandlers";
import { parseUserId, type SessionState } from "./sessionState";
import { isLinuxDesktop } from "@lib/hostOs";
import type { VoiceRoom } from "@lib/voice/voiceRoom";
import { syncPublishGrants } from "./mediaControl";
import { noteVoiceLeave } from "./leaveOwed";
import { watchStereo } from "./stereoWatch";

// Same logger tag as before the extraction, so the lifecycle log lines are unchanged.
const log = createLogger("livekitSession");

/** Everything the room lifecycle needs from LiveKitSession. Collaborators are
 *  read through getters on every use, never captured, so the session stays the
 *  single owner of each one. */
export interface RoomLifecycleHost {
  getState(): SessionState;
  setState(next: SessionState): void;
  getRoom(): VoiceRoom | null;
  getWs(): WsClient | null;
  getOnError(): ((message: string) => void) | null;
  getE2EE(): Pick<E2EEManager, "newKeyProvider" | "releaseKeyProvider" | "clearState">;
  getEventHandlers(): RoomEventHandlers;
  getAudioPipeline(): AudioPipeline;
  getAudioElements(): AudioElements;
  getDeviceManager(): DeviceManager;
  getTokenManager(): Pick<VoiceTokenManager, "resetBudget">;
  getCameraState(): CameraTrackState;
  getScreenState(): ScreenTrackState;
  getPendingMicrophoneRoom(): VoiceRoom | null;
  setPendingMicrophoneRoom(room: VoiceRoom | null): void;
  clearPendingReconnectFields(): void;
  clearTokenRefreshTimer(): void;
  configuredAudioOptions(
    channelId: number | null,
  ): { audioPreset: { maxBitrate: number } } | undefined;
  microphonePublishingAllowed(room: VoiceRoom): boolean;
  applyMicMuteState(muted: boolean): Promise<void>;
  dropDeniedVideo(room: VoiceRoom): void;
  syncSpeakGrant(room: VoiceRoom): void;
}

export class RoomLifecycle {
  constructor(private readonly host: RoomLifecycleHost) {}

  // --- Host views, named as the pre-extraction fields so the bodies read the same ---

  private get _room(): VoiceRoom | null {
    return this.host.getRoom();
  }
  private get _reconnectAc(): AbortController | null {
    const s = this.host.getState();
    return s.type === "reconnecting" ? s.ac : null;
  }
  private get ws(): WsClient | null {
    return this.host.getWs();
  }
  private get onErrorCallback(): ((message: string) => void) | null {
    return this.host.getOnError();
  }
  private get _e2ee(): Pick<E2EEManager, "newKeyProvider" | "releaseKeyProvider" | "clearState"> {
    return this.host.getE2EE();
  }
  private get _eventHandlers(): RoomEventHandlers {
    return this.host.getEventHandlers();
  }
  private get _audioPipeline(): AudioPipeline {
    return this.host.getAudioPipeline();
  }
  private get _audioElements(): AudioElements {
    return this.host.getAudioElements();
  }
  private get _deviceManager(): DeviceManager {
    return this.host.getDeviceManager();
  }
  private get _tokenManager(): Pick<VoiceTokenManager, "resetBudget"> {
    return this.host.getTokenManager();
  }
  private get _cameraState(): CameraTrackState {
    return this.host.getCameraState();
  }
  private get _screenState(): ScreenTrackState {
    return this.host.getScreenState();
  }
  private get pendingMicrophoneRoom(): VoiceRoom | null {
    return this.host.getPendingMicrophoneRoom();
  }
  private set pendingMicrophoneRoom(room: VoiceRoom | null) {
    this.host.setPendingMicrophoneRoom(room);
  }
  private setState(next: SessionState): void {
    this.host.setState(next);
  }
  private clearTokenRefreshTimer(): void {
    this.host.clearTokenRefreshTimer();
  }
  private configuredAudioOptions(
    channelId: number | null,
  ): { audioPreset: { maxBitrate: number } } | undefined {
    return this.host.configuredAudioOptions(channelId);
  }
  private microphonePublishingAllowed(room: VoiceRoom): boolean {
    return this.host.microphonePublishingAllowed(room);
  }
  private applyMicMuteState(muted: boolean): Promise<void> {
    return this.host.applyMicMuteState(muted);
  }

  // --- Room factory ---

  /** The current room's E2EE worker. livekit never terminates it, so the
   *  session must — a leaked worker keeps running with the last room key
   *  resident in it. */
  private _e2eeWorker: Worker | null = null;

  async createRoom(channelId?: number): Promise<VoiceRoom> {
    if (isLinuxDesktop()) return this.createNativeRoom();
    return this.createWebRoom(channelId);
  }

  /** The livekit `Room` of the web, macOS and Windows builds, with the full
   *  type for the code that only runs there. Not for Linux: call createRoom. */
  async createWebRoom(channelId?: number): Promise<Room> {
    // livekit's per-room E2EEManager subscribes to its key provider and
    // never unsubscribes, so each Room gets its own provider and the old one
    // goes with the old Room.
    const keyProvider = this._e2ee.newKeyProvider();
    this._e2eeWorker?.terminate();
    this._e2eeWorker = new Worker(new URL("livekit-client/e2ee-worker", import.meta.url));
    const quality = getCameraQuality();
    const screenQuality = getScreenShareQuality();
    const isSource = quality === "source";
    // Publish with the channel's configured audio bitrate — spreading
    // undefined omits audioPreset, leaving LiveKit's own default in place.
    const audioOptions = this.configuredAudioOptions(channelId ?? null);
    // livekit-client 2.22's Room constructor, when this registry exists,
    // registers its navigator.mediaDevices devicechange listener as a
    // WeakRef closure that only the registry removes. The closure's scope
    // still captures the Room, so the Room is never collected and every join
    // leaked a whole Room (engine, participants, E2EE manager) for the page's
    // lifetime. Without the registry it registers `handleDeviceChange`, which
    // disconnect() removes from a Room that connected, and releaseRoom()
    // removes from one discarded before it connected.
    Room.cleanupRegistry = false;
    const newRoom = new Room({
      // adaptiveStream sizes and pauses a remote video by the elements it was
      // attach()ed to, but the video grid plays its own MediaStream and never
      // calls attach(). LiveKit re-checks visibility on every server
      // stream-state update (an SFU bandwidth pause and resume), finds no
      // visible element and pauses the camera for the rest of the
      // subscription: the tile freezes on its last frame.
      adaptiveStream: false,
      // Dynacast stops publishing unused simulcast layers — off for "source"
      // quality to keep full resolution.
      dynacast: !isSource,
      // The device is not here: the join points capture at the saved input
      // itself (joinOrchestration), non-exact so a missing one degrades.
      audioCaptureDefaults: micProcessingOptions(),
      videoCaptureDefaults: CAMERA_PRESETS[quality],
      publishDefaults: {
        videoEncoding: {
          maxBitrate: CAMERA_PUBLISH_BITRATES[quality],
          maxFramerate: quality === "low" ? 15 : 30,
        },
        // Fallback for setScreenShareEnabled paths — the manual publish in
        // screenShare.ts passes explicit per-track encoding that overrides this.
        screenShareEncoding: {
          maxBitrate: getScreenShareMaxBitrate(screenQuality, getScreenShareFps()),
          maxFramerate: getEffectiveScreenShareFps(screenQuality, getScreenShareFps()),
        },
        // Mute must stop the OS capture, not merely mute the publication:
        // otherwise the microphone stays open and the OS in-use indicator
        // stays lit for as long as the client is muted. LiveKit honours this
        // key only through TrackPublishDefaults — a top-level RoomOptions key
        // is silently ignored — and reading it off publishDefaults is what
        // makes it reach every publish path, including the deviceManager ones
        // that call setMicrophoneEnabled with no options at all.
        stopMicTrackOnMute: true,
        ...audioOptions,
      },
      // End-to-end encryption: SFrame-based E2EE using a server-distributed
      // per-channel symmetric key. The SFU only sees encrypted frames.
      e2ee: {
        keyProvider,
        worker: this._e2eeWorker,
      },
    });
    // The Room constructor only wires up the E2EEManager — it never
    // enables encryption. Without this, LocalParticipant.encryptionType stays
    // NONE, the worker's encode transform takes the disabled passthrough
    // branch, and every frame reaches the SFU in plaintext even though the
    // full ECDH/HKDF/AES-GCM key exchange above completed successfully.
    // Safe to call before connect(): the manager just records the enabled
    // flag and it's a no-op today for the "" pre-connect identity, then wires
    // up for real once the SignalConnected handler has the real identity.
    await newRoom.setE2EEEnabled(true);
    this.attachMicProcessorOnCreate(newRoom);
    this.wireRoomEvents(newRoom);
    return newRoom;
  }

  /**
   * Put the mic processor on every microphone track this room creates,
   * before it is published. setMicrophoneEnabled creates its track through
   * `localParticipant.createTracks` and publishes `track.mediaStreamTrack`,
   * which is the processor's output once one is attached, so the sender never
   * carries the raw capture track — not even for the moment between a
   * publish and a later setProcessor (the click on the channel, the
   * push-to-talk key). The SDK's own `audioCaptureDefaults.processor` hook
   * cannot do this: it attaches before the track has an AudioContext and
   * LocalAudioTrack.setProcessor refuses. A processor that fails to attach
   * fails the publish, which the join reports as a microphone failure
   * rather than publishing raw audio.
   */
  private attachMicProcessorOnCreate(room: Room): void {
    const participant = room.localParticipant;
    const createTracks = participant.createTracks.bind(participant);
    participant.createTracks = async (options) => {
      const tracks = await createTracks(options);
      const audio = tracks.find((track) => track.kind === Track.Kind.Audio);
      if (audio !== undefined) {
        try {
          await this._audioPipeline.attach(audio as LocalAudioTrack);
        } catch (err) {
          for (const track of tracks) track.stop();
          throw err;
        }
      }
      return tracks;
    };
  }

  /** Linux: the Room is the Rust backend's (`src-tauri/src/native_voice/`),
   *  driven through the NativeRoom adapter, which implements the slice of
   *  `Room` the voice modules use. Loaded on demand so the native backend
   *  never lands in the voice chunk on other platforms. The room key was
   *  installed by the E2EE worker before this room connects, and the same
   *  event wiring applies. */
  private async createNativeRoom(): Promise<VoiceRoom> {
    const { createNativeRoom } = await import("./native/nativeRoom");
    const nativeRoom = createNativeRoom(
      {
        echoCancellation: loadPref("echoCancellation", true),
        noiseSuppression: loadPref("noiseSuppression", true),
        autoGainControl: loadPref("autoGainControl", true),
        enhancedNoiseSuppression: enhancedNoiseSuppressionEnabled(),
      },
      (identity) => this._audioElements.getEffectiveVolume(parseUserId(identity)),
      (identity) => this._audioElements.getScreenshareGain(parseUserId(identity)),
      (identity) => this._audioElements.getMusicGain(parseUserId(identity)),
    );
    this._audioElements.setScreenshareGainListener(() => nativeRoom.applyScreenshareVolumes());
    this._audioElements.setMusicGainListener(() => nativeRoom.applyMusicVolumes());
    const newRoom: VoiceRoom = nativeRoom;
    this.wireRoomEvents(newRoom);
    return newRoom;
  }

  private wireRoomEvents(newRoom: VoiceRoom): void {
    // Diagnostics first, so they have seen an event before the app reacts to it.
    attachDiagnosticListeners(newRoom);
    onRoom(newRoom, RoomEvent.TrackSubscribed, this._eventHandlers.handleTrackSubscribed);
    onRoom(newRoom, RoomEvent.TrackUnsubscribed, this._eventHandlers.handleTrackUnsubscribed);
    onRoom(newRoom, RoomEvent.TrackPublished, this._eventHandlers.handleTrackPublished);
    onRoom(newRoom, RoomEvent.TrackUnpublished, this._eventHandlers.handleTrackUnpublished);
    onRoom(newRoom, RoomEvent.Disconnected, this._eventHandlers.handleDisconnected);
    onRoom(newRoom, RoomEvent.SignalReconnecting, this._eventHandlers.handleSdkReconnecting);
    onRoom(newRoom, RoomEvent.Reconnecting, this._eventHandlers.handleSdkReconnecting);
    onRoom(newRoom, RoomEvent.Reconnected, this._eventHandlers.handleSdkReconnected);
    onRoom(
      newRoom,
      RoomEvent.ActiveSpeakersChanged,
      this._eventHandlers.handleActiveSpeakersChanged,
    );
    onRoom(
      newRoom,
      RoomEvent.ParticipantDisconnected,
      this._eventHandlers.handleParticipantDisconnected,
    );
    onRoom(newRoom, RoomEvent.TrackMuted, this._eventHandlers.handleTrackMuted);
    onRoom(
      newRoom,
      RoomEvent.AudioPlaybackStatusChanged,
      this._eventHandlers.handleAudioPlaybackChanged,
    );
    onRoom(newRoom, RoomEvent.LocalTrackPublished, this._eventHandlers.handleLocalTrackPublished);
    onRoom(newRoom, RoomEvent.LocalTrackPublished, (publication) =>
      watchStereo(newRoom, publication),
    );
    onRoom(newRoom, RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
      if (participant === newRoom.localParticipant && this._room === newRoom) {
        syncPublishGrants(newRoom);
        this.host.dropDeniedVideo(newRoom);
        this.host.syncSpeakGrant(newRoom);
      }
      if (
        participant !== newRoom.localParticipant ||
        this._room !== newRoom ||
        this.pendingMicrophoneRoom !== newRoom ||
        !this.microphonePublishingAllowed(newRoom)
      )
        return;
      this.pendingMicrophoneRoom = null;
      if (isMicPolicyGated()) return;
      this.applyMicMuteState(false).catch((err) => log.warn("Mic grant restoration failed", err));
    });
    // The only SDK-level signal that the E2EE worker died after the
    // key exchange already succeeded — see roomEventHandlers.ts for detail.
    onRoom(newRoom, RoomEvent.EncryptionError, this._eventHandlers.handleEncryptionError);
  }

  // --- Module wiring helper ---

  /** Update all extracted modules with a room reference.
   *
   *  Defaults to the room in the CURRENT shared state. Pass `room` explicitly
   *  from mid-attempt code (the reconnect loop), where the state is still
   *  "reconnecting" and therefore room-less — the default would wire every
   *  module to null. Either way the DeviceManager callbacks are re-installed
   *  here, so there is exactly one place that knows the full wiring. */
  syncModuleRooms(room: VoiceRoom | null = this._room): void {
    this._audioPipeline.setRoom(room);
    this._audioElements.setRoom(room);
    this._deviceManager.setRoom(room);
    this._deviceManager.setAudioPipeline(room !== null ? this._audioPipeline : null);
    this._deviceManager.setOnError(this.onErrorCallback);
    this._deviceManager.setOnToast(this.onErrorCallback);
  }

  /**
   * Tear the session down. The returned promise settles once the room's own
   * disconnect has (for the native Linux room, once the host acknowledged it);
   * it never rejects. Most callers ignore it.
   */
  leaveVoice(sendWs = true): Promise<void> {
    this.pendingMicrophoneRoom = null;
    // Cancel any pending auto-reconnect loop first.
    const ac = this._reconnectAc;
    if (ac !== null) {
      ac.abort();
    }
    this.host.clearPendingReconnectFields();
    this.clearTokenRefreshTimer();
    // A fresh join must never inherit the outgoing session's refresh
    // budget — otherwise a rejoin shortly after a leave could get silently
    // throttled for up to 60s with no refresh sent at all.
    this._tokenManager.resetBudget();
    this._audioPipeline.teardownAudioPipeline();
    this._eventHandlers.removeAutoplayUnlock();
    this._eventHandlers.resetEncryptionRecovery();
    // Bump first, mirroring doDisableCamera/doDisableScreenshare —
    // a concurrent enableCamera()/enableScreenshare() still awaiting device
    // acquisition (getUserMedia/getDisplayMedia/publishTrack) when the user
    // leaves voice must detect it was superseded and discard its track
    // instead of publishing onto the room this leave already disconnected.
    bumpGeneration(this._cameraState);
    bumpGeneration(this._screenState);
    cancelPendingScreenPicks();
    // Clean up manually published tracks.
    stopManualCameraTrack(this._cameraState, this._room);
    stopManualScreenTracks(this._screenState, this._room);
    if (sendWs && this.ws !== null) {
      noteVoiceLeave();
      this.ws.send({ type: "voice_leave", payload: {} });
    }
    // Remove orphaned remote audio elements (normally cleaned up by
    // TrackUnsubscribed, but may be missed during rapid reconnection).
    // Full cleanup: also clears screenshare mute state on intentional leave.
    this._audioElements.cleanupAllAudioElementsFull();
    this._audioElements.setScreenshareGainListener(null);
    this._audioElements.setMusicGainListener(null);
    const room = this._room;
    let disconnected: Promise<void> = Promise.resolve();
    if (room !== null) {
      recordVoiceLeft(room);
      detachRoom(room);
      disconnected = room
        .disconnect()
        .catch((err: unknown) => log.warn("room.disconnect() error (non-fatal)", err));
    }
    // Clear client-side E2EE state (ECDH keypair, room key, peer keys), and
    // kill the E2EE worker so the last room key does not stay resident in it.
    this._e2ee.clearState();
    this._e2ee.releaseKeyProvider();
    this._e2eeWorker?.terminate();
    this._e2eeWorker = null;
    // Transition to idle — atomically clears room, channelId, tokens, reconnectAc,
    // pendingJoin, and the joinGeneration (idle has none). Any in-flight
    // connectAndSetup() will detect the state type change at its next checkpoint.
    this.setState({ type: "idle" });
    setVoiceStatus("idle");
    this.syncModuleRooms();
    setLocalCamera(false);
    setLocalScreenshare(false);
    log.info("Left voice session");
    return disconnected;
  }
}
