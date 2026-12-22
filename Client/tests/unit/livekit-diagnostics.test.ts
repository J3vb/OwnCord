/**
 * Tests for src/features/voice/livekitDiagnostics.ts (was 30.4% statements, no test file).
 *
 * This module is what an operator reads when a voice call fails to connect, so
 * a diagnostic that silently returns nothing — or worse, throws while poking at
 * LiveKit's private `engine` field — makes a hard bug harder. Every function
 * here reaches through `room as unknown as Record<string, unknown>` into
 * internals that can disappear on a LiveKit upgrade, so the defensive paths
 * matter more than the happy path.
 */

import { describe, expect, it, vi } from "vitest";
import { LogLevel, LoggerNames, RoomEvent, getLogger, setLogLevel } from "livekit-client";
import { addLogListener, type LogEntry } from "@lib/logger";
import { attachRecorder } from "@lib/diagnostics/eventSink";
import type { Room } from "livekit-client";

import {
  attachDiagnosticListeners,
  installLivekitLogging,
  buildSessionDebugInfo,
  getIceConnectionState,
  logIceConnectionInfo,
} from "../../src/features/voice/livekitDiagnostics";
import type { SessionDebugDeps } from "../../src/features/voice/livekitDiagnostics";
import type { AudioPipeline } from "@lib/voice/audioPipeline";
import type { AudioElements } from "../../src/features/voice/audioElements";
import { expectConsole } from "../helpers/console";
import { captureLogs } from "../helpers/log-capture";

// ── fakes ──────────────────────────────────────────────────────────────────

/** A Room stub that records `on` registrations so they can be fired by name. */
function fakeRoom(extra: Record<string, unknown> = {}): {
  room: Room;
  handlers: Map<string, (...args: unknown[]) => void>;
} {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const room = {
    on(event: string, cb: (...args: unknown[]) => void) {
      handlers.set(event, cb);
      return this;
    },
    ...extra,
  } as unknown as Room;
  return { room, handlers };
}

/**
 * A fake PCTransport exposing only the public getters livekitDiagnostics
 * reads (OC-0437) — not a raw RTCPeerConnection. livekit-client 2.x's
 * PCTransport keeps its RTCPeerConnection behind a private `_pc`/`pc`, so the
 * module (and this fixture) go through `getICEConnectionState()` /
 * `getConnectionState()` / `getSignallingState()` / `getStats()` instead.
 */
function fakeTransport(
  over: {
    iceConnectionState?: RTCIceConnectionState;
    connectionState?: RTCPeerConnectionState;
    signalingState?: RTCSignalingState;
    getStats?: () => Promise<RTCStatsReport> | undefined;
  } = {},
): {
  getICEConnectionState: () => RTCIceConnectionState;
  getConnectionState: () => RTCPeerConnectionState;
  getSignallingState: () => RTCSignalingState;
  getStats: () => Promise<RTCStatsReport> | undefined;
} {
  return {
    getICEConnectionState: () => over.iceConnectionState ?? "connected",
    getConnectionState: () => over.connectionState ?? "connected",
    getSignallingState: () => over.signalingState ?? "stable",
    getStats: over.getStats ?? vi.fn().mockResolvedValue(new Map()),
  };
}

/**
 * Builds an engine object shaped the way a real LiveKit 2.x Room has it:
 * engine.pcManager.{subscriber,publisher} (PCTransportManager), not
 * engine.{subscriber,publisher} directly (OC-0437).
 */
function withEngine(
  subscriberTransport?: ReturnType<typeof fakeTransport>,
  publisherTransport?: ReturnType<typeof fakeTransport>,
): Room {
  return {
    engine: {
      pcManager: {
        ...(subscriberTransport !== undefined ? { subscriber: subscriberTransport } : {}),
        ...(publisherTransport !== undefined ? { publisher: publisherTransport } : {}),
      },
    },
  } as unknown as Room;
}

function fakePipeline(over: Partial<AudioPipeline> = {}): AudioPipeline {
  return {
    isActive: true,
    gainValue: 1,
    ctxState: "running",
    isVadGated: false,
    inputGain: 1,
    ...over,
  } as unknown as AudioPipeline;
}

function fakeElements(effectiveVolume = 1): AudioElements {
  return {
    getEffectiveVolume: () => effectiveVolume,
    getPlayingVolume: (p: { getVolume: () => number }) => p.getVolume(),
  } as unknown as AudioElements;
}

