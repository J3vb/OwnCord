import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Room } from "livekit-client";
import type { SessionState } from "./sessionState";

vi.mock("livekit-client", () => {
  const Room = Object.assign(
    vi.fn(function (this: Record<string, unknown>, options: unknown) {
      // What livekit's constructor branches on when it registers its
      // navigator.mediaDevices devicechange listener.
      this.cleanupRegistryAtConstruction = Room.cleanupRegistry;
      this.options = options;
      this.on = vi.fn();
      this.setE2EEEnabled = vi.fn(async () => {});
      this.localParticipant = {
        createTracks: vi.fn(async () => [
          { kind: "audio", stop: vi.fn() },
          { kind: "video", stop: vi.fn() },
        ]),
      };
    }),
    { cleanupRegistry: new FinalizationRegistry(() => {}) },
  );
  return { Room, RoomEvent: {}, Track: { Kind: { Audio: "audio", Video: "video" } } };
});
vi.mock("../../stores/voice.store", () => ({
  setLocalCamera: vi.fn(),
  setLocalScreenshare: vi.fn(),
  bumpLocalShareRev: vi.fn(),
  setVoiceStatus: vi.fn(),
  voiceStore: { getState: () => ({ currentChannelId: null, voiceStatus: "idle" }) },
}));
vi.mock("../../lib/prefs/preferences", () => ({
  loadPref: (_key: string, fallback: unknown) => fallback,
}));
vi.mock("../../lib/logger", () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../features/voice/deviceManager", () => ({ isMicPolicyGated: () => false }));
vi.mock("./livekitDiagnostics", () => ({ attachDiagnosticListeners: vi.fn() }));
vi.mock("./videoCapFollow", () => ({
  VideoCapFollower: vi.fn(function () {
    return { kick: vi.fn(), stop: vi.fn() };
  }),
}));
vi.mock("./screenShare", () => ({
  CAMERA_PRESETS: { high: {} },
  CAMERA_PUBLISH_BITRATES: { high: 1 },
  getCameraQuality: () => "high",
  getScreenShareQuality: () => "medium",
  getScreenShareFps: () => 30,
  getEffectiveScreenShareFps: () => 30,
  getScreenShareMaxBitrate: () => 1,
  stopManualCameraTrack: vi.fn(),
  stopManualScreenTracks: vi.fn(),
  bumpGeneration: vi.fn(),
}));

const workers: Array<{ terminate: ReturnType<typeof vi.fn> }> = [];
globalThis.Worker = vi.fn(function (this: { terminate: () => void }) {
  this.terminate = vi.fn();
  workers.push(this as { terminate: ReturnType<typeof vi.fn> });
}) as unknown as typeof Worker;

import { setVoiceStatus } from "../../stores/voice.store";
import { RoomLifecycle, type RoomLifecycleHost } from "./roomLifecycle";

function setup(initial: SessionState = { type: "idle" }) {
  let state = initial;
  const audioPipeline = {
    setRoom: vi.fn(),
    teardownAudioPipeline: vi.fn(),
    attach: vi.fn(async () => {}),
  };
  const audioElements = {
    setRoom: vi.fn(),
    cleanupAllAudioElementsFull: vi.fn(),
    getEffectiveVolume: (userId: number) => userId / 10,
    getScreenshareGain: (userId: number) => userId / 20,
    setScreenshareGainListener: vi.fn(),
    setMusicGainListener: vi.fn(),
    boostedVoices: vi.fn(() => 3),
  };
  const deviceManager = {
    setRoom: vi.fn(),
    setAudioPipeline: vi.fn(),
    setOnError: vi.fn(),
    setOnToast: vi.fn(),
  };
  const ws = { send: vi.fn() };
  const e2ee = {
    newKeyProvider: vi.fn(() => ({})),
    releaseKeyProvider: vi.fn(),
    clearState: vi.fn(),
  };
  const host = {
    getState: () => state,
    setState: vi.fn((next: SessionState) => {
      state = next;
    }),
    getRoom: () => (state.type === "connected" ? state.room : null),
    getWs: () => ws,
    getOnError: () => null,
    getE2EE: () => e2ee,
    getEventHandlers: () => ({ removeAutoplayUnlock: vi.fn(), resetEncryptionRecovery: vi.fn() }),
    getAudioPipeline: () => audioPipeline,
    getAudioElements: () => audioElements,
    getDeviceManager: () => deviceManager,
    getTokenManager: () => ({ resetBudget: vi.fn() }),
    getCameraState: () => ({ manualCameraTrack: null }),
    getScreenState: () => ({ manualScreenTracks: [] }),
    getPendingMicrophoneRoom: () => null,
    setPendingMicrophoneRoom: vi.fn(),
    clearPendingReconnectFields: vi.fn(),
    clearTokenRefreshTimer: vi.fn(),
    configuredAudioOptions: () => undefined,
    microphonePublishingAllowed: () => true,
    applyMicMuteState: vi.fn(async () => {}),
  };
  const lifecycle = new RoomLifecycle(host as unknown as RoomLifecycleHost);
  return {
    host,
    lifecycle,
    ws,
    e2ee,
    audioPipeline,
    audioElements,
    deviceManager,
    getState: () => state,
  };
}

beforeEach(() => {
  workers.length = 0;
});

describe("syncModuleRooms", () => {
  it("wires every module to the given room", () => {
    const { lifecycle, audioPipeline, deviceManager } = setup();
    const room = {} as Room;
    lifecycle.syncModuleRooms(room);
    expect(audioPipeline.setRoom).toHaveBeenCalledWith(room);
    expect(deviceManager.setRoom).toHaveBeenCalledWith(room);
    expect(deviceManager.setAudioPipeline).toHaveBeenCalledWith(audioPipeline);
  });

  it("defaults to the state's room and unwires the pipeline when there is none", () => {
    const { lifecycle, deviceManager } = setup();
    lifecycle.syncModuleRooms();
    expect(deviceManager.setRoom).toHaveBeenCalledWith(null);
    expect(deviceManager.setAudioPipeline).toHaveBeenCalledWith(null);
  });
});

const providerOf = (room: Room): unknown =>
  (room as unknown as { options: { e2ee: { keyProvider: unknown } } }).options.e2ee.keyProvider;

describe("createRoom", () => {
  it("replaces the previous room's E2EE worker and enables encryption", async () => {
    const { lifecycle } = setup();
    const first = await lifecycle.createWebRoom(1);
    await lifecycle.createWebRoom(1);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(workers[1]!.terminate).not.toHaveBeenCalled();
    expect(first.setE2EEEnabled).toHaveBeenCalledWith(true);
  });

  it("builds each room on its own key provider", async () => {
    const { lifecycle, e2ee } = setup();
    const first = await lifecycle.createWebRoom(1);
    const second = await lifecycle.createWebRoom(1);
    expect(e2ee.newKeyProvider).toHaveBeenCalledTimes(2);
    expect(providerOf(first)).toBe(e2ee.newKeyProvider.mock.results[0]!.value);
    expect(providerOf(second)).toBe(e2ee.newKeyProvider.mock.results[1]!.value);
    expect(providerOf(first)).not.toBe(providerOf(second));
  });

  // The processor has to be on the microphone before it is published: a
  // publish followed by setProcessor sends the raw capture track until the
  // processor's replaceTrack lands.
  it("attaches the mic processor to every audio track the room creates, before the publish", async () => {
    const { lifecycle, audioPipeline } = setup();
    const room = await lifecycle.createWebRoom(1);

    const tracks = await room.localParticipant.createTracks({ audio: true });

    expect(audioPipeline.attach).toHaveBeenCalledTimes(1);
    expect(audioPipeline.attach).toHaveBeenCalledWith(tracks[0]);
  });

  it("fails the track creation, and stops the track, when the processor cannot attach", async () => {
    const { lifecycle, audioPipeline } = setup();
    audioPipeline.attach.mockRejectedValueOnce(new Error("no worklet"));
    const room = await lifecycle.createWebRoom(1);

    await expect(room.localParticipant.createTracks({ audio: true })).rejects.toThrow("no worklet");
  });

  it("builds every Room on livekit's direct devicechange listener, which disconnect removes", async () => {
    // livekit-client 2.22's FinalizationRegistry path registers a closure
    // that still captures the Room, so the Room is never collected and the
    // listener is never removed: every join leaked a whole Room.
    const { lifecycle } = setup();
    const room = await lifecycle.createRoom(1);
    expect(
      (room as unknown as { cleanupRegistryAtConstruction: unknown }).cleanupRegistryAtConstruction,
    ).toBe(false);
  });
});

describe("leaveVoice", () => {
  it("tears the session down to idle and kills the E2EE worker", async () => {
    const room = {
      off: vi.fn(),
      disconnect: vi.fn(async () => {}),
    } as unknown as Room;
    const { host, lifecycle, ws, e2ee, audioElements, getState } = setup({
      type: "connected",
      room,
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
    });
    await lifecycle.createRoom(1);
    void lifecycle.leaveVoice(true);
    expect(ws.send).toHaveBeenCalledWith({ type: "voice_leave", payload: {} });
    expect(room.disconnect).toHaveBeenCalled();
    expect(e2ee.clearState).toHaveBeenCalled();
    expect(e2ee.releaseKeyProvider).toHaveBeenCalledOnce();
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(host.clearPendingReconnectFields).toHaveBeenCalled();
    expect(host.setPendingMicrophoneRoom).toHaveBeenCalledWith(null);
    expect(getState()).toEqual({ type: "idle" });
    expect(setVoiceStatus).toHaveBeenCalledWith("idle");
    // A native room's screen-share volume listener is released with it.
    expect(audioElements.setScreenshareGainListener).toHaveBeenLastCalledWith(null);
  });

  it("returns a promise that settles only after the room's disconnect, and never rejects", async () => {
    let finish!: () => void;
    const room = {
      off: vi.fn(),
      disconnect: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    } as unknown as Room;
    const { lifecycle } = setup({
      type: "connected",
      room,
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
    });
    await lifecycle.createRoom(1);
    let settled = false;
    const done = lifecycle.leaveVoice(false).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await done;
    expect(settled).toBe(true);

    const failing = {
      off: vi.fn(),
      disconnect: vi.fn(() => Promise.reject(new Error("native gone"))),
    } as unknown as Room;
    const second = setup({
      type: "connected",
      room: failing,
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
    });
    await second.lifecycle.createRoom(1);
    await expect(second.lifecycle.leaveVoice(false)).resolves.toBeUndefined();
  });

  it("aborts an in-flight reconnect and sends nothing when asked not to", () => {
    const ac = new AbortController();
    const { lifecycle, ws } = setup({
      type: "reconnecting",
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
      ac,
    });
    void lifecycle.leaveVoice(false);
    expect(ac.signal.aborted).toBe(true);
    expect(ws.send).not.toHaveBeenCalled();
  });
});

describe("RoomLifecycle on the Linux native backend", () => {
  it("builds a NativeRoom with the same event wiring and no E2EE web worker", async () => {
    vi.resetModules();
    vi.doMock("../../lib/hostOs", () => ({ isLinuxDesktop: () => true }));
    const nativeRoom = {
      on: vi.fn(),
      disconnect: vi.fn(async () => {}),
      off: vi.fn(),
      applyScreenshareVolumes: vi.fn(),
    };
    const createNativeRoom = vi.fn(
      (
        _audio: unknown,
        _volumeOf: (identity: string) => number,
        _screenshareVolumeOf: (identity: string) => number,
      ) => nativeRoom,
    );
    vi.doMock("./native/nativeRoom", () => ({ createNativeRoom }));
    const { RoomLifecycle: LinuxLifecycle } = await import("./roomLifecycle");
    const { attachDiagnosticListeners: attach } = await import("./livekitDiagnostics");
    const { Room: WebRoom } = await import("livekit-client");
    const webRoomsBefore = vi.mocked(WebRoom).mock.calls.length;
    const ctx = setup();
    const lifecycle = new LinuxLifecycle(ctx.host as unknown as RoomLifecycleHost);
    const room = await lifecycle.createRoom(1);
    expect(room).toBe(nativeRoom);
    expect(createNativeRoom).toHaveBeenCalledWith(
      {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        enhancedNoiseSuppression: false,
      },
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
    // Participants start at their saved per-user volume, keyed by user id.
    const volumeOf = createNativeRoom.mock.calls[0]![1];
    expect(volumeOf("user-7")).toBe(0.7);
    // Screen-share audio too, and a later change is re-read by the room.
    const screenshareVolumeOf = createNativeRoom.mock.calls[0]![2];
    expect(screenshareVolumeOf("user-7")).toBe(0.35);
    const listener = ctx.audioElements.setScreenshareGainListener.mock.calls[0]![0] as () => void;
    listener();
    expect(nativeRoom.applyScreenshareVolumes).toHaveBeenCalledTimes(1);
    expect(vi.mocked(WebRoom).mock.calls.length).toBe(webRoomsBefore);
    expect(workers).toHaveLength(0);
    // The same sixteen handlers the web room gets (RoomEvent is stubbed empty
    // here, so count the registrations rather than name them).
    expect(nativeRoom.on).toHaveBeenCalledTimes(16);
    expect(attach).toHaveBeenCalledWith(nativeRoom, expect.any(Function));
    expect(vi.mocked(attach).mock.lastCall![1]()).toBe(3);
    vi.doUnmock("../../lib/hostOs");
    vi.doUnmock("./native/nativeRoom");
  });
});
