import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RoomEvent, type Room } from "livekit-client";
import { attachRecorder } from "@lib/diagnostics/eventSink";
import { attachVoiceEventLog, recordVoiceLeft } from "./voiceEventLog";

type Handler = (...args: unknown[]) => void;

class FakeMedia extends EventTarget {
  constructor(private readonly deviceId: string) {
    super();
  }
  getSettings(): MediaTrackSettings {
    return { deviceId: this.deviceId, width: 1280, height: 720, frameRate: 30 };
  }
  getConstraints(): MediaTrackConstraints {
    return { width: { ideal: 1280 } };
  }
}

function fakeTrack(media: FakeMedia) {
  const handlers = new Map<string, Handler>();
  return {
    mediaStreamTrack: media as unknown as MediaStreamTrack,
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    off: (event: string) => handlers.delete(event),
    emit: (event: string) => handlers.get(event)?.(),
    handlers,
  };
}

function fakeRoom() {
  const listeners = new Map<string, Handler[]>();
  const room = {
    once: (event: string, fn: Handler) => listeners.set(`once:${event}`, [fn]),
  };
  const onRoom = (_room: Room, event: string, fn: Handler): void => {
    listeners.set(event, [...(listeners.get(event) ?? []), fn]);
  };
  const fire = (event: string, ...args: unknown[]): void => {
    for (const fn of listeners.get(event) ?? []) fn(...args);
    for (const fn of listeners.get(`once:${event}`) ?? []) fn(...args);
  };
  return { room: room as unknown as Room, onRoom, fire };
}

const stream = (readyState: string) => ({ getAudioTracks: () => [{ readyState }] });
const pubs = (...list: object[]) => ({
  audioTrackPublications: new Map(list.map((pub, i) => [String(i), pub])),
});

