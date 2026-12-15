import { afterEach, describe, expect, it } from "vitest";
import { RemoteTrackPublication, Track, TrackEvent } from "livekit-client";
import {
  applyVideoFec,
  FEC_MODE_ADAPTIVE,
  FEC_MODE_OFF,
  onVideoFec,
  resetVideoFec,
  videoFecMode,
  videoFecSetting,
} from "./videoFec";
import type { Payload } from "../connection/dispatchContext";

function authOk(settings?: Record<string, unknown>): Payload<"auth_ok"> {
  return { server_settings: settings } as unknown as Payload<"auth_ok">;
}

describe("videoFec", () => {
  afterEach(resetVideoFec);

  it("is off until a server turns it on, and a server that states none is off", () => {
    expect(videoFecMode()).toBe(FEC_MODE_OFF);
    videoFecSetting.fromAuthOk(authOk({ voice_video_fec_enabled: true }));
    expect(videoFecMode()).toBe(FEC_MODE_ADAPTIVE);
    videoFecSetting.fromAuthOk(authOk({ voice_text_chat_enabled: true }));
    expect(videoFecMode()).toBe(FEC_MODE_OFF);
    videoFecSetting.fromAuthOk(authOk(undefined));
    expect(videoFecMode()).toBe(FEC_MODE_OFF);
  });

  it("follows a save, and ignores a value it cannot use", () => {
    videoFecSetting.fromFrame(true);
    expect(videoFecMode()).toBe(FEC_MODE_ADAPTIVE);
    videoFecSetting.fromFrame("false");
    expect(videoFecMode()).toBe(FEC_MODE_ADAPTIVE);
    videoFecSetting.fromFrame(false);
    expect(videoFecMode()).toBe(FEC_MODE_OFF);
  });

  it("tells listeners only on a change, and a session reset turns it off", () => {
    let heard = 0;
    const off = onVideoFec(() => heard++);
    expect(applyVideoFec(true)).toBe(true);
    expect(applyVideoFec(true)).toBe(false);
    resetVideoFec();
    expect(videoFecMode()).toBe(FEC_MODE_OFF);
    off();
    applyVideoFec(true);
    expect(heard).toBe(2);
  });
});

/** A received track as setTrack needs it. */
const fakeTrack = () => ({
  on: () => undefined,
  off: () => undefined,
  detach: () => [],
  stopMonitor: () => undefined,
});

// The patched livekit-client (patches/livekit-client+2.26.3.patch) carries the
// mode in the track's signal update.
describe("RemoteTrackPublication.setFECProtection", () => {
  /** What the tests read of the signal message. */
  interface SentSettings {
    readonly fec?: { readonly mode: number };
  }

  function publication(kind: Track.Kind) {
    const info = { sid: "TR_1", name: "cam" };
    const pub = new RemoteTrackPublication(
      kind,
      info as unknown as ConstructorParameters<typeof RemoteTrackPublication>[1],
      true,
    );
    const sent: SentSettings[] = [];
    pub.on(TrackEvent.UpdateSettings, (s: SentSettings) => sent.push(s));
    return { pub, sent };
  }

  it("asks at once while subscribed, then with every later update", () => {
    const { pub, sent } = publication(Track.Kind.Video);
    Object.defineProperty(pub, "isSubscribed", { get: () => true });
    pub.setFECProtection(FEC_MODE_ADAPTIVE);
    pub.setFECProtection(FEC_MODE_ADAPTIVE);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.fec?.mode).toBe(FEC_MODE_ADAPTIVE);
    pub.emitTrackUpdate();
    expect(sent[1]?.fec?.mode).toBe(FEC_MODE_ADAPTIVE);
    pub.setFECProtection(FEC_MODE_OFF);
    expect(sent[2]?.fec).toBeDefined();
    expect(sent[2]?.fec?.mode).toBe(FEC_MODE_OFF);
  });

  it("states the mode again when the same publication is subscribed again", () => {
    const { pub, sent } = publication(Track.Kind.Video);
    const setTrack = (track: unknown) =>
      (pub as unknown as { setTrack(t: unknown): void }).setTrack(track);
    setTrack(fakeTrack());
    pub.setFECProtection(FEC_MODE_ADAPTIVE);
    expect(sent).toHaveLength(1);
    setTrack(undefined);
    setTrack(fakeTrack());
    expect(sent).toHaveLength(2);
    expect(sent[1]?.fec?.mode).toBe(FEC_MODE_ADAPTIVE);
  });

  it("waits for the subscription, sends nothing before a mode is chosen, and skips audio", () => {
    const { pub, sent } = publication(Track.Kind.Video);
    pub.emitTrackUpdate();
    expect(sent[0]?.fec).toBeUndefined();
    pub.setFECProtection(FEC_MODE_ADAPTIVE);
    expect(sent).toHaveLength(1);
    pub.emitTrackUpdate();
    expect(sent[1]?.fec?.mode).toBe(FEC_MODE_ADAPTIVE);

    const audio = publication(Track.Kind.Audio);
    Object.defineProperty(audio.pub, "isSubscribed", { get: () => true });
    audio.pub.setFECProtection(FEC_MODE_ADAPTIVE);
    audio.pub.emitTrackUpdate();
    expect(audio.sent).toHaveLength(1);
    expect(audio.sent[0]?.fec).toBeUndefined();
  });
});
