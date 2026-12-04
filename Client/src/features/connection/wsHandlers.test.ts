import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  handleAuthError,
  handleAuthOk,
  handleConnectionError,
  handleRestartDrop,
  rejoinVoiceAfterRestart,
} from "./wsHandlers";
import { cancelVoiceRejoin, createReconnectClock } from "./dispatchContext";
import type { Payload } from "./dispatchContext";
import { claimFocusRefusal } from "../channels/focusRefusal";
import {
  abandonCallRejoin,
  callHeldForRejoin,
  rejoinAbandoned,
  releaseCallRejoinHold,
} from "../voice/rejoinHold";
import { clearOwedLeave, noteVoiceLeave } from "../voice/leaveOwed";
import { authStore, setAccountDeleting } from "../../stores/auth.store";
import { connectText } from "../../i18n/connect";
import { channelsStore } from "../../stores/channels.store";
import { messagesStore } from "../../stores/messages.store";
import { uiStore } from "../../stores/ui.store";
import {
  voiceStore,
  resetVoiceStore,
  joinVoiceChannel,
  setVoiceStatus,
  isWatchingResync,
  setPeerWatching,
} from "../../stores/voice.store";
import { expectConsole } from "../../../tests/helpers/console";

const resendWatching = vi.hoisted(() => vi.fn());
vi.mock("../voice/livekitSession", () => ({ leaveVoice: vi.fn(), resendWatching }));

const user = { id: 9, username: "me", avatar: null, role: "member" };

function socketStub() {
  return { send: vi.fn(), disconnect: vi.fn() };
}

beforeEach(() => {
  authStore.setState((prev) => ({ ...prev, token: "tok", user, isAuthenticated: true }));
  uiStore.setState((prev) => ({ ...prev, sessionReplaced: false, updateRequiredHost: null }));
  channelsStore.setState(() => ({
    channels: new Map(),
    activeChannelId: null,
    roles: [],
    categories: [],
  }));
  messagesStore.setState((prev) => ({ ...prev, detachedChannels: new Set() }));
});

describe("handleAuthOk", () => {
  it("sends a voice leave owed from a leave made while the socket was down, first", () => {
    resetVoiceStore();
    joinVoiceChannel(5);
    noteVoiceLeave();
    resetVoiceStore();
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 42 }));
    const ws = socketStub();
    handleAuthOk(ws, createReconnectClock(), { user, server_name: "s", motd: "" });
    expect(ws.send.mock.calls[0]?.[0]).toEqual({ type: "voice_leave", payload: {} });
    ws.send.mockClear();
    handleAuthOk(ws, createReconnectClock(), { user, server_name: "s", motd: "" });
    expect(ws.send).not.toHaveBeenCalledWith({ type: "voice_leave", payload: {} });
    clearOwedLeave();
  });

  it("stamps the handshake time only from the second auth_ok on", () => {
    const clock = createReconnectClock();
    const payload = { user, server_name: "s", motd: "" };

    handleAuthOk(socketStub(), clock, payload);
    expect(clock.hasAuthenticatedBefore).toBe(true);
    expect(clock.lastReconnectHandshakeAt).toBeNull();

    handleAuthOk(socketStub(), clock, payload);
    expect(clock.lastReconnectHandshakeAt).not.toBeNull();
  });

  it("re-focuses the active channel on auth_ok", () => {
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 42 }));
    const ws = socketStub();

    handleAuthOk(ws, createReconnectClock(), { user, server_name: "s", motd: "" });

    expect(ws.send).toHaveBeenCalledWith({
      type: "channel_focus",
      payload: { channel_id: 42 },
    });
  });

  it("remembers the focus frame so a refusal of it can be claimed", () => {
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 42 }));
    const ws = socketStub();
    ws.send.mockReturnValue("focus-frame");

    handleAuthOk(ws, createReconnectClock(), { user, server_name: "s", motd: "" });

    const refusal = { code: "FORBIDDEN", message: "access denied" } as Payload<"error">;
    expect(claimFocusRefusal(refusal, "focus-frame")).toBe(true);
  });

  it("leaves a refused focus on a resumed socket to the generic error path", () => {
    channelsStore.setState((prev) => ({ ...prev, activeChannelId: 42 }));
    const ws = socketStub();
    ws.send.mockReturnValue("focus-frame");

    handleAuthOk(ws, createReconnectClock(), {
      user,
      server_name: "s",
      motd: "",
      replay_source: "buffer",
    });

    const refusal = { code: "FORBIDDEN", message: "access denied" } as Payload<"error">;
    expect(claimFocusRefusal(refusal, "focus-frame")).toBe(false);
  });

  describe("voice restate on a resumed socket", () => {
    const resumed = { user, server_name: "s", motd: "", replay_source: "buffer" } as const;

    beforeEach(() => {
      resetVoiceStore();
      joinVoiceChannel(4);
      setVoiceStatus("connected");
      voiceStore.setState((prev) => ({ ...prev, localMuted: true }));
    });

    it("restates a mute toggled while the socket was down", () => {
      const ws = socketStub();

      handleAuthOk(ws, createReconnectClock(), resumed);

      expect(ws.send).toHaveBeenCalledWith({ type: "voice_mute", payload: { muted: true } });
    });

    it("re-sends our watch set and quiets the viewer sounds for the re-sync", async () => {
      handleAuthOk(socketStub(), createReconnectClock(), resumed);

      expect(isWatchingResync()).toBe(true);
      await vi.waitFor(() => expect(resendWatching).toHaveBeenCalledTimes(1));
    });

    it("drops a peer's watch set the resumed server does not re-send", () => {
      voiceStore.setState((prev) => ({
        ...prev,
        voiceUsers: new Map([[4, new Map([[5, { userId: 5 } as never]])]]),
      }));
      setPeerWatching(5, [2]);
      expect(voiceStore.getState().peerWatching?.get(5)).toEqual([2]);

      handleAuthOk(socketStub(), createReconnectClock(), resumed);

      expect(voiceStore.getState().peerWatching?.has(5)).toBe(false);
    });

    it("does not re-send the watch set on a fresh flow or with no session", async () => {
      resendWatching.mockClear();
      handleAuthOk(socketStub(), createReconnectClock(), { user, server_name: "s", motd: "" });
      setVoiceStatus("idle");
      handleAuthOk(socketStub(), createReconnectClock(), resumed);
      await Promise.resolve();
      expect(resendWatching).not.toHaveBeenCalled();
    });

    it("sends nothing on a fresh flow, where ready restates", () => {
      const ws = socketStub();

      handleAuthOk(ws, createReconnectClock(), { user, server_name: "s", motd: "" });

      expect(ws.send).not.toHaveBeenCalled();
    });

    it("sends nothing while a join is still in flight", () => {
      setVoiceStatus("joining");
      const ws = socketStub();

      handleAuthOk(ws, createReconnectClock(), resumed);

      expect(ws.send).not.toHaveBeenCalled();
    });

    it("sends nothing with no voice session", () => {
      setVoiceStatus("idle");
      const ws = socketStub();

      handleAuthOk(ws, createReconnectClock(), resumed);

      expect(ws.send).not.toHaveBeenCalled();
    });
  });
});