// ── attachDiagnosticListeners ──────────────────────────────────────────────

describe("attachDiagnosticListeners", () => {
  it("registers every diagnostic room event", () => {
    const { room, handlers } = fakeRoom();

    attachDiagnosticListeners(room, () => 0);

    for (const event of [
      RoomEvent.Reconnecting,
      RoomEvent.Reconnected,
      RoomEvent.SignalReconnecting,
      RoomEvent.MediaDevicesError,
      RoomEvent.ConnectionQualityChanged,
    ]) {
      expect(handlers.has(event), `missing handler for ${event}`).toBe(true);
    }
  });

  it("handlers run without throwing", () => {
    const { room, handlers } = fakeRoom();
    attachDiagnosticListeners(room, () => 0);

    expect(() => {
      handlers.get(RoomEvent.Reconnecting)?.();
      handlers.get(RoomEvent.Reconnected)?.();
      handlers.get(RoomEvent.SignalReconnecting)?.();
      handlers.get(RoomEvent.MediaDevicesError)?.(new Error("no mic"));
      handlers.get(RoomEvent.ConnectionQualityChanged)?.("excellent", { isLocal: true });
      handlers.get(RoomEvent.ConnectionQualityChanged)?.("poor", { isLocal: false });
    }).not.toThrow();
    expectConsole("warn", /\[livekitDiagnostics\] LiveKit room reconnecting/);
    expectConsole("error", /\[livekitDiagnostics\] LiveKit media device error/);
  });
});

// ── logIceConnectionInfo ───────────────────────────────────────────────────

describe("logIceConnectionInfo", () => {
  it("is a no-op for a null room", () => {
    expect(() => {
      logIceConnectionInfo(null);
    }).not.toThrow();
  });

  it("is a no-op when the engine is absent", () => {
    expect(() => {
      logIceConnectionInfo({} as unknown as Room);
    }).not.toThrow();
  });

  it("is a no-op when the engine has neither peer connection", () => {
    expect(() => {
      logIceConnectionInfo({ engine: {} } as unknown as Room);
    }).not.toThrow();
  });

  it("reads stats from both peer connections", () => {
    const subGetStats = vi.fn().mockResolvedValue(new Map());
    const pubGetStats = vi.fn().mockResolvedValue(new Map());

    logIceConnectionInfo(
      withEngine(
        fakeTransport({ getStats: subGetStats }),
        fakeTransport({ getStats: pubGetStats }),
      ),
    );

    expect(subGetStats).toHaveBeenCalled();
    expect(pubGetStats).toHaveBeenCalled();
  });

  // OC-0437: livekit-client 2.x puts the transports on engine.pcManager, not
  // directly on engine — see PCTransportManager.d.ts. This pins the real
  // Room shape explicitly (rather than through the `withEngine` helper) so a
  // future rewrite of that helper can't quietly resurrect the old bug.
  it("reads stats from the real engine.pcManager.publisher/subscriber shape", () => {
    const subGetStats = vi.fn().mockResolvedValue(new Map());
    const pubGetStats = vi.fn().mockResolvedValue(new Map());
    const room = {
      engine: {
        pcManager: {
          subscriber: fakeTransport({ getStats: subGetStats }),
          publisher: fakeTransport({ getStats: pubGetStats }),
        },
      },
    } as unknown as Room;

    logIceConnectionInfo(room);

    expect(subGetStats).toHaveBeenCalled();
    expect(pubGetStats).toHaveBeenCalled();
  });

  it("records each transport's ICE state, leaving out a state it does not know", () => {
    const states: unknown[] = [];
    const detach = attachRecorder((code, fields) => {
      if (code === "ice.state") states.push(fields);
    });
    // Attaching replays what earlier tests queued; only this call counts.
    states.length = 0;
    try {
      logIceConnectionInfo(
        withEngine(
          fakeTransport({ iceConnectionState: "checking" }),
          fakeTransport({ iceConnectionState: "weird" as RTCIceConnectionState }),
        ),
      );
    } finally {
      detach();
    }
    expect(states).toEqual([
      { transport: "subscriber", state: "checking" },
      { transport: "publisher", state: null },
    ]);
  });

  it("resolves the selected candidate pair from the stats report", async () => {
    const stats = new Map<string, Record<string, unknown>>([
      [
        "pair1",
        {
          id: "pair1",
          type: "candidate-pair",
          state: "succeeded",
          localCandidateId: "lc1",
          remoteCandidateId: "rc1",
        },
      ],
      ["lc1", { id: "lc1", type: "local-candidate", candidateType: "srflx", protocol: "udp" }],
      ["rc1", { id: "rc1", type: "remote-candidate", candidateType: "relay" }],
    ]);
    const getStats = vi.fn().mockResolvedValue(stats);

    logIceConnectionInfo(withEngine(fakeTransport({ getStats })));
    await vi.waitFor(() => {
      expect(getStats).toHaveBeenCalled();
    });
  });

  it("tolerates candidate ids that resolve to nothing", async () => {
    // A pair referencing candidates absent from the report leaves the types as
    // "unknown" rather than throwing.
    const stats = new Map<string, Record<string, unknown>>([
      [
        "pair1",
        {
          id: "pair1",
          type: "candidate-pair",
          state: "succeeded",
          localCandidateId: "missing",
          remoteCandidateId: "also-missing",
        },
      ],
    ]);
    const getStats = vi.fn().mockResolvedValue(stats);

    expect(() => {
      logIceConnectionInfo(withEngine(fakeTransport({ getStats })));
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(getStats).toHaveBeenCalled();
    });
  });

  it("swallows a rejected getStats", async () => {
    const getStats = vi.fn().mockRejectedValue(new Error("pc closed"));

    expect(() => {
      logIceConnectionInfo(withEngine(fakeTransport({ getStats })));
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(getStats).toHaveBeenCalled();
    });
  });

  it("swallows a throwing engine getter", () => {
    const room = {
      get engine(): unknown {
        throw new Error("internals moved");
      },
    } as unknown as Room;

    // The whole point of the try/catch: a LiveKit upgrade that renames or
    // guards `engine` must not take the voice session down with it.
    expect(() => {
      logIceConnectionInfo(room);
    }).not.toThrow();
  });
});

