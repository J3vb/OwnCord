import { describe, it, expect, vi, beforeEach } from "vitest";
import { Room, RoomEvent } from "livekit-client";
import type { SessionState } from "./sessionState";

const store = vi.hoisted(() => ({ currentChannelId: null as number | null }));
vi.mock("../../stores/voice.store", () => ({
  voiceStore: { getState: () => store },
  leaveVoiceChannel: vi.fn(),
  setVoiceStatus: vi.fn(),
}));

vi.mock("../../lib/logger", () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { JoinOrchestration, type JoinHost } from "./joinOrchestration";
import { onRoom } from "./releaseRoom";
import { voiceJoinSnapshot } from "../../lib/voice/voiceJoinTrace";
import { joinRetryInMs, noteJoinFailed, noteJoinSucceeded } from "@lib/voice/joinBackoff";

function fakeRoom(state = "connected"): Room {
  return {
    state,
    on: vi.fn(),
    off: vi.fn(),
    connect: vi.fn(async () => {}),
    startAudio: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  } as unknown as Room;
}

function setup(initial: SessionState = { type: "idle" }) {
  let state = initial;
  let generation = 0;
  const host = {
    getState: () => state,
    setState: vi.fn((next: SessionState) => {
      state = next;
    }),
    nextJoinGeneration: vi.fn(() => ++generation),
    getRoom: () => (state.type === "connected" ? state.room : null),
    getE2EE: () => ({
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => true),
    }),
    getAudioPipeline: () => ({ setRoom: vi.fn(), setupAudioPipeline: vi.fn() }),
    getAudioElements: () => ({ setRoom: vi.fn() }),
    getDeviceManager: () => ({
      setRoom: vi.fn(),
      setAudioPipeline: vi.fn(),
      setOnError: vi.fn(),
      setOnToast: vi.fn(),
    }),
    getOnError: () => null,
    createRoom: vi.fn(async () => fakeRoom()),
    resolveLiveKitUrl: vi.fn(async (p: string) => p),
    restoreLocalVoiceState: vi.fn(async () => {}),
    reapplyMuteGain: vi.fn(),
    restateSelfVoiceState: vi.fn(),
    startTokenRefreshTimer: vi.fn(),
    syncModuleRooms: vi.fn(),
    leaveVoice: vi.fn(() => {
      state = { type: "idle" };
    }),
    sweepPublications: vi.fn(),
    handleVoiceTokenRefresh: vi.fn(),
    connectAndSetup: vi.fn(async () => true as const),
  };
  const join = new JoinOrchestration(host as unknown as JoinHost);
  return { host, join, getState: () => state };
}

beforeEach(() => {
  store.currentChannelId = null;
  noteJoinSucceeded();
});

describe("isStateConnected", () => {
  it("is true only for the same channel and room", () => {
    const room = fakeRoom();
    const connected: SessionState = {
      type: "connected",
      room,
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
    };
    const { join } = setup(connected);
    expect(join.isStateConnected(1, room)).toBe(true);
    expect(join.isStateConnected(2, room)).toBe(false);
    expect(join.isStateConnected(1, fakeRoom())).toBe(false);
    expect(setup().join.isStateConnected(1, room)).toBe(false);
  });
});

describe("disconnectSupersededLocalRoom", () => {
  it("disconnects only the passed room and re-syncs modules when idle", () => {
    const { host, join } = setup();
    const room = fakeRoom();
    const onDisconnected = vi.fn();
    onRoom(room, RoomEvent.Disconnected, onDisconnected);
    join.disconnectSupersededLocalRoom(room);
    expect(room.off).toHaveBeenCalledWith(RoomEvent.Disconnected, onDisconnected);
    expect(room.disconnect).toHaveBeenCalled();
    expect(host.syncModuleRooms).toHaveBeenCalledOnce();
    expect(host.leaveVoice).not.toHaveBeenCalled();
  });

  it("leaves the modules alone while a newer attempt owns the state", () => {
    const { host, join } = setup({
      type: "connecting",
      channelId: 1,
      pendingJoin: null,
      joinGeneration: 9,
    });
    join.disconnectSupersededLocalRoom(fakeRoom());
    expect(host.syncModuleRooms).not.toHaveBeenCalled();
  });
});

