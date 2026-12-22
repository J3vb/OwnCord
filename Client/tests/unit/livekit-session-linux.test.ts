// The facade on the Linux native backend. `livekitSession/` (the folder of split tests) is the
// contract for LiveKitSession's state machine against the web Room; this
// file runs the same facade with `isLinuxDesktop()` true, so the joins,
// mute/deafen, teardown and reconnect below are served by the NativeRoom
// adapter over the `NativeVoice` host contract. What it pins:
//   - the room key reaches the native provider before the native connect,
//     as the exact base64 text (and the web key provider is never written);
//   - connect/microphone/disconnect are issued against the native session
//     and released in the facade's own teardown;
//   - a native-reported drop reconnects through the shared reconnect loop;
//   - native resource counts are visible through getSessionDebugInfo;
//   - screen share captures natively through the shared enable/disable
//     path, and a capture the desktop ends stops the share.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as logMock from "../helpers/loggerMock";
import * as mocks from "../helpers/livekitSessionMocks";
import type { NativeVoiceEnvelope } from "../../src/platform/contracts/nativeVoice";

const mockVoiceState = vi.hoisted(() => ({
  localMuted: false,
  localDeafened: false,
  localServerMuted: false,
  localServerDeafened: false,
  localCamera: false,
  localScreenshare: false,
  pttGated: false,
  listenOnly: false,
  inAfkChannel: false,
  currentChannelId: 1 as number | null,
  voiceConfigs: new Map<number, { bitrate: number }>(),
  // The server still holds our membership, so the reconnect loop reuses the
  // token rather than rejoining.
  voiceUsers: { get: () => ({ has: () => true, keys: () => [].values() }) },
}));

vi.mock("../../src/lib/hostOs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/hostOs")>()),
  isLinuxDesktop: () => true,
}));

const webKeyProvider = vi.hoisted(() => ({ setKey: vi.fn() }));
vi.mock("livekit-client", () => ({
  // installLivekitLogging runs when livekitSession loads.
  LogLevel: { warn: 3, error: 4 },
  setLogLevel: vi.fn(),
  setLogExtension: vi.fn(),
  AudioPresets: { musicHighQualityStereo: { maxBitrate: 128_000 } },
  Room: vi.fn(function () {
    throw new Error("the web Room must not be built on Linux");
  }),
  RoomEvent: {
    Connected: "connected",
    TrackSubscribed: "trackSubscribed",
    TrackUnsubscribed: "trackUnsubscribed",
    Disconnected: "disconnected",
    ActiveSpeakersChanged: "activeSpeakersChanged",
    AudioPlaybackStatusChanged: "audioPlaybackStatusChanged",
    EncryptionError: "encryptionError",
    LocalTrackPublished: "localTrackPublished",
    ParticipantPermissionsChanged: "participantPermissionsChanged",
    ParticipantConnected: "participantConnected",
    ParticipantDisconnected: "participantDisconnected",
    Reconnecting: "reconnecting",
    Reconnected: "reconnected",
    SignalReconnecting: "signalReconnecting",
    MediaDevicesError: "mediaDevicesError",
    ConnectionQualityChanged: "connectionQualityChanged",
  },
  Track: {
    sourceToProto: (source: string) => (source === "microphone" ? 2 : 0),
    Source: {
      Microphone: "microphone",
      Camera: "camera",
      ScreenShare: "screen_share",
      ScreenShareAudio: "screen_share_audio",
    },
    Kind: { Audio: "audio", Video: "video" },
  },
  VideoPresets: { h360: {}, h720: {}, h1080: {} },
  ScreenSharePresets: {
    h720fps5: { resolution: { width: 1280, height: 720 } },
    h720fps30: { resolution: { width: 1280, height: 720 } },
    h1080fps30: { resolution: { width: 1920, height: 1080 } },
  },
  VideoPreset: vi.fn(),
  DisconnectReason: { UNKNOWN_REASON: 0, CLIENT_INITIATED: 1 },
  ExternalE2EEKeyProvider: vi.fn(function () {
    return webKeyProvider;
  }),
}));

vi.mock("@stores/voiceListening", () => ({ setListeningTo: vi.fn() }));

vi.mock("@stores/voice.store", () => ({
  voiceStore: {
    getState: vi.fn(() => mockVoiceState),
    get: vi.fn(),
    set: vi.fn(),
    subscribe: vi.fn(),
    subscribeSelector: vi.fn(() => () => {}),
  },
  ...mocks.voiceStoreActionStubs(),
  setPttPollingLive: vi.fn(),
  isPttPollingLive: vi.fn(() => false),
  onPttPollingLiveChange: vi.fn(() => () => {}),
}));

const host = vi.hoisted(() => ({
  commands: [] as Array<[string, unknown[]]>,
  handlers: new Set<(e: NativeVoiceEnvelope) => void>(),
  nextSession: 1,
  connectFails: false,
  /** Holds the next music starts until the test resolves it. */
  musicGate: null as Promise<string> | null,
  /** Whether the host can encode VP9 (Auto's pick for Crisp Text). */
  vp9: false,
  screens: { portal: true, sources: [] } as { portal: boolean; sources: Array<{ id: string }> },
  screenQuality: (): Promise<unknown> =>
    Promise.resolve({ ok: true, sid: "TR_screen2", width: 1920, height: 1080 }),
}));