// ── getIceConnectionState ──────────────────────────────────────────────────

describe("getIceConnectionState", () => {
  it("returns null for a null room", () => {
    expect(getIceConnectionState(null)).toBeNull();
  });

  it("returns null when the engine is absent", () => {
    expect(getIceConnectionState({} as unknown as Room)).toBeNull();
  });

  it("returns an empty object when the engine has no peer connections", () => {
    expect(getIceConnectionState({ engine: {} } as unknown as Room)).toEqual({});
  });

  it("reports both peer connections", () => {
    const got = getIceConnectionState(
      withEngine(
        fakeTransport({ iceConnectionState: "checking", connectionState: "connecting" }),
        fakeTransport({ iceConnectionState: "connected", connectionState: "connected" }),
      ),
    );

    expect(got).toEqual({
      subscriber: { iceConnectionState: "checking", connectionState: "connecting" },
      publisher: { iceConnectionState: "connected", connectionState: "connected" },
    });
  });

  // OC-0437: same real-shape check as above, for the debug-panel summary path.
  it("reports transports from the real engine.pcManager.publisher/subscriber shape", () => {
    const room = {
      engine: {
        pcManager: {
          subscriber: {
            getICEConnectionState: () => "checking",
            getConnectionState: () => "connecting",
          },
          publisher: {
            getICEConnectionState: () => "connected",
            getConnectionState: () => "connected",
          },
        },
      },
    } as unknown as Room;

    expect(getIceConnectionState(room)).toEqual({
      subscriber: { iceConnectionState: "checking", connectionState: "connecting" },
      publisher: { iceConnectionState: "connected", connectionState: "connected" },
    });
  });

  it("reports only the peer connection that exists", () => {
    const got = getIceConnectionState(withEngine(fakeTransport()));

    expect(got).toHaveProperty("subscriber");
    expect(got).not.toHaveProperty("publisher");
  });

  it("returns null when reaching into internals throws", () => {
    const room = {
      get engine(): unknown {
        throw new Error("internals moved");
      },
    } as unknown as Room;

    expect(getIceConnectionState(room)).toBeNull();
  });
});

// ── buildSessionDebugInfo ──────────────────────────────────────────────────

