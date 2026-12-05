import { describe, it, expect, vi, beforeEach } from "vitest";
import type { VoiceRoom } from "@lib/voice/voiceRoom";

const store = vi.hoisted(() => ({
  localMuted: false,
  localDeafened: false,
  localServerMuted: false,
  inAfkChannel: false,
  listenOnly: false,
  localCamera: false,
  localScreenshare: false,
  localMusic: false,
}));
const gate = vi.hoisted(() => ({ gated: false }));
vi.mock("livekit-client", async () =>
  (await import("../../../tests/helpers/livekitTrackMock")).livekitTrackMock(),
);
vi.mock("../../stores/voice.store", () => ({
  voiceStore: { getState: () => store },
  setLocalMuted: vi.fn((muted: boolean) => {
    store.localMuted = muted;
  }),
  setGrantMuted: vi.fn(),
  setShareDenied: vi.fn(),
  setCameraDenied: vi.fn(),
}));
vi.mock("./deviceManager", () => ({ isMicPolicyGated: () => gate.gated || store.localMuted }));

import { setGrantMuted, setLocalMuted } from "../../stores/voice.store";
import {
  dropDenied,
  holdForGrant,
  refuseUnmute,
  syncSpeak,
  type SpeakGrantHost,
} from "./grantSync";

// livekit-client proto sources: camera 1, microphone 2, screen share 3, screen share audio 4.
const DENIED = [1, 3];
const GRANTED = [1, 2, 3];

function room(sources: number[]): VoiceRoom {
  return {
    localParticipant: { permissions: { canPublish: true, canPublishSources: sources } },
  } as unknown as VoiceRoom;
}

function setup(r: VoiceRoom) {
  let pending: VoiceRoom | null = null;
  const send = vi.fn();
  const onError = vi.fn();
  const host: SpeakGrantHost = {
    getWs: () =>
      ({ getState: () => "connected", send }) as unknown as ReturnType<SpeakGrantHost["getWs"]>,
    getCurrentChannelId: () => 5,
    getPendingMicrophoneRoom: () => pending,
    setPendingMicrophoneRoom: (next) => {
      pending = next;
    },
    getOnError: () => onError,
  };
  return {
    host,
    send,
    onError,
    getPending: () => pending,
    grant: (sources: number[]) => {
      (r.localParticipant as unknown as { permissions: unknown }).permissions = {
        canPublish: true,
        canPublishSources: sources,
      };
    },
  };
}

beforeEach(() => {
  Object.assign(store, {
    localMuted: false,
    localDeafened: false,
    localServerMuted: false,
    inAfkChannel: false,
    listenOnly: false,
    localCamera: false,
    localScreenshare: false,
    localMusic: false,
  });
  gate.gated = false;
  vi.mocked(setLocalMuted).mockClear();
});

describe("holdForGrant", () => {
  it("remembers the room while the grant withholds the microphone", () => {
    const r = room(DENIED);
    const { host, getPending } = setup(r);
    expect(holdForGrant(r, host)).toBe(true);
    expect(getPending()).toBe(r);
  });

  it("does not wait once the grant allows the microphone, or while deafened", () => {
    const granted = room(GRANTED);
    const made = setup(granted);
    expect(holdForGrant(granted, made.host)).toBe(false);
    expect(holdForGrant(null, made.host)).toBe(false);
    store.localDeafened = true;
    const denied = room(DENIED);
    const other = setup(denied);
    expect(holdForGrant(denied, other.host)).toBe(false);
    expect(other.getPending()).toBeNull();
  });
});

describe("syncSpeak", () => {
  it("mutes an open mic when the grant drops it, announces nothing, and waits for the grant", () => {
    const r = room(DENIED);
    const { host, send, getPending } = setup(r);
    syncSpeak(r, host);
    expect(setLocalMuted).toHaveBeenLastCalledWith(true);
    expect(setGrantMuted).toHaveBeenLastCalledWith(true);
    expect(send).not.toHaveBeenCalled();
    expect(getPending()).toBe(r);
  });

  it("unmutes again when Speak comes back, with no toggle", () => {
    const r = room(DENIED);
    const { host, send, getPending, grant } = setup(r);
    syncSpeak(r, host);
    grant(GRANTED);
    syncSpeak(r, host);
    expect(setLocalMuted).toHaveBeenLastCalledWith(false);
    expect(send).toHaveBeenLastCalledWith({ type: "voice_mute", payload: { muted: false } });
    // Left for the lifecycle handler, which reopens the mic for the room that was waiting.
    expect(getPending()).toBe(r);
  });

  it("leaves a user's own mute alone when Speak is lost or returns", () => {
    store.localMuted = true;
    const r = room(DENIED);
    const { host, send, getPending, grant } = setup(r);
    syncSpeak(r, host);
    grant(GRANTED);
    syncSpeak(r, host);
    expect(setLocalMuted).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(getPending()).toBeNull();
  });

  it("leaves a listen-only call alone", () => {
    store.listenOnly = true;
    const r = room(DENIED);
    const { host, getPending } = setup(r);
    syncSpeak(r, host);
    expect(setLocalMuted).not.toHaveBeenCalled();
    expect(getPending()).toBeNull();
  });

  it("keeps a moderator's mute that landed while Speak was gone", () => {
    const r = room(DENIED);
    const { host, getPending, grant } = setup(r);
    syncSpeak(r, host);
    store.localServerMuted = true;
    grant(GRANTED);
    syncSpeak(r, host);
    expect(setLocalMuted).toHaveBeenCalledTimes(1);
    expect(getPending()).toBeNull();
  });

  it("does not restore a mic that was waiting in another room", () => {
    const r = room(GRANTED);
    const { host, send, getPending } = setup(r);
    host.setPendingMicrophoneRoom(room(GRANTED));
    store.localMuted = true;
    syncSpeak(r, host);
    expect(setLocalMuted).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(getPending()).not.toBeNull();
  });
});

describe("refuseUnmute", () => {
  it("refuses while Speak is missing and says why", () => {
    const r = room(DENIED);
    const { host, onError } = setup(r);
    expect(refuseUnmute(r, host)).toBe(true);
    expect(onError).toHaveBeenCalledWith("You don't have permission to speak here");
  });

  it("lets an unmute through with the grant or outside a call", () => {
    const r = room(GRANTED);
    const { host, onError } = setup(r);
    expect(refuseUnmute(r, host)).toBe(false);
    expect(refuseUnmute(null, host)).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("dropDenied", () => {
  it("stops only the media the grant no longer carries", () => {
    store.localCamera = true;
    store.localScreenshare = true;
    store.localMusic = true;
    const disableCamera = vi.fn(async () => {});
    const disableScreenshare = vi.fn(async () => {});
    const stopMusic = vi.fn();
    dropDenied(room([2, 3]), { disableCamera, disableScreenshare }, stopMusic);
    expect(disableCamera).toHaveBeenCalledTimes(1);
    expect(disableScreenshare).not.toHaveBeenCalled();
    expect(stopMusic).toHaveBeenCalledTimes(1);
  });
});