vi.mock("../../src/platform/desktop", () => ({
  desktop: {
    nativeProxies: {
      setLiveKitServerHost: vi.fn(),
      resolveLiveKitUrl: vi.fn(async (path: string) => `ws://127.0.0.1:7881${path}`),
      stopLiveKitProxy: vi.fn(),
    },
    nativeVoice: {
      // DeviceManager subscribes to the host's device watch on every join.
      watchDevices: () => () => {},
      setRoomKey: (key: string) => {
        host.commands.push(["setRoomKey", [key]]);
        return Promise.resolve();
      },
      clearRoomKey: () => {
        host.commands.push(["clearRoomKey", []]);
        return Promise.resolve();
      },
      connect: (...args: unknown[]) => {
        host.commands.push(["connect", args]);
        if (host.connectFails) return Promise.reject(new Error("native connect failed"));
        return Promise.resolve({ session: host.nextSession++, identity: "user-1" });
      },
      disconnect: (session: number) => {
        host.commands.push(["disconnect", [session]]);
        return Promise.resolve({ rooms: 0, localTracks: 0, captureStreams: 0, threads: 40 });
      },
      setMicrophone: (...args: unknown[]) => {
        host.commands.push(["setMicrophone", args]);
        return Promise.resolve();
      },
      setPttGated: (...args: unknown[]) => {
        host.commands.push(["setPttGated", args]);
        return Promise.resolve();
      },
      setVoiceGate: (...args: unknown[]) => {
        host.commands.push(["setVoiceGate", args]);
        return Promise.resolve();
      },
      setSubscribed: (...args: unknown[]) => {
        host.commands.push(["setSubscribed", args]);
        return Promise.resolve();
      },
      setVideoView: (...args: unknown[]) => {
        host.commands.push(["setVideoView", args]);
        return Promise.resolve();
      },
      setVolume: (...args: unknown[]) => {
        host.commands.push(["setVolume", args]);
        return Promise.resolve();
      },
      setScreenshareVolume: (...args: unknown[]) => {
        host.commands.push(["setScreenshareVolume", args]);
        return Promise.resolve();
      },
      setMusicVolume: (...args: unknown[]) => {
        host.commands.push(["setMusicVolume", args]);
        return Promise.resolve();
      },
      startMusic: (...args: unknown[]) => {
        host.commands.push(["startMusic", args]);
        return host.musicGate ?? Promise.resolve("sid");
      },
      stopMusic: (...args: unknown[]) => {
        host.commands.push(["stopMusic", args]);
        return Promise.resolve();
      },
      setDevice: (...args: unknown[]) => {
        host.commands.push(["setDevice", args]);
        return Promise.resolve();
      },
      videoCodecs: () =>
        Promise.resolve({
          h264: false,
          h264Hardware: false,
          vp9: host.vp9,
          decode: ["vp8", "vp9"],
        }),
      screenSources: () => {
        host.commands.push(["screenSources", []]);
        return Promise.resolve(host.screens);
      },
      startScreen: (...args: unknown[]) => {
        host.commands.push(["startScreen", args]);
        return Promise.resolve({ capture: 3, width: 1920, height: 1080 });
      },
      publishScreen: (...args: unknown[]) => {
        host.commands.push(["publishScreen", args]);
        return Promise.resolve("TR_screen");
      },
      setScreenQuality: (...args: unknown[]) => {
        host.commands.push(["setScreenQuality", args]);
        return host.screenQuality();
      },
      stopScreen: (...args: unknown[]) => {
        host.commands.push(["stopScreen", args]);
        return Promise.resolve();
      },
      debugInfo: () => {
        host.commands.push(["debugInfo", []]);
        return Promise.resolve({ rooms: 1, localTracks: 1, captureStreams: 1, threads: 41 });
      },
      onEvent: (handler: (e: NativeVoiceEnvelope) => void) => {
        host.handlers.add(handler);
        return () => host.handlers.delete(handler);
      },
    },
  },
}));

// jsdom has no WebGL or canvas capture: the preview renderer is a stub whose
// track raises events like a real one.
vi.mock("../../src/features/voice/native/videoRenderer", () => ({
  NativeVideoRenderer: class {
    readonly mediaStreamTrack = Object.assign(new EventTarget(), {
      readyState: "live",
      stop() {
        this.readyState = "ended";
      },
    });
    constructor(readonly url: string) {}
    dispose() {}
  },
}));