describe("buildSessionDebugInfo", () => {
  const baseDeps: Omit<SessionDebugDeps, "room"> = {
    currentChannelId: 12,
    outputVolumeMultiplier: 1.5,
    audioPipeline: fakePipeline(),
    audioElements: fakeElements(),
  };

  it("returns the minimal shape when there is no room", () => {
    const got = buildSessionDebugInfo({ ...baseDeps, room: null });

    expect(got).toMatchObject({ hasRoom: false, hasRNNoiseProcessor: false, currentChannelId: 12 });
    // SRE-M2: the join timeline rides a room-less read too, which is exactly
    // the failed-join case a report needs.
    expect(got.voiceJoin).toMatchObject({ lastJoins: expect.any(Array) });
  });

  it("summarises an active room", () => {
    const room = {
      name: "channel-12",
      state: "connected",
      remoteParticipants: new Map(),
      localParticipant: {
        identity: "user-1:tok",
        trackPublications: new Map(),
        getTrackPublication: () => undefined,
      },
      engine: {},
    } as unknown as Room;

    const got = buildSessionDebugInfo({ ...baseDeps, room });

    expect(got.hasRoom).toBe(true);
    expect(got.roomName).toBe("channel-12");
    expect(got.roomState).toBe("connected");
    expect(got.currentChannelId).toBe(12);
    expect(got.outputVolumeMultiplier).toBe(1.5);
    expect(got.localParticipant).toBe("user-1:tok");
    expect(got.audioPipelineActive).toBe(true);
    expect(got.audioPipelineGain).toBe(1);
    expect(got.audioPipelineCtxState).toBe("running");
    expect(got.vadGated).toBe(false);
    expect(got.currentInputGain).toBe(1);
    expect(got.hasRNNoiseProcessor).toBe(false);
    expect(got.voiceJoin).toMatchObject({ lastJoins: expect.any(Array) });
  });

  it("records the settings the browser applied to the microphone capture", () => {
    const room = {
      name: "r",
      state: "connected",
      remoteParticipants: new Map(),
      localParticipant: {
        identity: "user-1",
        trackPublications: new Map(),
        getTrackPublication: () => undefined,
      },
      engine: {},
    } as unknown as Room;
    const micSettings = { deviceId: "default", autoGainControl: false, voiceIsolation: false };

    const got = buildSessionDebugInfo({
      ...baseDeps,
      room,
      audioPipeline: fakePipeline({ micSettings }),
    });

    expect(got.localMicSettings).toEqual(micSettings);
  });

  it.each([
    { speechDetection: false, enhanced: false, present: false },
    { speechDetection: true, enhanced: false, present: true },
    { speechDetection: false, enhanced: true, present: true },
  ])("reports whether RNNoise filters audio or only detects speech (%j)", (state) => {
    const room = {
      name: "r",
      state: "connected",
      remoteParticipants: new Map(),
      localParticipant: {
        identity: "user-1",
        trackPublications: new Map(),
        getTrackPublication: () => ({ track: { getProcessor: () => ({ name: "owncord-mic" }) } }),
      },
      engine: {},
    } as unknown as Room;
    const { speechDetection, enhanced, present } = state;
    const got = buildSessionDebugInfo({
      ...baseDeps,
      room,
      audioPipeline: fakePipeline({ rnnoiseState: { speechDetection, enhanced } }),
    });

    expect(got.hasRNNoiseProcessor).toBe(present);
    expect(got.enhancedNoiseSuppressionActive).toBe(enhanced);
  });

  it("maps remote participants, their volumes and their tracks", () => {
    const room = {
      name: "r",
      state: "connected",
      remoteParticipants: new Map([
        [
          "user-7:tok",
          {
            identity: "user-7:tok",
            getVolume: () => 0.8,
            trackPublications: new Map([
              [
                "sid1",
                {
                  trackSid: "sid1",
                  source: "microphone",
                  kind: "audio",
                  isSubscribed: true,
                  isEnabled: true,
                },
              ],
            ]),
          },
        ],
      ]),
      localParticipant: {
        identity: "user-1",
        trackPublications: new Map(),
        getTrackPublication: () => undefined,
      },
      engine: {},
    } as unknown as Room;

    const got = buildSessionDebugInfo({ ...baseDeps, room, audioElements: fakeElements(0.6) });
    const remotes = got.remoteParticipants as Array<Record<string, unknown>>;

    expect(remotes).toHaveLength(1);
    // The identity must be decoded to a numeric user id — the debug panel keys
    // per-user volume off it.
    expect(remotes[0]?.userId).toBe(7);
    expect(remotes[0]?.volume).toBe(0.8);
    expect(remotes[0]?.effectiveVolume).toBe(0.6);
    expect(remotes[0]?.tracks).toEqual([
      { sid: "sid1", source: "microphone", kind: "audio", subscribed: true, enabled: true },
    ]);
  });

  it("maps local track publications", () => {
    const room = {
      name: "r",
      state: "connected",
      remoteParticipants: new Map(),
      localParticipant: {
        identity: "user-1",
        trackPublications: new Map([
          ["a", { trackSid: "a", source: "microphone", kind: "audio", isMuted: false }],
          ["b", { trackSid: "b", source: "screen_share", kind: "video", isMuted: true }],
        ]),
        getTrackPublication: () => undefined,
      },
      engine: {},
    } as unknown as Room;

    expect(buildSessionDebugInfo({ ...baseDeps, room }).localTracks).toEqual([
      { sid: "a", source: "microphone", kind: "audio", isMuted: false },
      { sid: "b", source: "screen_share", kind: "video", isMuted: true },
    ]);
  });

  it("embeds the ICE state", () => {
    const room = {
      name: "r",
      state: "connected",
      remoteParticipants: new Map(),
      localParticipant: {
        identity: "user-1",
        trackPublications: new Map(),
        getTrackPublication: () => undefined,
      },
      engine: { pcManager: { subscriber: fakeTransport({ iceConnectionState: "failed" }) } },
    } as unknown as Room;

    expect(buildSessionDebugInfo({ ...baseDeps, room }).iceConnectionState).toEqual({
      subscriber: { iceConnectionState: "failed", connectionState: "connected" },
    });
  });

  it("carries a null channel id through", () => {
    const got = buildSessionDebugInfo({ ...baseDeps, room: null, currentChannelId: null });

    expect(got.currentChannelId).toBeNull();
  });
});