describe("connectAndSetup", () => {
  it("returns superseded and drops its room when a newer attempt claims the state", async () => {
    const { host, join, getState } = setup();
    const room = fakeRoom();
    host.createRoom.mockImplementationOnce(async () => {
      host.setState({ type: "connecting", channelId: 1, pendingJoin: null, joinGeneration: 99 });
      return room;
    });
    await expect(join.connectAndSetup("t", "u", 1)).resolves.toBe("superseded");
    expect(host.nextJoinGeneration).toHaveBeenCalledOnce();
    expect(room.disconnect).toHaveBeenCalled();
    expect(host.leaveVoice).not.toHaveBeenCalled();
    expect(host.sweepPublications).not.toHaveBeenCalled();
    expect(getState()).toEqual({
      type: "connecting",
      channelId: 1,
      pendingJoin: null,
      joinGeneration: 99,
    });
  });

  it("keeps the viewer's watches when it leaves the old room to switch channels", async () => {
    const room = fakeRoom();
    const { host, join } = setup({
      type: "connected",
      room,
      channelId: 1,
      latestToken: "t",
      lastUrl: "u",
      lastDirectUrl: undefined,
    });
    await join.connectAndSetup("t", "u", 2);
    expect(host.leaveVoice).toHaveBeenCalledWith(false, true);
  });

  it("SRE-M2: records a URL-resolution failure at stage resolve and its url kind", async () => {
    const { host, join } = setup();
    host.resolveLiveKitUrl.mockRejectedValueOnce(new Error("proxy refused"));

    await expect(join.connectAndSetup("t", "/livekit", 5, "ws://127.0.0.1:7880")).resolves.toBe(
      false,
    );

    expect(voiceJoinSnapshot().lastJoins[0]).toMatchObject({
      channelId: 5,
      succeeded: false,
      stage: "resolve",
    });
    expect(host.leaveVoice).toHaveBeenCalledWith(true, false);
  });

  it("offers the adopted room's published streams once the join is connected", async () => {
    const { host, join } = setup();
    const room = fakeRoom();
    host.createRoom.mockResolvedValueOnce(room);

    await expect(join.connectAndSetup("t", "/livekit", 6)).resolves.toBe(true);

    expect(host.sweepPublications).toHaveBeenCalledExactlyOnceWith(room);
  });

  it("restates the member's own mute and deafen once the join is connected", async () => {
    store.currentChannelId = 6;
    const { host, join } = setup();

    await expect(join.connectAndSetup("t", "/livekit", 6)).resolves.toBe(true);

    expect(host.restateSelfVoiceState).toHaveBeenCalledOnce();
    expect(host.restateSelfVoiceState.mock.invocationCallOrder[0]).toBeGreaterThan(
      host.restoreLocalVoiceState.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("leaves the restate to the switch when the user already moved on", async () => {
    store.currentChannelId = 99;
    const { host, join } = setup();

    await expect(join.connectAndSetup("t", "/livekit", 6)).resolves.toBe(true);

    expect(host.restateSelfVoiceState).not.toHaveBeenCalled();
  });

  it("does not restate for a join that fails", async () => {
    const { host, join } = setup();
    host.restoreLocalVoiceState.mockRejectedValueOnce(new Error("mic denied"));

    await expect(join.connectAndSetup("t", "/livekit", 6)).resolves.toBe(false);

    expect(host.restateSelfVoiceState).not.toHaveBeenCalled();
  });

  it("SRE-M2: records a failure after the room connected at stage activate", async () => {
    const { host, join } = setup();
    host.restoreLocalVoiceState.mockRejectedValueOnce(new Error("mic denied"));

    await expect(join.connectAndSetup("t", "/livekit", 6)).resolves.toBe(false);

    expect(voiceJoinSnapshot().lastJoins[0]).toMatchObject({
      channelId: 6,
      succeeded: false,
      stage: "activate",
    });
  });

  it("backs off the next join after the key exchange gives up, and clears it on a success", async () => {
    store.currentChannelId = 7;
    const { host, join } = setup();
    host.getE2EE = () => ({
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => false),
    });

    await expect(join.connectAndSetup("t", "/livekit", 7)).resolves.toBe(false);
    expect(host.leaveVoice).toHaveBeenCalledWith(true, false);
    expect(joinRetryInMs()).toBeGreaterThan(0);

    const releaseHeldAnnounces = vi.fn();
    host.getE2EE = () => ({
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces,
      setupKeyExchange: vi.fn(async () => true),
    });
    await expect(join.connectAndSetup("t", "/livekit", 7)).resolves.toBe(true);
    expect(joinRetryInMs()).toBe(0);
    expect(releaseHeldAnnounces).toHaveBeenCalledWith(7);
  });

  it("does not count a second failure when the give-up finds a switch already queued", async () => {
    const { host, join } = setup();
    host.getE2EE = () => ({
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => {
        host.setState({
          type: "connecting",
          channelId: 7,
          joinGeneration: 1,
          pendingJoin: { token: "t2", url: "u2", channelId: 4 },
        });
        return false;
      }),
    });

    await expect(join.connectAndSetup("t", "/livekit", 7)).resolves.toBe(false);
    expect(joinRetryInMs()).toBe(0);
  });

  it("skips the key exchange when a switch to another channel queues before it starts", async () => {
    const { host, join, getState } = setup();
    const e2ee = {
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => true),
    };
    host.getE2EE = () => e2ee;
    const room = fakeRoom();
    host.createRoom.mockResolvedValueOnce(room);
    const url = {} as { release: (u: string) => void };
    host.resolveLiveKitUrl.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        url.release = resolve;
      }),
    );

    const joining = join.connectAndSetup("t", "/livekit", 7);
    await vi.waitFor(() => expect(host.resolveLiveKitUrl).toHaveBeenCalled());
    store.currentChannelId = 4;
    await join.handleVoiceToken("t4", "/livekit", 4);
    url.release("/livekit");

    await expect(joining).resolves.toBe(false);
    expect(e2ee.setupKeyExchange).not.toHaveBeenCalled();
    expect(room.disconnect).toHaveBeenCalled();
    expect(host.leaveVoice).not.toHaveBeenCalled();
    expect(joinRetryInMs()).toBe(0);
    expect(getState()).toMatchObject({ type: "connecting", pendingJoin: { channelId: 4 } });
  });

  it("does not count a second failure when a connect failure finds a switch already queued", async () => {
    const { host, join } = setup();
    host.resolveLiveKitUrl.mockImplementationOnce(async () => {
      host.setState({
        type: "connecting",
        channelId: 8,
        joinGeneration: 1,
        pendingJoin: { token: "t2", url: "u2", channelId: 4 },
      });
      throw new Error("proxy refused");
    });

    await expect(join.connectAndSetup("t", "/livekit", 8)).resolves.toBe(false);
    expect(joinRetryInMs()).toBe(0);
  });

  it("keeps a switch backoff when the join the user switched away from finishes", async () => {
    store.currentChannelId = 9;
    noteJoinFailed(Date.now(), true);
    const { join } = setup();

    await expect(join.connectAndSetup("t", "/livekit", 7)).resolves.toBe(true);
    expect(joinRetryInMs()).toBeGreaterThan(0);
  });

  it("backs off the next join after a connect failure", async () => {
    const { host, join } = setup();
    host.resolveLiveKitUrl.mockRejectedValueOnce(new Error("proxy refused"));

    await expect(join.connectAndSetup("t", "/livekit", 8)).resolves.toBe(false);
    expect(joinRetryInMs()).toBeGreaterThan(0);
  });

  it("leaves no devicechange listener behind for a Room superseded before connect", async () => {
    const listeners = new Set<unknown>();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        addEventListener: (_type: string, listener: unknown) => listeners.add(listener),
        removeEventListener: (_type: string, listener: unknown) => listeners.delete(listener),
      },
    });
    try {
      const { host, join } = setup();
      host.createRoom.mockImplementationOnce(async () => {
        Room.cleanupRegistry = false;
        const room = new Room();
        expect(listeners.size).toBe(1);
        host.setState({ type: "connecting", channelId: 1, pendingJoin: null, joinGeneration: 99 });
        return room;
      });
      await expect(join.connectAndSetup("t", "u", 1)).resolves.toBe("superseded");
      expect(listeners.size).toBe(0);
    } finally {
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });
});