const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@lib/prefs/preferences", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lib/prefs/preferences")>()),
  loadPref: (key: string, defaultVal: unknown) => (prefs.has(key) ? prefs.get(key) : defaultVal),
  savePref: (key: string, value: unknown) => prefs.set(key, value),
}));
vi.mock("@lib/logger", () => logMock.loggerMock());
vi.mock("@lib/voice/noiseSuppression", () => ({ createRNNoiseProcessor: vi.fn() }));
vi.mock("@lib/net/e2eeCrypto", () => ({
  generateECDHKeyPair: vi.fn(async () => ({ publicKey: {}, privateKey: {} })),
  exportPublicKey: vi.fn(async () => "bW9ja2VwaGVtZXJhbA=="),
  importPublicKey: vi.fn(async () => ({})),
  generateRoomKey: vi.fn(() => new Uint8Array(32)),
  roomKeyToBase64: vi.fn(() => "mock-room-key-base64"),
  wrapRoomKey: vi.fn(async () => ({ encryptedKey: "enc", iv: "iv" })),
  unwrapRoomKey: vi.fn(async () => ({ roomKey: new Uint8Array(32), epoch: 0 })),
  signEphemeralKey: vi.fn(async () => "sig"),
  verifyEphemeralKeySignature: vi.fn(async () => true),
  importIdentityPublicKey: vi.fn(async () => ({})),
  computeKeyFingerprint: vi.fn(async () => "AB12"),
  computeRawKeyFingerprint: vi.fn(async () => "5E55"),
}));
vi.mock("../../src/features/connection/identity", () => ({
  getOrCreateIdentityKeyPair: vi.fn(async () => ({ publicKey: {}, privateKey: {} })),
  getIdentityPin: vi.fn(async () => ({ status: "unpinned" })),
  storeIdentityPin: vi.fn(async () => true),
}));
globalThis.Worker = vi.fn(function () {
  throw new Error("no E2EE web worker on Linux");
}) as unknown as typeof Worker;

import { LiveKitSession } from "../../src/features/voice/livekitSession";
import { vadThreshold } from "../../src/lib/voice/gateScale";
import { setVoiceStatus, setListenOnly } from "@stores/voice.store";
import { channelsStore } from "@stores/channels.store";
import { authStore } from "@stores/auth.store";
import { nativeCounters } from "../../src/features/voice/native/counters";
import { initToast, teardownToast } from "@lib/ui/toast";
import type { ToastContainer } from "@lib/ui/toastContainer";
import { setScreenSourcePicker } from "../../src/features/voice/native/screenPickerSlot";
import { resetNativeVideoCodecsForTest } from "../../src/features/voice/native/videoCodecs";
import { showScreenSharePicker } from "../../src/features/voice/ScreenSharePicker";

const names = () => host.commands.map(([n]) => n);
const emit = (envelope: NativeVoiceEnvelope) => {
  for (const h of host.handlers) h(envelope);
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** Confirm the share dialog, as the user does before anything is captured. */
const pressGoLive = async () => {
  const goLive = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="screen-share-go-live"]');
  await vi.waitFor(() => expect(goLive()).not.toBeNull());
  goLive()!.click();
};