// ── installLivekitLogging ──────────────────────────────────────────────────

describe("installLivekitLogging", () => {
  // Owner's report 2026-10-08: a stalled signal resume left no trace in the
  // support bundle, because livekit-client logged its reconnect attempts and
  // their errors only to the console.
  it("routes livekit-client's warnings and errors into the OwnCord log, not its chatter", () => {
    installLivekitLogging();
    const entries: LogEntry[] = [];
    const off = addLogListener((entry) => entries.push(entry));
    const sdk = getLogger(LoggerNames.Engine);

    sdk.info("websocket connected");
    sdk.warn("could not resume signal connection", { attempt: 3 });
    off();

    expect(entries.filter((e) => e.component === "livekit")).toEqual([
      expect.objectContaining({
        level: "warn",
        message: "could not resume signal connection",
        data: { attempt: 3 },
      }),
    ]);
    expectConsole("warn", /\[livekit\] could not resume signal connection/);
    expectConsole("warn", /could not resume signal connection/);
  });
});

// ── what each diagnostic writes to the log ─────────────────────────────────

type Stat = Record<string, unknown>;

const statsMap = (...reports: Stat[]): Map<string, Stat> =>
  new Map(reports.map((r, i) => [String(i), r]));

const succeededPair: Stat = {
  id: "pair1",
  type: "candidate-pair",
  state: "succeeded",
  localCandidateId: "lc1",
  remoteCandidateId: "rc1",
};

/** Run logIceConnectionInfo on one subscriber transport and wait for its stats to settle. */
async function logPairFor(
  ...reports: Stat[]
): Promise<ReturnType<ReturnType<typeof captureLogs>["find"]>> {
  const logs = captureLogs();
  const getStats = vi.fn().mockResolvedValue(statsMap(...reports));
  logIceConnectionInfo(withEngine(fakeTransport({ getStats })));
  await vi.waitFor(() => {
    expect(getStats).toHaveBeenCalled();
  });
  await Promise.resolve();
  await Promise.resolve();
  return logs.find("ICE subscriber selected candidate pair");
}