describe("handleAuthError", () => {
  beforeEach(() => {
    uiStore.setState((prev) => ({ ...prev, transientError: null }));
  });

  it.each(["invalid token", "session expired", "user not found"])(
    "says plainly that the device was signed out on %j",
    (message) => {
      handleAuthError(undefined, { message });
      expectConsole("error", /\[dispatcher\] Auth failed/);

      expect(uiStore.getState().transientError).toBe(connectText("session.signedOut"));
      expect(authStore.getState().isAuthenticated).toBe(false);
    },
  );

  it("keeps the server's words for a refusal it has no plain copy for", () => {
    handleAuthError(undefined, { message: "missing token" });
    expectConsole("error", /\[dispatcher\] Auth failed/);

    expect(uiStore.getState().transientError).toBe("missing token");
  });

  it("leaves the banner empty while this user's own account deletion is in flight", () => {
    setAccountDeleting(true);
    try {
      handleAuthError(undefined, { message: "invalid token" });
      expectConsole("error", /\[dispatcher\] Auth failed/);
    } finally {
      setAccountDeleting(false);
    }

    expect(uiStore.getState().transientError).toBeNull();
    expect(authStore.getState().isAuthenticated).toBe(false);
  });

  it("names the refused host on a protocol-epoch refusal", () => {
    handleAuthError(
      { listBlocks: vi.fn(), getConfig: () => ({ host: "h:1" }) },
      {
        message: "update the server",
        code: "protocol_epoch_unsupported",
        server_epoch: 9,
      },
    );
    expectConsole("error", /\[dispatcher\] Auth failed/);

    expect(uiStore.getState().updateRequiredHost).toMatchObject({ host: "h:1", serverEpoch: 9 });
    expect(authStore.getState().isAuthenticated).toBe(false);
  });
});

describe("handleConnectionError", () => {
  it("disconnects before signing out on BANNED", () => {
    const ws = socketStub();
    let authenticatedAtDisconnect: boolean | undefined;
    ws.disconnect.mockImplementation(() => {
      authenticatedAtDisconnect = authStore.getState().isAuthenticated;
    });

    expect(handleConnectionError(ws, { code: "BANNED", message: "" })).toBe(true);

    expect(authenticatedAtDisconnect).toBe(true);
    expect(authStore.getState().isAuthenticated).toBe(false);
  });

  it("disconnects but stays signed in on SESSION_REPLACED", () => {
    const ws = socketStub();

    expect(handleConnectionError(ws, { code: "SESSION_REPLACED", message: "" })).toBe(true);

    expect(ws.disconnect).toHaveBeenCalledTimes(1);
    expect(uiStore.getState().sessionReplaced).toBe(true);
    expect(authStore.getState().isAuthenticated).toBe(true);
  });

  it("disconnects but stays signed in on ANOTHER_DEVICE_ACTIVE (U4)", () => {
    const ws = socketStub();

    expect(handleConnectionError(ws, { code: "ANOTHER_DEVICE_ACTIVE", message: "" })).toBe(true);

    expect(ws.disconnect).toHaveBeenCalledTimes(1);
    expect(uiStore.getState().sessionReplaced).toBe(true);
    expect(authStore.getState().isAuthenticated).toBe(true);
  });

  it("leaves every other code to the rest of the chain", () => {
    const ws = socketStub();

    expect(handleConnectionError(ws, { code: "FORBIDDEN", message: "" })).toBe(false);
    expect(ws.disconnect).not.toHaveBeenCalled();
  });
});