describe("LiveKitSession on the Linux native backend", () => {
  let session: LiveKitSession;
  beforeEach(() => {
    vi.clearAllMocks();
    // Voice needs a signed-in user: the identity key that signs the announce is
    // scoped by host and user, and an unsigned announce is never sent.
    authStore.setState((prev) => ({
      ...prev,
      user: { id: 1, username: "me", avatar: null, role: "member", role_ids: [] },
      isAuthenticated: true,
    }));
    host.commands.length = 0;
    host.handlers.clear();
    host.nextSession = 1;
    host.connectFails = false;
    host.musicGate = null;
    host.screens = { portal: true, sources: [] };
    host.vp9 = false;
    resetNativeVideoCodecsForTest();
    prefs.clear();
    mockVoiceState.localMuted = false;
    mockVoiceState.localDeafened = false;
    mockVoiceState.currentChannelId = 1;
    mockVoiceState.inAfkChannel = false;
    nativeCounters.openRooms = 0;
    nativeCounters.listeners = 0;
    nativeCounters.rust = null;
    session = new LiveKitSession();
    // The reconnect loop only retries into a channel that still exists, over a
    // chat socket that is not closed for good.
    channelsStore.setState((prev) => ({
      ...prev,
      channels: new Map([[1, { id: 1, type: "voice" } as never]]),
    }));
    session.setWsClient({
      send: vi.fn(),
      on: vi.fn(),
      getState: () => "connected",
      ping: async () => {},
    } as never);
    session.setServerHost("chat.example");
    // MainPage registers the screen-share dialog through the layer slot
    // (ARCH-06); mirror that here so the native share path reaches the real
    // dialog. The UI is a separate layer, so this test does not mount it.
    setScreenSourcePicker((request) => showScreenSharePicker(request));
  });
  afterEach(() => {
    setScreenSourcePicker(null);
    session.cleanupAll();
  });

  it("installs the room key natively before connecting, then publishes the mic", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    // The push-to-talk gate is set before the capture opens behind it.
    expect(names()).toEqual([
      "setRoomKey",
      "connect",
      "setPttGated",
      "setVoiceGate",
      "setMicrophone",
    ]);
    expect(host.commands[0]).toEqual(["setRoomKey", ["mock-room-key-base64"]]);
    expect(host.commands[1]).toEqual([
      "connect",
      [
        "ws://127.0.0.1:7881/livekit",
        "tok",
        {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          enhancedNoiseSuppression: false,
        },
      ],
    ]);
    expect(host.commands[2]).toEqual(["setPttGated", [1, false]]);
    // The gate (automatic sensitivity, the default) also asks RNNoise's verdict.
    expect(host.commands[3]).toEqual(["setVoiceGate", [1, 0.05, false, true]]);
    expect(host.commands[4]).toEqual(["setMicrophone", [1, true]]);
    expect(webKeyProvider.setKey).not.toHaveBeenCalled();
    expect(setVoiceStatus).toHaveBeenLastCalledWith("connected");
    expect(setListenOnly).toHaveBeenCalledWith(false);
    expect(session.getSessionDebugInfo()).toMatchObject({
      hasRoom: true,
      native: { openRooms: 1, listeners: 1, rust: null },
    });
    // The read requested a live snapshot from the backend; the next read has it.
    await flush();
    expect(session.getSessionDebugInfo()).toMatchObject({
      native: { rust: { rooms: 1, localTracks: 1, threads: 41 } },
    });
  });

  it("a sensitivity set by hand also asks RNNoise's verdict", async () => {
    prefs.set("autoInputSensitivity", false);
    prefs.set("voiceSensitivity", 40);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const gate = host.commands.find(([name]) => name === "setVoiceGate");
    expect(gate).toEqual(["setVoiceGate", [1, vadThreshold(40), false, true]]);
  });

  it("publishes no microphone when joining the AFK channel and keeps the session up", async () => {
    mockVoiceState.inAfkChannel = true;
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    // The capture is never switched on (only the disable the facade always
    // issues), and the join still completes.
    expect(host.commands.filter(([n]) => n === "setMicrophone")).not.toContainEqual([
      "setMicrophone",
      [1, true],
    ]);
    expect(names()).not.toContain("disconnect");
    expect(setVoiceStatus).toHaveBeenLastCalledWith("connected");
    expect(setListenOnly).not.toHaveBeenCalledWith(true);
  });

  it("honours the saved input and output devices at join through the native session", async () => {
    prefs.set("audioInputDevice", "guid-mic");
    prefs.set("audioOutputDevice", "guid-spk");
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    expect(host.commands.filter(([n]) => n === "setDevice")).toEqual([
      ["setDevice", [1, "audioinput", "guid-mic"]],
      ["setDevice", [1, "audiooutput", "guid-spk"]],
    ]);
    expect(setVoiceStatus).toHaveBeenLastCalledWith("connected");
  });

  it("joins listen-only when the native microphone is unavailable", async () => {
    const onError = vi.fn();
    session.setOnError(onError);
    const mic = vi.fn(() => Promise.reject(new Error("no audio device module")));
    host.commands.length = 0;
    const { desktop } = await import("../../src/platform/desktop");
    const real = desktop.nativeVoice.setMicrophone;
    desktop.nativeVoice.setMicrophone = mic;
    try {
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    } finally {
      desktop.nativeVoice.setMicrophone = real;
    }
    expect(setListenOnly).toHaveBeenCalledWith(true);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/listen-only/));
    expect(setVoiceStatus).toHaveBeenLastCalledWith("connected");
  });

  it("mute and deafen go to the native session", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    emit({
      session: 1,
      event: {
        type: "trackPublished",
        identity: "user-2",
        track: { sid: "TR_a", kind: "audio", source: "microphone", muted: false, encrypted: true },
      },
    });
    host.commands.length = 0;
    session.setMuted(true);
    await flush();
    expect(host.commands).toEqual([["setMicrophone", [1, false]]]);
    host.commands.length = 0;
    mockVoiceState.localMuted = true;
    mockVoiceState.localDeafened = true;
    session.setDeafened(true);
    await flush();
    // Deafen silences stream audio, unsubscribes remote voice audio and
    // re-asserts the mic mute, as on the web path.
    expect(host.commands).toEqual([
      ["setScreenshareVolume", [1, "user-2", 0]],
      ["setMusicVolume", [1, "user-2", 0]],
      ["setSubscribed", [1, "user-2", "TR_a", false]],
      ["setMicrophone", [1, false]],
    ]);
  });

  it("a voice track published after deafen stays unsubscribed", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    mockVoiceState.localMuted = true;
    mockVoiceState.localDeafened = true;
    session.setDeafened(true);
    await flush();
    host.commands.length = 0;
    emit({ session: 1, event: { type: "participantConnected", identity: "user-3" } });
    emit({
      session: 1,
      event: {
        type: "trackPublished",
        identity: "user-3",
        track: { sid: "TR_b", kind: "audio", source: "microphone", muted: false, encrypted: true },
      },
    });
    await flush();
    // A participant who joins while deafened starts with stream audio silent.
    expect(host.commands).toEqual([
      ["setVolume", [1, "user-3", 1]],
      ["setScreenshareVolume", [1, "user-3", 0]],
      ["setMusicVolume", [1, "user-3", 0]],
      ["setSubscribed", [1, "user-3", "TR_b", false]],
    ]);
  });

  it("per-user and output volume reach the native playout mixer", async () => {
    prefs.set("userVolume_3", 50);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    session.listenToMusic(4);
    host.commands.length = 0;
    // A participant starts at their saved volume: the web path applies it on
    // the audio TrackSubscribed, which the native room never raises. Music
    // plays only for the sharer listened to (user 4), at 0 for the rest.
    emit({ session: 1, event: { type: "participantConnected", identity: "user-3" } });
    emit({ session: 1, event: { type: "participantConnected", identity: "user-4" } });
    expect(host.commands).toEqual([
      ["setVolume", [1, "user-3", 0.5]],
      ["setScreenshareVolume", [1, "user-3", 1]],
      ["setMusicVolume", [1, "user-3", 0]],
      ["setVolume", [1, "user-4", 1]],
      ["setScreenshareVolume", [1, "user-4", 1]],
      ["setMusicVolume", [1, "user-4", 1]],
    ]);
    host.commands.length = 0;
    // The volume menu, then the master output volume scaling everyone.
    // The native mixer takes gains above 1, so 150% reaches it as 1.5.
    session.setUserVolume(4, 150);
    session.setOutputVolume(50);
    expect(host.commands.filter(([n]) => n === "setVolume")).toEqual([
      ["setVolume", [1, "user-4", 1.5]],
      ["setVolume", [1, "user-3", 0.25]],
      ["setVolume", [1, "user-4", 0.75]],
    ]);
  });

  it("a local Mute sends 0 to the native mixer and unmute restores the saved volume", async () => {
    prefs.set("userVolume_3", 150);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    emit({ session: 1, event: { type: "participantConnected", identity: "user-3" } });
    host.commands.length = 0;
    session.setUserLocalMute(3, true);
    session.setUserLocalMute(3, false);
    expect(host.commands.filter(([n]) => n === "setVolume")).toEqual([
      ["setVolume", [1, "user-3", 0]],
      ["setVolume", [1, "user-3", 1.5]],
    ]);
  });

  it("screen-share audio follows the tile's volume and mute and the output volume", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    emit({ session: 1, event: { type: "participantConnected", identity: "user-3" } });
    host.commands.length = 0;
    const sent = () => host.commands.filter(([n]) => n === "setScreenshareVolume");
    // Per-user stream volume x master output, clamped to 0-1 (stream audio stays at most 100%); muted is 0.
    session.setScreenshareAudioVolume(3, 0.8);
    session.setOutputVolume(50);
    session.muteScreenshareAudio(3, true);
    session.muteScreenshareAudio(3, false);
    session.setOutputVolume(200);
    expect(sent()).toEqual([
      ["setScreenshareVolume", [1, "user-3", 0.8]],
      ["setScreenshareVolume", [1, "user-3", 0.4]],
      ["setScreenshareVolume", [1, "user-3", 0]],
      ["setScreenshareVolume", [1, "user-3", 0.4]],
      ["setScreenshareVolume", [1, "user-3", 1]],
    ]);
  });

  it("leaveVoice closes the native session and forgets the native key", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    host.commands.length = 0;
    session.leaveVoice(false);
    await flush();
    expect(names()).toEqual(["disconnect", "clearRoomKey"]);
    expect(host.commands[0]).toEqual(["disconnect", [1]]);
    expect(host.handlers.size).toBe(0);
    expect(session.getSessionDebugInfo()).toMatchObject({
      hasRoom: false,
      native: { openRooms: 0, listeners: 0, rust: { threads: 40 } },
    });
  });

  it("a native drop reconnects through the shared loop onto a new native session", async () => {
    vi.useFakeTimers();
    try {
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
      host.commands.length = 0;
      emit({ session: 1, event: { type: "disconnected", reason: "ServerShutdown" } });
      // The reconnect loop backs off with timers; the token refresh timer is
      // periodic, so advance in steps rather than draining every timer.
      for (let i = 0; i < 30 && !names().includes("setMicrophone"); i++) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(names()).toEqual([
        "disconnect",
        "setRoomKey",
        "connect",
        "setPttGated",
        "setVoiceGate",
        "setMicrophone",
      ]);
      expect(host.commands[0]).toEqual(["disconnect", [1]]);
      expect(host.commands[5]).toEqual(["setMicrophone", [2, true]]);
      expect(setVoiceStatus).toHaveBeenLastCalledWith("connected");
      // The old session's subscription is gone; only the new room listens.
      expect(host.handlers.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a share running when the connection drops", () => {
    const toasts = { show: vi.fn(() => () => {}) };
    beforeEach(() => {
      vi.useFakeTimers();
      toasts.show.mockClear();
      initToast(toasts as unknown as ToastContainer);
      session.setWsClient({
        send: vi.fn(() => "req-1"),
        on: vi.fn(),
        getState: () => "connected",
        ping: async () => {},
      } as never);
    });
    afterEach(() => {
      teardownToast();
      vi.useRealTimers();
    });

    const picker = vi.fn();
    async function shareThenDrop(
      source: string,
      beforeDrop: () => Promise<void> = async () => {},
    ): Promise<void> {
      picker.mockReset().mockResolvedValue({ source, quality: "medium", fps: 30 });
      setScreenSourcePicker(picker);
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
      await session.enableScreenshare();
      mockVoiceState.localScreenshare = true;
      await beforeDrop();
      host.commands.length = 0;
      emit({ session: 1, event: { type: "disconnected", reason: "ServerShutdown" } });
      mockVoiceState.localScreenshare = false;
      for (let i = 0; i < 30 && !names().includes("setMicrophone"); i++) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      await flush();
    }

    it("shares the same window again when the host still lists it", async () => {
      host.screens = { portal: false, sources: [{ id: "window:81" }] };
      await shareThenDrop("window:81");
      await vi.advanceTimersByTimeAsync(0);
      await flush();

      // The dialog was shown for the first share only.
      expect(picker).toHaveBeenCalledOnce();
      expect(host.commands).toContainEqual([
        "startScreen",
        [2, "window:81", { fps: 30, maxWidth: 1280, maxHeight: 720 }],
      ]);
      expect(toasts.show).not.toHaveBeenCalled();
    });

    it("shares again in the stream mode set on the card, not the saved one", async () => {
      host.screens = { portal: false, sources: [{ id: "window:81" }] };
      await shareThenDrop("window:81", async () => {
        await session.setScreenshareMode("motion");
        await session.setScreenshareQuality("high");
      });
      await vi.advanceTimersByTimeAsync(0);
      await flush();

      expect(host.commands).toContainEqual([
        "startScreen",
        [2, "window:81", { fps: 60, maxWidth: 1920, maxHeight: 1080 }],
      ]);
      expect(host.commands.find(([name]) => name === "publishScreen")?.[1][2]).toMatchObject({
        maxBitrate: 9_000_000,
        degradationPreference: "maintain-framerate",
      });
    });

    it("offers Share again on Wayland, where only the portal can pick", async () => {
      await shareThenDrop("portal");

      expect(names()).not.toContain("startScreen");
      expect(toasts.show).toHaveBeenCalledWith(
        "Your screen share stopped when the connection dropped",
        "warning",
        Infinity,
        expect.objectContaining({ label: "Share again" }),
      );
    });
  });

  describe("a music share running when the connection drops", () => {
    const toasts = { show: vi.fn(() => () => {}) };
    const wsSend = vi.fn((_message: { type: string }) => "req-1");
    const startedFor = () => host.commands.filter(([n]) => n === "startMusic");

    beforeEach(() => {
      vi.useFakeTimers();
      toasts.show.mockClear();
      wsSend.mockClear();
      initToast(toasts as unknown as ToastContainer);
      session.setWsClient({
        send: wsSend,
        on: vi.fn(),
        getState: () => "connected",
        ping: async () => {},
      } as never);
    });
    afterEach(() => {
      teardownToast();
      vi.useRealTimers();
      mockVoiceState.voiceUsers = { get: () => ({ has: () => true, keys: () => [].values() }) };
    });

    /** Run the reconnect loop until it has dialled `session` onto a new room. */
    async function untilReconnected(): Promise<void> {
      for (let i = 0; i < 30 && !names().includes("setMicrophone"); i++) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      await flush();
    }

    async function shareThenDrop(): Promise<void> {
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
      expect(await session.startMusic("app-1")).toBe("started");
      expect(startedFor()).toEqual([["startMusic", [1, "app-1"]]]);
      host.commands.length = 0;
      emit({ session: 1, event: { type: "disconnected", reason: "ServerShutdown" } });
    }

    it("shares the same app again once the reconnect lands, without a notice", async () => {
      await shareThenDrop();
      await untilReconnected();
      expect(startedFor()).toEqual([["startMusic", [2, "app-1"]]]);
      expect(toasts.show).not.toHaveBeenCalled();
    });

    it("says so when the app can no longer be shared", async () => {
      await shareThenDrop();
      host.musicGate = Promise.reject(new Error("gone"));
      host.musicGate.catch(() => undefined);
      await untilReconnected();
      expect(toasts.show).toHaveBeenCalledWith(
        "Music sharing stopped when the connection dropped",
        "warning",
        undefined,
      );
    });

    it("keeps the app through a rejoin the server forced", async () => {
      await shareThenDrop();
      // The server dropped our membership: the loop joins afresh.
      mockVoiceState.voiceUsers = {
        get: () => ({ has: () => false, keys: () => [].values() }),
      } as never;
      await vi.advanceTimersByTimeAsync(1000);
      for (
        let i = 0;
        i < 30 && !wsSend.mock.calls.some(([m]) => (m as { type: string }).type === "voice_join");
        i++
      ) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      host.commands.length = 0;
      mockVoiceState.voiceUsers = { get: () => ({ has: () => true, keys: () => [].values() }) };
      await session.handleVoiceToken("tok2", "/livekit", 1, undefined, true);
      await flush();
      expect(startedFor()).toEqual([["startMusic", [2, "app-1"]]]);
    });

    it("keeps the app when the connection drops again while it is being shared again", async () => {
      await shareThenDrop();
      let finish: (sid: string) => void = () => undefined;
      host.musicGate = new Promise<string>((resolve) => {
        finish = resolve;
      });
      await untilReconnected();
      expect(startedFor()).toEqual([["startMusic", [2, "app-1"]]]);
      // The second drop lands while the host has not answered the restore.
      host.commands.length = 0;
      emit({ session: 2, event: { type: "disconnected", reason: "ServerShutdown" } });
      host.musicGate = null;
      await untilReconnected();
      finish("sid");
      await flush();
      expect(startedFor()).toEqual([["startMusic", [3, "app-1"]]]);
    });

    it("forgets the app when the user leaves", async () => {
      await shareThenDrop();
      await session.leaveVoice(false);
      await untilReconnected();
      expect(startedFor()).toEqual([]);
    });
  });

  it("a superseding join tears down only its own native session", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    host.commands.length = 0;
    mockVoiceState.currentChannelId = 2;
    await session.handleVoiceToken("tok2", "/livekit", 2, undefined, true);
    expect(names()).toEqual([
      "disconnect",
      "clearRoomKey",
      "setRoomKey",
      "connect",
      "setPttGated",
      "setVoiceGate",
      "setMicrophone",
    ]);
    expect(host.commands[0]).toEqual(["disconnect", [1]]);
    expect(host.commands[6]).toEqual(["setMicrophone", [2, true]]);
  });

  it("screen share captures natively and stops when the desktop ends it", async () => {
    const ws = { send: vi.fn(() => "req-1"), on: vi.fn() };
    session.setWsClient(ws as never);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    host.commands.length = 0;
    const sharing = session.enableScreenshare();
    await pressGoLive();
    await sharing;
    // Wayland here: the portal picks, so no source list is shown.
    expect(host.commands).toEqual([
      ["screenSources", []],
      // The default (high in Crisp Desktop) share: 3 Mbps at 30 fps as one layer
      // (the backup copy is off by default), its capture held to 1080p.
      ["startScreen", [1, "portal", { fps: 30, maxWidth: 1920, maxHeight: 1080 }]],
      [
        "publishScreen",
        [
          1,
          3,
          {
            width: 1920,
            height: 1080,
            maxBitrate: 3_000_000,
            maxFramerate: 30,
            simulcast: false,
            degradationPreference: "maintain-resolution",
            codec: "vp8",
          },
        ],
      ],
    ]);
    expect(ws.send).toHaveBeenLastCalledWith({
      type: "voice_screenshare",
      payload: { enabled: true },
    });
    expect(nativeCounters.screenTracks).toBe(1);

    host.commands.length = 0;
    // The user stops sharing from the desktop's indicator.
    emit({ session: 1, event: { type: "screenCaptureEnded", capture: 3 } });
    await flush();
    expect(host.commands).toEqual([["stopScreen", [1, 3]]]);
    expect(ws.send).toHaveBeenLastCalledWith({
      type: "voice_screenshare",
      payload: { enabled: false },
    });
    expect(nativeCounters.screenTracks).toBe(0);
  });

  it("a Linux share changes quality live as one layer by default", async () => {
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const sharing = session.enableScreenshare();
    await pressGoLive();
    await sharing;
    host.commands.length = 0;

    await session.setScreenshareQuality("medium");

    expect(host.commands[0]?.[0]).toBe("setScreenQuality");
    expect(host.commands[0]?.[1][3]).toMatchObject({
      maxBitrate: 1_800_000,
      simulcast: false,
      degradationPreference: "maintain-resolution",
    });
  });

  it.each([
    ["detail", "motion", 9_000_000, "maintain-framerate"],
    ["motion", "detail", 3_000_000, "maintain-resolution"],
  ] as const)(
    "a Linux quality change keeps the share's mode (saved %s, share %s)",
    async (saved, shared, maxBitrate, degradationPreference) => {
      prefs.set("screenShareMode", saved);
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
      const sharing = session.enableScreenshare();
      await pressGoLive();
      await sharing;
      await session.setScreenshareMode(shared);
      await session.setScreenshareQuality("medium");
      host.commands.length = 0;

      await session.setScreenshareQuality("high");

      const change = host.commands.find(([name]) => name === "setScreenQuality");
      expect(change?.[1][3]).toMatchObject({ maxBitrate, degradationPreference });
    },
  );

  it.each([
    ["detail", "motion", "vp8", 9_000_000],
    ["motion", "detail", "vp9", 4_050_000],
  ] as const)(
    "a Linux share runs in the mode picked in the dialog (saved %s, picked %s)",
    async (saved, mode, codec, maxBitrate) => {
      prefs.set("screenShareMode", saved);
      host.vp9 = true;
      setScreenSourcePicker(() =>
        Promise.resolve({ source: "portal", quality: "medium", fps: 60, mode }),
      );
      await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
      await session.enableScreenshare();
      const published = host.commands.find(([name]) => name === "publishScreen");
      expect(published?.[1][2]).toMatchObject({ codec });

      await session.setScreenshareQuality("high");

      const change = host.commands.find(([name]) => name === "setScreenQuality");
      expect(change?.[1][3]).toMatchObject({ codec, maxBitrate });
    },
  );

  it("a Linux share shows its picked quality and changes it live through the host", async () => {
    prefs.set("screenShareQuality", "medium");
    prefs.set("screenShareBackupLayer", true);
    const ws = { send: vi.fn(() => "req-1"), on: vi.fn() };
    session.setWsClient(ws as never);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const sharing = session.enableScreenshare();
    await pressGoLive();
    await sharing;
    // The stream card's Quality select reads this: the dialog's pick (medium), not nothing.
    expect(session.getScreenshareQuality()).toBe("medium");
    expect(session.canChangeScreenshareSource()).toBe(true);
    host.commands.length = 0;
    const announced = ws.send.mock.calls.length;

    await session.setScreenshareQuality("high");

    expect(host.commands).toEqual([
      [
        "setScreenQuality",
        [
          1,
          3,
          { fps: 30, maxWidth: 1920, maxHeight: 1080 },
          {
            width: 1920,
            height: 1080,
            maxBitrate: 3_000_000,
            maxFramerate: 30,
            simulcast: true,
            degradationPreference: "maintain-resolution",
            codec: "vp8",
          },
        ],
      ],
    ]);
    expect(session.getScreenshareQuality()).toBe("high");
    // The server hears nothing: the share carries on under the same flag.
    expect(ws.send).toHaveBeenCalledTimes(announced);
  });

  it("a refused Linux quality change leaves the quality and the share", async () => {
    const onError = vi.fn();
    session.setOnError(onError);
    const ws = { send: vi.fn(() => "req-1"), on: vi.fn() };
    session.setWsClient(ws as never);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const sharing = session.enableScreenshare();
    await pressGoLive();
    await sharing;
    const announced = ws.send.mock.calls.length;
    host.screenQuality = () =>
      Promise.resolve({ ok: false, stage: "refused", message: "a source change is pending" });
    try {
      await session.setScreenshareQuality("medium");
    } finally {
      host.screenQuality = () =>
        Promise.resolve({ ok: true, sid: "TR_screen2", width: 1280, height: 720 });
    }

    expect(session.getScreenshareQuality()).toBe("high");
    expect(onError).toHaveBeenCalledWith("Couldn't change the stream quality");
    expect(nativeCounters.screenTracks).toBe(1);
    expect(ws.send).toHaveBeenCalledTimes(announced);
  });

  it("a portal that never started shows a soft notice, not a refused share", async () => {
    const onError = vi.fn();
    session.setOnError(onError);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const { desktop } = await import("../../src/platform/desktop");
    const real = desktop.nativeVoice.startScreen;
    desktop.nativeVoice.startScreen = () => Promise.reject("screen capture portal did not start");
    const toasts = { show: vi.fn() };
    initToast(toasts as unknown as ToastContainer);
    try {
      const sharing = session.enableScreenshare();
      await pressGoLive();
      await sharing;
    } finally {
      desktop.nativeVoice.startScreen = real;
      teardownToast();
    }
    // The portal cannot say whether the user cancelled, so neither silence
    // nor a red "permission denied": an info notice covering both.
    expect(onError).not.toHaveBeenCalled();
    expect(toasts.show).toHaveBeenCalledWith(
      "Screen share didn't start. If you didn't cancel it, check your desktop's screen-sharing permission.",
      "info",
      undefined,
    );
    expect(names()).not.toContain("publishScreen");
    expect(nativeCounters.screenTracks).toBe(0);
  });

  it("a Linux capture that fails before its first frame is reported, not silent", async () => {
    const onError = vi.fn();
    session.setOnError(onError);
    await session.handleVoiceToken("tok", "/livekit", 1, undefined, true);
    const { desktop } = await import("../../src/platform/desktop");
    const real = desktop.nativeVoice.startScreen;
    desktop.nativeVoice.startScreen = () =>
      Promise.reject("screen capture produced no frame in time");
    try {
      const sharing = session.enableScreenshare();
      await pressGoLive();
      await sharing;
    } finally {
      desktop.nativeVoice.startScreen = real;
    }
    expect(onError).toHaveBeenCalledWith("Failed to start screen sharing");
    expect(names()).not.toContain("publishScreen");
    expect(nativeCounters.screenTracks).toBe(0);
  });

  it("a failed native connect leaves voice cleanly", async () => {
    host.connectFails = true;
    const onError = vi.fn();
    session.setOnError(onError);
    vi.useFakeTimers();
    try {
      // The connect retries back off with timers; step through them.
      let settled = false;
      const join = session.handleVoiceToken("tok", "/livekit", 1, undefined, true).finally(() => {
        settled = true;
      });
      for (let i = 0; i < 30 && !settled; i++) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      await join;
    } finally {
      vi.useRealTimers();
    }
    expect(names().filter((n) => n === "connect")).toHaveLength(3);
    expect(names()).not.toContain("disconnect");
    expect(onError).toHaveBeenCalledWith("Failed to join voice — connection error");
    expect(session.getRoom()).toBeNull();
    expect(nativeCounters).toMatchObject({ openRooms: 0, listeners: 0 });
  });
});