describe("room event logging", () => {
  it("logs each reconnect stage at its own level", () => {
    const logs = captureLogs();
    const { room, handlers } = fakeRoom();
    attachDiagnosticListeners(room, () => 0);

    handlers.get(RoomEvent.Reconnecting)?.();
    handlers.get(RoomEvent.Reconnected)?.();
    handlers.get(RoomEvent.SignalReconnecting)?.();

    expect(logs.entries.map((e) => [e.level, e.component, e.message])).toEqual([
      ["warn", "livekitDiagnostics", "LiveKit room reconnecting"],
      ["info", "livekitDiagnostics", "LiveKit room reconnected"],
      ["debug", "livekitDiagnostics", "LiveKit signal reconnecting"],
    ]);
    expectConsole("warn", /LiveKit room reconnecting/);
  });

  it("logs a media device failure with its reason", () => {
    const logs = captureLogs();
    const { room, handlers } = fakeRoom();
    attachDiagnosticListeners(room, () => 0);

    handlers.get(RoomEvent.MediaDevicesError)?.(new Error("no mic"));

    expect(logs.find("LiveKit media device error")[0]?.data).toStrictEqual({ error: "no mic" });
    expectConsole("error", /LiveKit media device error/);
  });

  it("logs the quality of the local connection only", () => {
    const logs = captureLogs();
    const { room, handlers } = fakeRoom();
    attachDiagnosticListeners(room, () => 0);

    handlers.get(RoomEvent.ConnectionQualityChanged)?.("poor", { isLocal: false });
    expect(logs.entries).toHaveLength(0);

    handlers.get(RoomEvent.ConnectionQualityChanged)?.("excellent", { isLocal: true });
    expect(logs.entries).toHaveLength(1);
    expect(logs.entries[0]).toMatchObject({
      level: "debug",
      message: "Local connection quality changed",
      data: { quality: "excellent" },
    });
  });
});

describe("ICE connection logging", () => {
  it("reports the state of each transport under its own name", () => {
    const logs = captureLogs();
    logIceConnectionInfo(
      withEngine(
        fakeTransport({
          iceConnectionState: "checking",
          connectionState: "connecting",
          signalingState: "have-local-offer",
        }),
        fakeTransport({
          iceConnectionState: "connected",
          connectionState: "connected",
          signalingState: "stable",
        }),
      ),
    );

    expect(logs.find("ICE subscriber connection state")[0]?.data).toStrictEqual({
      iceConnectionState: "checking",
      connectionState: "connecting",
      signalingState: "have-local-offer",
    });
    expect(logs.find("ICE publisher connection state")[0]?.data).toStrictEqual({
      iceConnectionState: "connected",
      connectionState: "connected",
      signalingState: "stable",
    });
  });

  it("logs nothing for a room without an engine", () => {
    const logs = captureLogs();
    logIceConnectionInfo({} as unknown as Room);
    expect(logs.entries).toHaveLength(0);
  });

  it("names the selected pair's candidate types and protocol", async () => {
    const found = await logPairFor(
      succeededPair,
      { id: "lc1", type: "local-candidate", candidateType: "srflx", protocol: "udp" },
      { id: "rc1", type: "remote-candidate", candidateType: "relay" },
    );

    expect(found).toHaveLength(1);
    expect(found[0]?.data).toStrictEqual({
      localType: "srflx",
      remoteType: "relay",
      localProtocol: "udp",
    });
  });

  it("reports the pair's own candidates, not other candidates in the report", async () => {
    const found = await logPairFor(
      succeededPair,
      { id: "lc1", type: "local-candidate", candidateType: "srflx", protocol: "udp" },
      { id: "rc1", type: "remote-candidate", candidateType: "relay" },
      // Same kind, other ids.
      { id: "lc2", type: "local-candidate", candidateType: "host", protocol: "tcp" },
      { id: "rc2", type: "remote-candidate", candidateType: "host" },
      // Same ids, other kinds.
      { id: "lc1", type: "remote-candidate", candidateType: "prflx", protocol: "tcp" },
      { id: "rc1", type: "local-candidate", candidateType: "prflx", protocol: "tcp" },
    );

    expect(found[0]?.data).toStrictEqual({
      localType: "srflx",
      remoteType: "relay",
      localProtocol: "udp",
    });
  });

  it("says unknown for what the candidates do not state", async () => {
    const found = await logPairFor(
      succeededPair,
      { id: "lc1", type: "local-candidate" },
      { id: "rc1", type: "remote-candidate" },
    );

    expect(found[0]?.data).toStrictEqual({
      localType: "unknown",
      remoteType: "unknown",
      localProtocol: "unknown",
    });
  });

  it("says unknown when the report does not contain the candidates", async () => {
    const found = await logPairFor(succeededPair);

    expect(found[0]?.data).toStrictEqual({
      localType: "unknown",
      remoteType: "unknown",
      localProtocol: "unknown",
    });
  });

  it("ignores pairs that have not succeeded and reports that are not pairs", async () => {
    const lc = { id: "lc1", type: "local-candidate", candidateType: "host", protocol: "udp" };
    expect(await logPairFor({ ...succeededPair, state: "in-progress" }, lc)).toHaveLength(0);
    expect(await logPairFor({ ...succeededPair, state: "failed" }, lc)).toHaveLength(0);
    expect(await logPairFor({ ...succeededPair, type: "transport" }, lc)).toHaveLength(0);
    expect(await logPairFor({ ...succeededPair, type: "" }, lc)).toHaveLength(0);
  });

  it("logs once per succeeded pair and labels the publisher's pair", async () => {
    const logs = captureLogs();
    const getStats = vi
      .fn()
      .mockResolvedValue(
        statsMap(succeededPair, { ...succeededPair, id: "pair2" }, { id: "x", type: "transport" }),
      );
    logIceConnectionInfo(withEngine(undefined, fakeTransport({ getStats })));
    await vi.waitFor(() => {
      expect(logs.find("ICE publisher selected candidate pair")).toHaveLength(2);
    });
    expect(logs.find("ICE subscriber selected candidate pair")).toHaveLength(0);
  });

  it("notes why the stats could not be read", async () => {
    const logs = captureLogs();
    logIceConnectionInfo(
      withEngine(fakeTransport({ getStats: vi.fn().mockRejectedValue(new Error("pc closed")) })),
    );
    await vi.waitFor(() => {
      expect(logs.find("Failed to get ICE stats")).toHaveLength(1);
    });
    expect(logs.find("Failed to get ICE stats")[0]).toMatchObject({
      level: "debug",
      data: { error: "Error: pc closed" },
    });
  });

  it("notes why the connection info could not be read", () => {
    const logs = captureLogs();
    const room = {
      get engine(): unknown {
        throw new Error("internals moved");
      },
    } as unknown as Room;

    logIceConnectionInfo(room);

    expect(logs.find("Failed to access ICE connection info")).toHaveLength(1);
    expect(logs.find("Failed to access ICE connection info")[0]).toMatchObject({
      level: "debug",
      data: { error: "Error: internals moved" },
    });
  });
});