function readyPayload(voiceStates: { user_id: number; channel_id: number }[]) {
  return {
    channels: [{ id: 5, type: "voice" }],
    dm_channels: [],
    voice_states: voiceStates,
  } as never;
}

function armedClock() {
  const clock = createReconnectClock();
  clock.voiceRejoinChannelId = 5;
  clock.voiceRejoinExpiresAt = Date.now() + 60_000;
  return clock;
}

describe("rejoinVoiceAfterRestart", () => {
  beforeEach(() => resetVoiceStore());

  it("rejoins when ready has no row for this user", () => {
    const ws = socketStub();
    rejoinVoiceAfterRestart(armedClock(), ws, readyPayload([{ user_id: 2, channel_id: 5 }]));
    expect(ws.send).toHaveBeenCalledWith({ type: "voice_join", payload: { channel_id: 5 } });
  });

  it("does not rejoin when this user already has a row in the channel", () => {
    const ws = socketStub();
    rejoinVoiceAfterRestart(armedClock(), ws, readyPayload([{ user_id: 9, channel_id: 5 }]));
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("does not rejoin when another device holds the user's call in another channel", () => {
    const ws = socketStub();
    rejoinVoiceAfterRestart(armedClock(), ws, readyPayload([{ user_id: 9, channel_id: 7 }]));
    expect(ws.send).not.toHaveBeenCalled();
  });
});

/** In a call when a planned restart's drop comes: the rejoin is pending. */
function droppedInCall() {
  const clock = createReconnectClock();
  clock.restartAnnounced = true;
  clock.voiceRejoinExpiresAt = Date.now() + 60_000;
  joinVoiceChannel(5);
  handleRestartDrop(clock, "reconnecting");
  return clock;
}

describe("the call service hold across a planned restart", () => {
  beforeEach(() => {
    resetVoiceStore();
    releaseCallRejoinHold();
  });

  it("holds from the drop, before the call leaves the store, until ready rejoins", () => {
    joinVoiceChannel(5);
    voiceStore.flush();
    let heldAsCallLeft: boolean | null = null;
    const stop = voiceStore.subscribeSelector(
      (s) => s.currentChannelId,
      (id) => {
        if (id === null) heldAsCallLeft = callHeldForRejoin();
      },
    );
    const clock = droppedInCall();
    voiceStore.flush();
    stop();
    expect(heldAsCallLeft).toBe(true);
    expect(callHeldForRejoin()).toBe(true);

    rejoinVoiceAfterRestart(clock, socketStub(), readyPayload([]));
    expect(callHeldForRejoin()).toBe(false);
  });

  it("lets go when ready finds no rejoin to make, or the user leaves meanwhile", () => {
    const clock = droppedInCall();
    rejoinVoiceAfterRestart(clock, socketStub(), readyPayload([{ user_id: 9, channel_id: 5 }]));
    expect(callHeldForRejoin()).toBe(false);

    cancelVoiceRejoin(droppedInCall());
    expect(callHeldForRejoin()).toBe(false);
  });

  it("does not rejoin a call the user left while it was held", () => {
    const clock = droppedInCall();
    // The service notification's Leave, with no call in the store to end.
    abandonCallRejoin();
    expect(callHeldForRejoin()).toBe(false);
    const ws = socketStub();
    rejoinVoiceAfterRestart(clock, ws, readyPayload([]));
    expect(ws.send).not.toHaveBeenCalled();
    expect(rejoinAbandoned()).toBe(false);
  });

  it("a later restart's hold rejoins again after an abandoned one", () => {
    droppedInCall();
    abandonCallRejoin();
    const clock = droppedInCall();
    const ws = socketStub();
    rejoinVoiceAfterRestart(clock, ws, readyPayload([]));
    expect(ws.send).toHaveBeenCalledWith({ type: "voice_join", payload: { channel_id: 5 } });
  });

  it("lets go even when the rejoin throws", () => {
    const clock = droppedInCall();
    const ws = socketStub();
    ws.send.mockImplementation(() => {
      throw new Error("socket gone");
    });
    expect(() => rejoinVoiceAfterRestart(clock, ws, readyPayload([]))).toThrow("socket gone");
    expect(callHeldForRejoin()).toBe(false);
  });

  it("does not hold a drop that will not rejoin", () => {
    const clock = createReconnectClock();
    clock.restartAnnounced = true;
    joinVoiceChannel(5);
    handleRestartDrop(clock, "reconnecting");
    expect(callHeldForRejoin()).toBe(false);
  });
});