describe("handleVoiceToken", () => {
  it("takes the refresh path for the channel already connected", async () => {
    const room = fakeRoom();
    const { host, join } = setup({
      type: "connected",
      room,
      channelId: 1,
      latestToken: "old",
      lastUrl: "u",
      lastDirectUrl: undefined,
    });
    await join.handleVoiceToken("new", "u", 1);
    expect(host.handleVoiceTokenRefresh).toHaveBeenCalledWith("new");
    expect(host.connectAndSetup).not.toHaveBeenCalled();
  });

  it("queues the latest join while another attempt is connecting", async () => {
    const { host, join, getState } = setup({
      type: "connecting",
      channelId: 1,
      pendingJoin: null,
      joinGeneration: 1,
    });
    await join.handleVoiceToken("t", "u", 2, "d", true);
    expect(getState()).toEqual({
      type: "connecting",
      channelId: 1,
      joinGeneration: 1,
      pendingJoin: { token: "t", url: "u", channelId: 2, directUrl: "d", isKeyHolder: true },
    });
    expect(host.connectAndSetup).not.toHaveBeenCalled();
  });

  it("holds the key announcements of the channel it queues, retargeting on each switch", async () => {
    const { host, join } = setup({
      type: "connecting",
      channelId: 1,
      pendingJoin: null,
      joinGeneration: 1,
    });
    const e2ee = {
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => true),
    };
    host.getE2EE = () => e2ee;

    await join.handleVoiceToken("t2", "u", 2, "d", false);
    await join.handleVoiceToken("t3", "u", 3, "d", false);

    expect(e2ee.holdAnnouncesForQueuedJoin.mock.calls).toEqual([[2], [3]]);
  });

  it("aborts the in-flight key exchange only for a join queued to another channel", async () => {
    const { host, join } = setup({
      type: "connecting",
      channelId: 2,
      pendingJoin: null,
      joinGeneration: 1,
    });
    const e2ee = {
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => true),
    };
    host.getE2EE = () => e2ee;

    await join.handleVoiceToken("t2", "u", 2, "d", false);
    expect(e2ee.clearState).not.toHaveBeenCalled();

    await join.handleVoiceToken("t3", "u", 3, "d", false);
    expect(e2ee.clearState).toHaveBeenCalledExactlyOnceWith({ keepHeldAnnounces: true });
  });

  it("keeps the held announcements when the queued join sheds the attempt it replaces", async () => {
    const { host, join } = setup({
      type: "connecting",
      channelId: 1,
      pendingJoin: null,
      joinGeneration: 1,
    });
    const e2ee = {
      clearState: vi.fn(),
      holdAnnouncesForQueuedJoin: vi.fn(),
      releaseHeldAnnounces: vi.fn(),
      setupKeyExchange: vi.fn(async () => true),
    };
    host.getE2EE = () => e2ee;

    await join.connectAndSetup("t2", "/livekit", 2);

    expect(e2ee.clearState).toHaveBeenCalledWith({ keepHeldAnnounces: true });
  });

  it("ignores a token for a channel the user already left", async () => {
    store.currentChannelId = 3;
    const { host, join } = setup();
    await join.handleVoiceToken("t", "u", 2);
    expect(host.connectAndSetup).not.toHaveBeenCalled();
  });

  it("connects through the host and drains a join queued meanwhile", async () => {
    store.currentChannelId = 2;
    const { host, join } = setup();
    host.connectAndSetup.mockImplementationOnce(async () => {
      host.setState({
        type: "connecting",
        channelId: 2,
        joinGeneration: 1,
        pendingJoin: { token: "t2", url: "u2", channelId: 4 },
      });
      return true;
    });
    await join.handleVoiceToken("t", "u", 2);
    expect(host.connectAndSetup).toHaveBeenNthCalledWith(1, "t", "u", 2, undefined, undefined);
    expect(host.connectAndSetup).toHaveBeenNthCalledWith(2, "t2", "u2", 4, undefined, undefined);
  });
});