describe("voice event log", () => {
  let seen: { code: string; fields: Readonly<Record<string, unknown>> }[];
  let detach: () => void;
  beforeEach(() => {
    seen = [];
    detach = attachRecorder((code, fields) => seen.push({ code, fields }));
  });
  afterEach(() => detach());

  it("follows the camera onto the new track the SDK makes after a restart", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const first = new FakeMedia("cam-a");
    const track = fakeTrack(first);
    const pub = { source: "camera", trackSid: "TR_1", track, mimeType: "video/VP8" };
    fire(RoomEvent.LocalTrackPublished, pub);

    const second = new FakeMedia("cam-b");
    track.mediaStreamTrack = second as unknown as MediaStreamTrack;
    track.emit("restarted");
    first.dispatchEvent(new Event("mute"));
    second.dispatchEvent(new Event("mute"));

    expect(seen.map((e) => e.code)).toEqual([
      "track.published",
      "camera.started",
      "camera.device_changed",
      "track.replaced",
      "camera.started",
      "camera.muted",
    ]);
    const devices = seen.filter((e) => e.code === "camera.started").map((e) => e.fields.device);
    expect(devices[0]).toMatch(/^[0-9a-f]{8}$/);
    expect(devices[1]).not.toBe(devices[0]);
    expect(JSON.stringify(seen)).not.toContain("cam-a");
  });

  it("does not call turning the camera back on a device change", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const track = fakeTrack(new FakeMedia("cam-a"));
    fire(RoomEvent.LocalTrackPublished, { source: "camera", trackSid: "TR_1", track });
    track.mediaStreamTrack = new FakeMedia("cam-a") as unknown as MediaStreamTrack;
    track.emit("restarted");
    expect(seen.map((e) => e.code)).not.toContain("camera.device_changed");
    expect(seen.map((e) => e.code)).not.toContain("track.replaced");
  });

  it("counts the voices received and the players on the page at your own mute and unmute", () => {
    const { room, onRoom, fire } = fakeRoom();
    const player = (props: object): HTMLAudioElement => {
      const el = document.createElement("audio");
      const all = { paused: false, srcObject: stream("live"), ...props };
      for (const [name, value] of Object.entries(all)) Object.defineProperty(el, name, { value });
      document.body.append(el);
      return el;
    };
    const mic = { source: "microphone", track: {} };
    const shared = { source: "screen_share_audio", track: {} };
    Object.assign(room, {
      remoteParticipants: new Map([
        ["one voice", pubs(mic)],
        ["a voice sent twice", pubs(mic, mic)],
        ["not subscribed", pubs({ source: "microphone" })],
        ["stream sound only", pubs(shared)],
      ]),
    });
    attachVoiceEventLog(room, onRoom as never, () => 6);
    const players = [
      {},
      {},
      {},
      {},
      { volume: 0 },
      { muted: true },
      { paused: true },
      { srcObject: null },
      { srcObject: stream("ended") },
    ].map(player);

    fire(RoomEvent.TrackMuted, { source: "microphone" }, { isLocal: false });
    fire(RoomEvent.TrackMuted, { source: "microphone" }, { isLocal: true });
    fire(RoomEvent.TrackUnmuted, { source: "microphone" }, { isLocal: true });
    for (const el of players) el.remove();

    const fields = {
      voices: 2,
      voice_tracks: 3,
      other_tracks: 1,
      players_audible: 4,
      players_silent: 2,
      boosted: 6,
    };
    expect(seen).toEqual([
      { code: "mic.muted", fields },
      { code: "mic.unmuted", fields },
    ]);
  });

  it("still records the unmute when the count fails", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    // This room has no participant map, as one torn down mid-unmute.
    fire(RoomEvent.TrackUnmuted, { source: "microphone" }, { isLocal: true });
    expect(seen).toEqual([{ code: "mic.unmuted", fields: {} }]);
  });

  it("records the first unmute, which publishes the microphone, but not a muted publish or a reconnect", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const pub = { source: "microphone", trackSid: "TR_1", track: fakeTrack(new FakeMedia("mic")) };
    fire(RoomEvent.LocalTrackPublished, { ...pub, isMuted: true });
    expect(seen.map((e) => e.code)).not.toContain("mic.unmuted");
    fire(RoomEvent.Reconnecting);
    fire(RoomEvent.LocalTrackPublished, { ...pub, isMuted: false });
    expect(seen.map((e) => e.code)).not.toContain("mic.unmuted");
    fire(RoomEvent.Reconnected);
    fire(RoomEvent.LocalTrackPublished, { ...pub, isMuted: false });
    expect(seen.map((e) => e.code)).toContain("mic.unmuted");
  });

  it("records a screen share's start and one stop per publication", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const media = new FakeMedia("screen") as FakeMedia & { getSettings(): MediaTrackSettings };
    const settings = media.getSettings();
    media.getSettings = () => ({ ...settings, displaySurface: "window" });
    const pub = { source: "screen_share", trackSid: "TR_9", track: fakeTrack(media) };
    fire(RoomEvent.LocalTrackPublished, pub);
    fire(RoomEvent.LocalTrackUnpublished, pub);
    fire(RoomEvent.LocalTrackUnpublished, pub);

    expect(seen.filter((e) => e.code.startsWith("share.")).map((e) => e.code)).toEqual([
      "share.started",
      "share.stopped",
    ]);
    expect(seen.find((e) => e.code === "share.started")?.fields).toEqual({
      surface: "window",
      width: 1280,
      height: 720,
      fps: 30,
    });
  });

  it("keeps a share LiveKit republishes while reconnecting out of the share events", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const pub = { source: "screen_share", trackSid: "TR_9", track: fakeTrack(new FakeMedia("s")) };
    fire(RoomEvent.LocalTrackPublished, pub);
    fire(RoomEvent.Reconnecting);
    fire(RoomEvent.LocalTrackUnpublished, pub);
    fire(RoomEvent.LocalTrackPublished, pub);
    fire(RoomEvent.Reconnected);
    expect(seen.filter((e) => e.code.startsWith("share.")).map((e) => e.code)).toEqual([
      "share.started",
    ]);
  });

  it("tells a new default microphone apart, and the same mic picked by id is no change", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const mic = (id: string, label: string) => {
      const media = new FakeMedia(id) as FakeMedia & { label: string };
      media.label = label;
      return media as unknown as MediaStreamTrack;
    };
    const track = fakeTrack(new FakeMedia("x"));
    track.mediaStreamTrack = mic("default", "Headset");
    fire(RoomEvent.LocalTrackPublished, { source: "microphone", trackSid: "TR_3", track });
    track.mediaStreamTrack = mic("default", "Speakerphone");
    track.emit("restarted");
    track.mediaStreamTrack = mic("id-speaker", "Speakerphone");
    track.emit("restarted");
    expect(seen.filter((e) => e.code === "mic.device_changed")).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(/Headset|Speaker/);
  });

  it("records leaving with the channel as a pseudonym, never its name", () => {
    recordVoiceLeft({ name: "voice-7" } as unknown as Room);
    expect(seen.map((e) => e.code)).toEqual(["voice.left"]);
    expect(seen[0]!.fields.channel).toMatch(/^c\d+$/);
    expect(JSON.stringify(seen)).not.toContain("voice-7");
  });

  it("releases the track listeners when the room disconnects without app listeners", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const media = new FakeMedia("cam");
    const track = fakeTrack(media);
    fire(RoomEvent.LocalTrackPublished, { source: "camera", trackSid: "TR_1", track });
    fire(RoomEvent.Disconnected, 1);
    seen.length = 0;
    media.dispatchEvent(new Event("ended"));
    expect(seen).toEqual([]);
    expect(track.handlers.has("restarted")).toBe(false);
  });

  it("never lets a recording failure escape into the room's handlers", () => {
    const { room, onRoom, fire } = fakeRoom();
    attachVoiceEventLog(room, onRoom as never);
    const broken = { source: "camera", trackSid: "TR_2", track: { on: () => undefined } };
    expect(() => fire(RoomEvent.LocalTrackPublished, broken)).not.toThrow();
  });
});
