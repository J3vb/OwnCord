// Remember muted streams: a stream mute is saved per user per server while the
// setting is on, read back after a full cleanup, and ignored while it is off.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as logMock from "../helpers/loggerMock";
import * as voiceSession from "../helpers/voiceSessionMock";

const { prefs } = vi.hoisted(() => ({ prefs: new Map<string, unknown>() }));

vi.mock("@lib/prefs/preferences", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lib/prefs/preferences")>()),
  loadPref: (key: string, def: unknown) => (prefs.has(key) ? prefs.get(key) : def),
  savePref: (key: string, val: unknown) => void prefs.set(key, val),
}));
vi.mock("@lib/logger", () => logMock.loggerMock());
vi.mock("livekit-client", () => ({
  RoomEvent: {},
  Track: { Source: { Microphone: "microphone", ScreenShareAudio: "screen_share_audio" } },
}));

const voice = { localDeafened: false, currentChannelId: null as number | null };
vi.mock("@stores/voice.store", () => ({ voiceStore: { getState: () => voice } }));
vi.mock("../../src/features/voice/livekitSession", () =>
  voiceSession.withOverrides({
    parseUserId: (identity: string) => Number(/^user-(\d+)$/.exec(identity)?.[1] ?? 0),
  }),
);

import { AudioElements, setAudioVolumeHost } from "../../src/features/voice/audioElements";
import { userStreamMuteKey } from "../../src/lib/voice/audioVolumePrefs";

let elements: AudioElements;
beforeEach(() => {
  prefs.clear();
  voice.localDeafened = false;
  setAudioVolumeHost("a.example.com");
  elements = new AudioElements();
});

describe("remember muted streams", () => {
  it("scopes the key to the user and the server", () => {
    expect(userStreamMuteKey(7)).toBe("userStreamMute_7:a.example.com");
    setAudioVolumeHost(null);
    expect(userStreamMuteKey(7)).toBe("userStreamMute_7");
  });

  it("restores a saved mute after a full cleanup when on", () => {
    prefs.set("rememberMutedStreams", true);
    elements.muteScreenshareAudio(42, true);
    expect(prefs.get(userStreamMuteKey(42))).toBe(true);
    elements.cleanupAllAudioElementsFull();
    expect(elements.getScreenshareAudioMuted(42)).toBe(true);
    expect(elements.getScreenshareGain(42)).toBe(0);
  });

  it("forgets the mute once the stream is unmuted", () => {
    prefs.set("rememberMutedStreams", true);
    elements.muteScreenshareAudio(42, true);
    elements.muteScreenshareAudio(42, false);
    elements.cleanupAllAudioElementsFull();
    expect(elements.getScreenshareAudioMuted(42)).toBe(false);
  });

  it("saves nothing while off, and ignores a saved mute", () => {
    elements.muteScreenshareAudio(42, true);
    expect(prefs.has(userStreamMuteKey(42))).toBe(false);
    prefs.set(userStreamMuteKey(7), true);
    expect(elements.getScreenshareAudioMuted(7)).toBe(false);
    prefs.set("rememberMutedStreams", true);
    expect(elements.getScreenshareAudioMuted(7)).toBe(true);
    prefs.set("rememberMutedStreams", false);
    elements.cleanupAllAudioElementsFull();
    expect(elements.getScreenshareAudioMuted(7)).toBe(false);
    expect(elements.getScreenshareGain(7)).toBe(1);
  });

  it("keeps a restored mute for the session when the setting turns off", () => {
    prefs.set("rememberMutedStreams", true);
    prefs.set(userStreamMuteKey(7), true);
    expect(elements.getScreenshareAudioMuted(7)).toBe(true);
    prefs.set("rememberMutedStreams", false);
    expect(elements.getScreenshareAudioMuted(7)).toBe(true);
    expect(elements.getScreenshareGain(7)).toBe(0);
  });

  it("keeps the same user id on two servers apart", () => {
    prefs.set("rememberMutedStreams", true);
    elements.muteScreenshareAudio(42, true);
    elements.cleanupAllAudioElementsFull();
    setAudioVolumeHost("b.example.com");
    expect(elements.getScreenshareAudioMuted(42)).toBe(false);
    setAudioVolumeHost("a.example.com");
    expect(elements.getScreenshareAudioMuted(42)).toBe(true);
  });

  it("attaches a remembered stream's audio muted", () => {
    prefs.set("rememberMutedStreams", true);
    prefs.set(userStreamMuteKey(42), true);
    const el = document.createElement("audio");
    const track = { kind: "audio", sid: "t1", detach: vi.fn(() => [el]), attach: vi.fn(() => el) };
    elements.handleTrackSubscribedAudio(
      track as never,
      { source: "screen_share_audio", setSubscribed: vi.fn() } as never,
      { identity: "user-42", setVolume: vi.fn() } as never,
    );
    expect(el.muted).toBe(true);
  });
});