describe("livekit-client log routing by level", () => {
  it("keeps an SDK error at error level", () => {
    installLivekitLogging();
    const logs = captureLogs();

    getLogger(LoggerNames.Engine).error("signal connection lost", { code: 7 });

    // Installing more than once stacks the extension, so count what arrived.
    const fromSdk = logs.entries.filter((e) => e.component === "livekit");
    expect(fromSdk.length).toBeGreaterThan(0);
    for (const entry of fromSdk) {
      expect(entry).toMatchObject({
        level: "error",
        message: "signal connection lost",
        data: { code: 7 },
      });
      expectConsole("error", /\[livekit\] signal connection lost/);
    }
    expectConsole("error", /signal connection lost/);
  });

  it("keeps the SDK's quieter output out of the OwnCord log and off the console", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const entries: LogEntry[] = [];
    const off = addLogListener((entry) => entries.push(entry));
    const sdk = getLogger(LoggerNames.Engine);
    const printed = (): string => [...info.mock.calls, ...debug.mock.calls].flat().join(" ");
    try {
      // The SDK was left chatty; installing narrows it to warnings and errors.
      setLogLevel(LogLevel.debug);
      installLivekitLogging();
      sdk.info("websocket connected");
      sdk.debug("ping sent");
      expect(printed()).not.toContain("websocket connected");
      expect(printed()).not.toContain("ping sent");

      // Even if something widens it again, only warnings and errors are kept.
      setLogLevel(LogLevel.debug);
      sdk.info("websocket reconnected");
      sdk.debug("ping received");
      expect(entries.filter((e) => e.component === "livekit")).toEqual([]);
    } finally {
      off();
      setLogLevel(LogLevel.warn);
      info.mockRestore();
      debug.mockRestore();
    }
  });
});
