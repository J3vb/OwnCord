/**
 * A voice channel's session: the store that keeps the newest rev, the prune
 * that ends an emptied channel's session, the row's timer and status line,
 * the ticker that keeps the timer current, and the inline status editor.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { makeVoiceUser as user } from "../helpers/voiceUsers";
import {
  applyVoiceChannelSession,
  pruneVoiceChannelSessions,
  replaceVoiceChannelSessions,
  voiceSessionsStore,
  type VoiceChannelSession,
} from "../../src/stores/voiceSessions.store";
import { voiceStore } from "../../src/stores/voice.store";
import {
  handleVoiceChannelSession,
  pruneEmptyVoiceSessions,
} from "../../src/features/voice/channelSessions";
import { voiceChannelChrome, type VoiceRowInputs } from "../../src/features/channels/voiceRowModel";
import {
  drawVoiceChannelChrome,
  patchVoiceChannelChrome,
} from "../../src/features/channels/voiceRow.view";
import { createVoiceTimerTicker, voiceTimerText } from "../../src/features/channels/voiceTimer";
import { openVoiceStatusEditor } from "../../src/features/channels/voiceStatusEditor";
import { bindVoiceStatusLine } from "../../src/features/channels/voiceSessionRow";
import { sendVoiceStatus } from "../../src/features/channels/voiceStatusSend";
import { uiStore } from "../../src/stores/ui.store";
import type { Channel } from "../../src/stores/channels.store";
import type { Member } from "../../src/stores/members.store";
import type { VoiceChannelSessionPayload } from "../../src/lib/types";

const CH = 10;

function frame(over: Partial<VoiceChannelSessionPayload> = {}): VoiceChannelSessionPayload {
  return { channel_id: CH, started_at_ms: 1_000, status: "", status_by: 0, rev: 1, ...over };
}

function session(over: Partial<VoiceChannelSession> = {}): VoiceChannelSession {
  return { startedAtMs: 1_000, status: "", statusBy: 0, rev: 1, ...over };
}

function channel(): Channel {
  return {
    id: CH,
    name: "lobby",
    type: "voice",
    category: null,
    position: 0,
    unreadCount: 0,
    lastMessageId: null,
    mentionCount: 0,
    nsfw: false,
    isPrivate: false,
    voiceMaxUsers: 0,
  } as Channel;
}

function inputs(over: Partial<VoiceRowInputs> = {}): VoiceRowInputs {
  return {
    voiceUsers: new Map([[CH, new Map([[2, user(2)]])]]),
    currentChannelId: null,
    peerVerifications: new Map(),
    localSessionFingerprint: null,
    localSafetyNumber: null,
    voiceMembers: new Map([[2, { id: 2, username: "ana", displayName: "Ana" } as Member]]),
    selfId: 1,
    connectionStatus: "connected",
    timeout: null,
    movable: [],
    localMute: {},
    ...over,
  };
}

afterEach(() => {
  voiceSessionsStore.setState(() => new Map());
});

describe("voiceSessions store", () => {
  it("keeps a frame only when its rev is newer than the held one", () => {
    applyVoiceChannelSession(frame({ rev: 2, status: "raid", status_by: 2 }));
    applyVoiceChannelSession(frame({ rev: 1, status: "old", status_by: 3 }));
    applyVoiceChannelSession(frame({ rev: 2, status: "same rev", status_by: 3 }));
    expect(voiceSessionsStore.getState().get(CH)).toEqual(
      session({ rev: 2, status: "raid", statusBy: 2 }),
    );
    applyVoiceChannelSession(frame({ rev: 3, status: "", status_by: 2 }));
    expect(voiceSessionsStore.getState().get(CH)).toEqual(session({ rev: 3 }));
  });

  it("ready replaces the whole map, and an absent list empties it", () => {
    applyVoiceChannelSession(frame({ channel_id: 5 }));
    replaceVoiceChannelSessions([frame({ rev: 7 })]);
    expect([...voiceSessionsStore.getState().keys()]).toEqual([CH]);
    replaceVoiceChannelSessions([]);
    expect(voiceSessionsStore.getState().size).toBe(0);
  });

  it("prune drops only the channels said to be empty, and leaves the map alone when none is", () => {
    replaceVoiceChannelSessions([frame(), frame({ channel_id: 11 })]);
    const before = voiceSessionsStore.getState();
    pruneVoiceChannelSessions(() => true);
    expect(voiceSessionsStore.getState()).toBe(before);
    pruneVoiceChannelSessions((id) => id === 11);
    expect([...voiceSessionsStore.getState().keys()]).toEqual([11]);
  });
});

describe("voiceSessions store after a prune", () => {
  it("keeps a late frame of the ended session out, and takes the next session's", () => {
    applyVoiceChannelSession(frame({ rev: 4, status: "old", status_by: 2 }));
    pruneVoiceChannelSessions(() => false);
    applyVoiceChannelSession(frame({ rev: 4, status: "old", status_by: 2 }));
    applyVoiceChannelSession(frame({ rev: 3 }));
    expect(voiceSessionsStore.getState().size).toBe(0);
    applyVoiceChannelSession(frame({ rev: 5 }));
    expect(voiceSessionsStore.getState().get(CH)?.rev).toBe(5);
  });

  it("a ready forgets the pruned revs", () => {
    applyVoiceChannelSession(frame({ rev: 4 }));
    pruneVoiceChannelSessions(() => false);
    replaceVoiceChannelSessions([]);
    applyVoiceChannelSession(frame({ rev: 1 }));
    expect(voiceSessionsStore.getState().get(CH)?.rev).toBe(1);
  });
});

describe("voice channel session routes", () => {
  afterEach(() => {
    voiceStore.setState((prev) => ({ ...prev, voiceUsers: new Map() }));
  });

  it("applies a frame and prunes against the voice roster", () => {
    voiceStore.setState((prev) => ({
      ...prev,
      voiceUsers: new Map([
        [CH, new Map([[2, user(2)]])],
        [11, new Map()],
      ]),
    }));
    handleVoiceChannelSession(frame());
    handleVoiceChannelSession(frame({ channel_id: 11 }));
    handleVoiceChannelSession(frame({ channel_id: 12 }));
    pruneEmptyVoiceSessions();
    expect([...voiceSessionsStore.getState().keys()]).toEqual([CH]);
  });
});

describe("voice row session chrome", () => {
  const sessions = (s: VoiceChannelSession) => new Map([[CH, s]]);

  it("shows the timer and the status with its setter only while the channel is occupied", () => {
    const model = voiceChannelChrome(
      channel(),
      inputs({ sessions: sessions(session({ status: "raid", statusBy: 2 })) }),
    );
    expect(model.timerStartedAtMs).toBe(1_000);
    expect(model.status).toEqual({ text: "raid", title: "raid (set by Ana)", editable: false });

    const empty = voiceChannelChrome(
      channel(),
      inputs({ voiceUsers: new Map(), sessions: sessions(session({ status: "raid" })) }),
    );
    expect(empty.timerStartedAtMs).toBeUndefined();
    expect(empty.status).toBeUndefined();
  });

  it("offers an empty prompt only to someone in the channel", () => {
    const joined = voiceChannelChrome(
      channel(),
      inputs({ currentChannelId: CH, sessions: sessions(session()) }),
    );
    expect(joined.status).toMatchObject({ text: "", editable: true });
    expect(
      voiceChannelChrome(channel(), inputs({ sessions: sessions(session()) })).status,
    ).toBeUndefined();
    expect(voiceChannelChrome(channel(), inputs()).timerStartedAtMs).toBeUndefined();
  });

  it("is not editable while the socket is down", () => {
    const down = voiceChannelChrome(
      channel(),
      inputs({
        currentChannelId: CH,
        connectionStatus: "reconnecting",
        sessions: sessions(session({ status: "raid", statusBy: 2 })),
      }),
    );
    expect(down.status?.editable).toBe(false);
    const empty = voiceChannelChrome(
      channel(),
      inputs({
        currentChannelId: CH,
        connectionStatus: "reconnecting",
        sessions: sessions(session()),
      }),
    );
    expect(empty.status).toBeUndefined();
  });

  it("draws and patches the timer and the line in the order a fresh draw has", () => {
    // The timer text reads the clock on every draw; a real clock can tick to the
    // next second between the patch and the fresh draw it is compared with.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(66_000);
    onTestFinished(() => void vi.useRealTimers());
    const off = voiceChannelChrome(channel(), inputs());
    const on = voiceChannelChrome(
      channel(),
      inputs({
        currentChannelId: CH,
        sessions: sessions(session({ status: "raid", statusBy: 2 })),
      }),
    );
    const wrapper = drawVoiceChannelChrome(off);
    expect(wrapper.querySelector(".ch-timer")).toBeNull();

    patchVoiceChannelChrome(wrapper, on);
    expect(wrapper.innerHTML).toBe(drawVoiceChannelChrome(on).innerHTML);
    const timer = wrapper.querySelector<HTMLElement>(".channel-item > .ch-timer");
    expect(timer?.dataset.startedAt).toBe("1000");
    expect(wrapper.querySelector("button.ch-voice-status")?.textContent).toBe("raid");
    expect(timer?.textContent).toBe("1:05");

    patchVoiceChannelChrome(wrapper, off);
    expect(wrapper.querySelector(".ch-timer")).toBeNull();
    expect(wrapper.querySelector(".ch-voice-status")).toBeNull();
  });
});

describe("voice timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("formats the time since the start", () => {
    expect(voiceTimerText(1_000, 66_000)).toBe("1:05");
    expect(voiceTimerText(0, 3_725_000)).toBe("1:02:05");
  });

  it("ticks while a timer is drawn, stops when none is left, and for good on abort", () => {
    const el = document.createElement("div");
    el.innerHTML = `<span class="ch-timer" data-started-at="10000">0:00</span>`;
    const wrappers = new Map([[CH, { el }]]);
    const life = new AbortController();
    const ticker = createVoiceTimerTicker(wrappers, life.signal);
    ticker.ensure();
    ticker.ensure();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(3_000);
    expect(el.textContent).toBe("0:03");

    el.innerHTML = "";
    vi.advanceTimersByTime(1_000);
    expect(vi.getTimerCount()).toBe(0);

    ticker.ensure();
    life.abort();
    expect(vi.getTimerCount()).toBe(0);
    ticker.ensure();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("voice status editor", () => {
  function open(current: string) {
    const host = document.createElement("div");
    const line = document.createElement("button");
    line.className = "ch-voice-status";
    host.appendChild(line);
    document.body.appendChild(host);
    const onSave = vi.fn();
    const onClose = vi.fn();
    const life = new AbortController();
    openVoiceStatusEditor(line, { current, onSave, onClose, signal: life.signal });
    const input = host.querySelector<HTMLInputElement>("input")!;
    return { host, input, onSave, onClose, life };
  }
  const key = (input: HTMLInputElement, k: string, init: KeyboardEventInit = {}) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("replaces the line with a focused field capped at 128 that saves trimmed text on Enter", () => {
    const { input, onSave, onClose } = open("old");
    expect(document.activeElement).toBe(input);
    expect(input.maxLength).toBe(128);
    expect(input.value).toBe("old");
    input.value = "  raid night ";
    key(input, "Enter");
    expect(onSave).toHaveBeenCalledWith("raid night");
    expect(onClose).toHaveBeenCalledTimes(1);
    input.dispatchEvent(new FocusEvent("blur"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("an empty field clears, an unchanged one sends nothing, and Escape cancels", () => {
    const cleared = open("old");
    cleared.input.value = "  ";
    key(cleared.input, "Enter");
    expect(cleared.onSave).toHaveBeenCalledWith("");

    const same = open("old");
    key(same.input, "Enter");
    expect(same.onSave).not.toHaveBeenCalled();
    expect(same.onClose).toHaveBeenCalledTimes(1);

    const esc = open("old");
    esc.input.value = "new";
    key(esc.input, "Escape");
    expect(esc.onSave).not.toHaveBeenCalled();
    expect(esc.onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter and Escape while an input method composes, and keeps keys off the row", () => {
    const { host, input, onSave, onClose } = open("");
    const rowKey = vi.fn();
    host.addEventListener("keydown", rowKey);
    input.value = "x";
    key(input, "Enter", { isComposing: true });
    key(input, "Escape", { keyCode: 229 });
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(rowKey).not.toHaveBeenCalled();
  });
});

describe("voice status line binding", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("opens the editor on the editable line, sends the status, and redraws on close", () => {
    let model = voiceChannelChrome(
      channel(),
      inputs({ currentChannelId: CH, sessions: new Map([[CH, session()]]) }),
    );
    const wrapper = drawVoiceChannelChrome(model);
    document.body.appendChild(wrapper);
    const onSave = vi.fn();
    const life = new AbortController();
    bindVoiceStatusLine(wrapper, CH, { chrome: () => model, onSave, signal: life.signal });

    wrapper.querySelector<HTMLElement>("button.ch-voice-status")!.click();
    const input = wrapper.querySelector<HTMLInputElement>(".ch-voice-status.editing input")!;
    input.value = "raid";
    model = voiceChannelChrome(
      channel(),
      inputs({
        currentChannelId: CH,
        sessions: new Map([[CH, session({ status: "raid", statusBy: 2, rev: 2 })]]),
      }),
    );
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(onSave).toHaveBeenCalledWith(CH, "raid");
    expect(wrapper.querySelector(".editing")).toBeNull();
    const line = wrapper.querySelector<HTMLElement>("button.ch-voice-status");
    expect(line?.textContent).toBe("raid");
    expect(document.activeElement).toBe(line);
    life.abort();
  });

  it("drops an open editor without saving when the line stops being editable", () => {
    const joined = voiceChannelChrome(
      channel(),
      inputs({
        currentChannelId: CH,
        sessions: new Map([[CH, session({ status: "raid", statusBy: 2 })]]),
      }),
    );
    let model = joined;
    const wrapper = drawVoiceChannelChrome(model);
    document.body.appendChild(wrapper);
    const onSave = vi.fn();
    const life = new AbortController();
    bindVoiceStatusLine(wrapper, CH, { chrome: () => model, onSave, signal: life.signal });
    wrapper.querySelector<HTMLElement>("button.ch-voice-status")!.click();
    expect(wrapper.querySelector(".editing")).not.toBeNull();

    patchVoiceChannelChrome(wrapper, joined);
    expect(wrapper.querySelector(".editing")).not.toBeNull();

    model = voiceChannelChrome(
      channel(),
      inputs({ sessions: new Map([[CH, session({ status: "raid", statusBy: 2 })]]) }),
    );
    patchVoiceChannelChrome(wrapper, model);
    expect(wrapper.querySelector(".editing")).toBeNull();
    expect(wrapper.querySelector("div.ch-voice-status")?.textContent).toBe("raid");
    expect(onSave).not.toHaveBeenCalled();
    life.abort();
  });

  it("does nothing on a line that is not editable or without a sender", () => {
    const model = voiceChannelChrome(
      channel(),
      inputs({ sessions: new Map([[CH, session({ status: "raid", statusBy: 2 })]]) }),
    );
    const wrapper = drawVoiceChannelChrome(model);
    const life = new AbortController();
    bindVoiceStatusLine(wrapper, CH, { chrome: () => model, onSave: vi.fn(), signal: life.signal });
    wrapper.querySelector<HTMLElement>(".ch-voice-status")!.click();
    expect(wrapper.querySelector(".editing")).toBeNull();

    const joined = voiceChannelChrome(
      channel(),
      inputs({ currentChannelId: CH, sessions: new Map([[CH, session()]]) }),
    );
    const bare = drawVoiceChannelChrome(joined);
    bindVoiceStatusLine(bare, CH, { chrome: () => joined, onSave: undefined, signal: life.signal });
    bare.querySelector<HTMLElement>("button.ch-voice-status")!.click();
    expect(bare.querySelector(".editing")).toBeNull();
    life.abort();
  });
});

describe("sendVoiceStatus", () => {
  afterEach(() => {
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "disconnected" }));
  });

  it("sends voice_status_set only while the socket is connected", () => {
    const send = vi.fn();
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "reconnecting" }));
    sendVoiceStatus({ send }, CH, "raid");
    expect(send).not.toHaveBeenCalled();
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" }));
    sendVoiceStatus({ send }, CH, "raid");
    expect(send).toHaveBeenCalledWith({
      type: "voice_status_set",
      payload: { channel_id: CH, status: "raid" },
    });
  });
});
