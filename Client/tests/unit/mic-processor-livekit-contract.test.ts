// The one boundary every sender swap goes through is livekit-client's own
// choice of track: `LocalTrack.mediaStreamTrack` is the processor's output
// while a processor is attached, and its restart keeps the processor. This
// drives the real LocalAudioTrack (jsdom, fake capture and sender) through
// each path that used to put the raw capture track on the sender, and checks
// that the sender only ever received the processor's gated output.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
import { LocalAudioTrack, Track, TrackEvent } from "livekit-client";
import { createMicProcessor, type MicProcessor } from "../../src/lib/voice/micProcessor";
import { AudioPipeline } from "../../src/lib/voice/audioPipeline";
import { MIC_IDLE_GRACE_MS } from "../../src/lib/voice/micIdle";
import { savePref } from "../../src/lib/prefs/preferences";
import {
  FakeAudioContext,
  FakeAudioWorkletNode,
  FakeMediaStream,
  fakeMediaStreamTrack,
  installFakeAudio,
} from "../helpers/fakeAudioContext";

vi.mock("@lib/logger", () => loggerMock());

let captures = 0;
function stubCapture(): void {
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: {
      getUserMedia: vi.fn(
        async () => new FakeMediaStream([fakeMediaStreamTrack(`mic-${++captures}`)]),
      ),
      enumerateDevices: vi.fn(async () => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
}

function fakeSender() {
  return {
    track: null as MediaStreamTrack | null,
    transport: { state: "connected" },
    replaceTrack: vi.fn(async function (this: { track: MediaStreamTrack | null }, t) {
      this.track = t;
    }),
  };
}

/** The processor's own context (the track's constructor opens another one
 *  for livekit-client's silence check). */
const contextOf = (track: LocalAudioTrack): FakeAudioContext =>
  (track.getProcessor() as unknown as MicProcessor).context as unknown as FakeAudioContext;

/** A microphone LocalAudioTrack as setMicrophoneEnabled would have created it. */
function micTrack(): LocalAudioTrack {
  const track = new LocalAudioTrack(fakeMediaStreamTrack(`mic-${++captures}`), undefined, false);
  track.source = Track.Source.Microphone;
  // Room.publishDefaults.stopMicTrackOnMute: a mute stops the capture and an
  // unmute reacquires the device — the restart path a push-to-talk press used
  // to take on every key-down.
  track.stopOnMute = true;
  return track;
}

describe("mic processor on livekit-client's LocalAudioTrack", () => {
  beforeEach(() => {
    captures = 0;
    installFakeAudio();
    stubCapture();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("publishes the processor's output, and keeps it on the sender through every SDK restart path", async () => {
    const track = micTrack();
    const pipeline = new AudioPipeline();
    await pipeline.attach(track);
    const ctx = contextOf(track);
    const processed = ctx.outputTrack;
    expect(track.getProcessor()?.processedTrack).toBe(processed);

    // What publishTrack / a full-reconnect republish hands the new sender.
    expect(track.mediaStreamTrack).toBe(processed);

    const sender = fakeSender();
    track.sender = sender as unknown as RTCRtpSender;
    const rawTracks = () =>
      sender.replaceTrack.mock.calls.map(([t]) => t).filter((t) => t !== processed);

    // A processing toggle (echo cancellation / noise suppression / AGC).
    await track.restartTrack({ echoCancellation: false });
    expect(track.mediaStreamTrack).toBe(processed);
    expect(rawTracks()).toEqual([]);

    // An input device switch, and the device-ended restart (same restart).
    await track.setDeviceId({ exact: "usb-mic" });
    expect(track.mediaStreamTrack).toBe(processed);
    expect(rawTracks()).toEqual([]);

    // A user mute and unmute: the capture stops and is reacquired.
    await track.mute();
    await track.unmute();
    expect(track.mediaStreamTrack).toBe(processed);
    expect(rawTracks()).toEqual([]);

    // The SDK restarted the capture each time and the processor followed it.
    expect(captures).toBeGreaterThanOrEqual(4);
    expect(ctx.latest("source").track).toBe(
      (track as unknown as { _mediaStreamTrack: MediaStreamTrack })._mediaStreamTrack,
    );
    expect(sender.replaceTrack).toHaveBeenCalled();
    // One processor for the track's life: no graph was rebuilt.
    expect(contextOf(track)).toBe(ctx);
  });

  it("restarts without an audioContext, as the SDK's restart call site sends none", async () => {
    const processor = createMicProcessor();
    await processor.init({
      kind: Track.Kind.Audio,
      track: fakeMediaStreamTrack("mic-a"),
    } as never);
    const before = processor.processedTrack;

    await processor.restart({
      kind: Track.Kind.Audio,
      track: fakeMediaStreamTrack("mic-b"),
    } as never);

    expect(processor.processedTrack).toBe(before);
    const ctx = processor.context as unknown as FakeAudioContext;
    expect(ctx.latest("source").track.id).toBe("mic-b");
  });

  it("keeps the push-to-talk gate closed on the output across a mute/unmute restart", async () => {
    savePref("inputMode", "ptt");
    savePref("pttVk", 0x41);
    const track = micTrack();
    const pipeline = new AudioPipeline(() => true);
    pipeline.setPttGated(true);
    await pipeline.attach(track);
    const ctx = contextOf(track);
    // The output gain (the entry gain is unity, before the chain).
    const gain = ctx.nodes.filter((n) => n.kind === "gain")[1]!.gain;
    expect(gain.value).toBe(0);

    await track.mute();
    await track.unmute();

    expect(gain.value).toBe(0);
    expect(track.mediaStreamTrack).toBe(ctx.outputTrack);
    pipeline.setPttGated(false);
    expect(gain.value).toBe(1);
  });
});

const vadNode = (): FakeAudioWorkletNode =>
  FakeAudioWorkletNode.instances.findLast((w) => w.name === "vad-processor")!;
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe("a muted microphone's processor", () => {
  beforeEach(() => {
    captures = 0;
    installFakeAudio({ worklets: true });
    stubCapture();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("suspends only after a mute outlasts the grace with the gate closed, and resumes before the unmute reopens the capture", async () => {
    const track = micTrack();
    const pipeline = new AudioPipeline();
    const ring: Array<boolean | null> = [];
    pipeline.onGateSpeaking = (speaking) => ring.push(speaking);
    await pipeline.attach(track);
    await settle();
    const ctx = contextOf(track);
    const vad = vadNode();

    // A quick mute and unmute never suspends.
    await track.mute();
    await settle(MIC_IDLE_GRACE_MS - 1);
    await track.unmute();
    await settle(MIC_IDLE_GRACE_MS * 2);
    expect(ctx.suspend).not.toHaveBeenCalled();

    // Muted mid-word: the gate is still open when the grace runs out, so the
    // graph renders the stopped capture's silence until it closes.
    vad.emit({ type: "gate", gated: false });
    await track.mute();
    await settle(MIC_IDLE_GRACE_MS);
    expect(ctx.suspend).not.toHaveBeenCalled();
    vad.emit({ type: "gate", gated: true });
    await settle(MIC_IDLE_GRACE_MS);
    expect(ctx.state).toBe("suspended");

    // An unmute that never lands (the device failed) suspends it again.
    pipeline.wakeMicProcessor();
    expect(ctx.state).toBe("running");
    await settle(MIC_IDLE_GRACE_MS);
    expect(ctx.state).toBe("suspended");
    expect(ctx.suspend).toHaveBeenCalledTimes(2);

    // A device picked while muted waits for the unmute and leaves the
    // suspended graph alone.
    await track.setDeviceId({ exact: "usb-mic" });
    expect(ctx.state).toBe("suspended");

    // MediaControl.enableMicrophone wakes it before the SDK reacquires the
    // device, so the resume overlaps the capture opening.
    const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
    getUserMedia.mockClear();
    pipeline.wakeMicProcessor();
    await track.unmute();
    expect(ctx.state).toBe("running");
    expect(ctx.resume.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      getUserMedia.mock.invocationCallOrder[0]!,
    );
    expect(JSON.stringify(getUserMedia.mock.calls[0])).toContain("usb-mic");
    expect(ctx.latest("source").track).toBe(
      (track as unknown as { _mediaStreamTrack: MediaStreamTrack })._mediaStreamTrack,
    );
    expect(track.mediaStreamTrack).toBe(ctx.outputTrack);
    await settle(MIC_IDLE_GRACE_MS * 2);
    expect(ctx.suspend).toHaveBeenCalledTimes(2);
    // The ring went dark with the gate and nothing relit it across the resume.
    expect(ring.at(-1)).toBe(false);
    expect(ring.filter((speaking) => speaking === true)).toHaveLength(1);
  });

  it("suspends a processor attached to a track that is already muted, as a reconnect while muted does", async () => {
    const track = micTrack();
    await track.mute();
    const pipeline = new AudioPipeline();
    await pipeline.attach(track);
    await settle(MIC_IDLE_GRACE_MS - 1);
    const ctx = contextOf(track);
    expect(ctx.suspend).not.toHaveBeenCalled();
    await settle(1);
    expect(ctx.state).toBe("suspended");

    pipeline.wakeMicProcessor();
    await track.unmute();
    expect(ctx.state).toBe("running");
  });

  it("resumes a suspended graph to stop it on a track swap or leave, and a superseded track never suspends the new one", async () => {
    const first = micTrack();
    const pipeline = new AudioPipeline();
    await pipeline.attach(first);
    await settle();
    const oldCtx = contextOf(first);
    const oldVad = vadNode();
    await first.mute();
    await settle(MIC_IDLE_GRACE_MS);
    expect(oldCtx.state).toBe("suspended");

    // A reconnect republishes on a new track while the old graph is suspended:
    // it runs again before its detector is told to stop, so the stop lands
    // and the context closes without waiting out the stop timeout.
    const second = micTrack();
    await pipeline.attach(second);
    await settle();
    expect(oldCtx.state).toBe("running");
    const stopAt = oldVad.port.postMessage.mock.calls.findIndex(([m]) => m.type === "stop");
    expect(oldCtx.resume.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      oldVad.port.postMessage.mock.invocationCallOrder[stopAt]!,
    );
    oldVad.emit({ type: "stopped" });
    await settle();
    expect(oldCtx.close).toHaveBeenCalled();

    // The old track's mute reaches nothing now.
    expect(first.listenerCount(TrackEvent.Muted)).toBe(0);
    expect(first.listenerCount(TrackEvent.Unmuted)).toBe(0);
    const ctx = contextOf(second);
    first.emit(TrackEvent.Muted, first);
    await settle(MIC_IDLE_GRACE_MS * 2);
    expect(ctx.suspend).not.toHaveBeenCalled();

    // Leaving the call while muted and suspended.
    await second.mute();
    await settle(MIC_IDLE_GRACE_MS);
    expect(ctx.state).toBe("suspended");
    pipeline.teardownAudioPipeline();
    expect(ctx.state).toBe("running");
    vadNode().emit({ type: "stopped" });
    await settle();
    expect(ctx.close).toHaveBeenCalled();
    await settle(MIC_IDLE_GRACE_MS * 2);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
  });
});
