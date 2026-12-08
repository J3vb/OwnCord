import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loggerMock } from "../helpers/loggerMock";
import { Track } from "livekit-client";
import {
  CATCH_UP_MARGIN_S,
  createMicProcessor,
  GATE_LOOKAHEAD_S,
} from "../../src/lib/voice/micProcessor";
import {
  FakeAudioContext,
  FakeAudioWorkletNode,
  fakeMediaStreamTrack,
  installFakeAudio,
} from "../helpers/fakeAudioContext";

vi.mock("@lib/logger", () => loggerMock());

async function started() {
  const processor = createMicProcessor();
  await processor.init({ kind: Track.Kind.Audio, track: fakeMediaStreamTrack("mic") } as never);
  const ctx = processor.context as unknown as FakeAudioContext;
  const [entry, output] = ctx.nodes.filter((n) => n.kind === "gain");
  return { processor, ctx, entry: entry!, output: output! };
}

/** Answer the RNNoise worklet's init once it exists. */
async function ready(): Promise<FakeAudioWorkletNode> {
  await vi.waitFor(() => expect(FakeAudioWorkletNode.instances).toHaveLength(1));
  const node = FakeAudioWorkletNode.instances[0]!;
  node.emit({ type: "ready" });
  return node;
}

describe("createMicProcessor", () => {
  beforeEach(() => {
    installFakeAudio();
    FakeAudioWorkletNode.instances = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it("runs its own 48 kHz context: source → entry → analyser tap, and → delay → gain → output", async () => {
    const { processor, ctx, entry, output } = await started();

    expect(ctx.sampleRate).toBe(48000);
    const source = ctx.latest("source");
    expect(ctx.reaches(source, entry)).toBe(true);
    expect(ctx.reaches(entry, ctx.node("analyser"))).toBe(true);
    expect(ctx.reaches(entry, ctx.node("delay"))).toBe(true);
    expect(ctx.reaches(ctx.node("delay"), output)).toBe(true);
    expect(ctx.reaches(output, ctx.node("destination"))).toBe(true);
    // The detector taps ahead of the delay and gain: it sees the level, not the gate.
    expect(ctx.reaches(ctx.node("analyser"), output)).toBe(false);
    expect(processor.processedTrack).toBe(ctx.outputTrack);
    expect(ctx.node("delay").maxDelay).toBe(0.3);
    processor.setLookahead(GATE_LOOKAHEAD_S);
    processor.setSileroActive(true);
    // The Voice buffer's default.
    expect(ctx.node("delay").delayTime.value).toBe(0.1);
    processor.setLookahead(0);
    expect(ctx.node("delay").delayTime.value).toBe(0);
    processor.setLookahead(GATE_LOOKAHEAD_S);
    processor.setSileroActive(false);
    expect(ctx.node("delay").delayTime.value).toBe(GATE_LOOKAHEAD_S);
  });

  it("retunes the Silero buffer from zero to 300 ms on the same output track", async () => {
    const { processor, ctx, output } = await started();
    const track = processor.processedTrack;
    const delay = ctx.node("delay");
    processor.setLookahead(GATE_LOOKAHEAD_S);
    processor.setSileroActive(true);
    processor.setGate("vad", true);
    processor.setSileroBufferMs(0);
    expect(delay.delayTime.value).toBe(0);
    expect(output.gain.value).toBe(0);
    processor.setSileroBufferMs(300);
    expect(delay.delayTime.value).toBe(0.3);
    expect(processor.processedTrack).toBe(track);

    processor.setSileroActive(false);
    expect(delay.delayTime.value).toBe(GATE_LOOKAHEAD_S);
    processor.setSileroActive(true);
    expect(delay.delayTime.value).toBe(0.3);
  });

  it("gates the output: either gate closed is silence, both open is the input gain", async () => {
    const { processor, entry, output } = await started();
    // Input volume rides on the entry node, ahead of the detector's tap; the
    // output node carries only the gates.
    const level = () => entry.gain.value * output.gain.value;
    processor.setInputGain(0.8);
    expect(entry.gain.value).toBe(0.8);
    expect(level()).toBe(0.8);

    processor.setGate("vad", true);
    expect(level()).toBe(0);
    expect(entry.gain.value).toBe(0.8);
    processor.setGate("ptt", true);
    processor.setGate("vad", false);
    expect(level()).toBe(0);
    processor.setGate("ptt", false);
    expect(level()).toBe(0.8);
    expect(processor.gainValue).toBe(0.8);
    expect(processor.isGateClosed("vad")).toBe(false);
  });

  it("opens fast and closes gently", async () => {
    const { processor, output } = await started();
    processor.setGate("vad", true);
    processor.setGate("vad", false);

    const constants = output.gain.setTargetAtTime.mock.calls.map(([, , tc]: number[]) => tc);
    expect(constants.slice(-2)).toEqual([0.015, 0.005]);
  });

  describe("push-to-talk release delay", () => {
    /** Gain automation held on a clock the test moves (`currentTime`), so an
     *  event scheduled ahead takes effect only once the clock reaches it. */
    class ClockedAudioContext extends FakeAudioContext {
      override createGain() {
        const made = super.createGain();
        const param = made.gain;
        const events: Array<{ at: number; value: number }> = [];
        const schedule = (value: number, at: number) => void events.push({ at, value });
        param.setValueAtTime.mockImplementation(schedule);
        param.setTargetAtTime.mockImplementation(schedule);
        param.cancelScheduledValues.mockImplementation((from: number) => {
          for (let i = events.length - 1; i >= 0; i--)
            if (events[i]!.at >= from) events.splice(i, 1);
        });
        Object.defineProperty(param, "value", {
          get: () =>
            events
              .filter((e) => e.at <= this.currentTime)
              .reduce<{ at: number; value: number } | null>(
                (last, e) => (last === null || e.at >= last.at ? e : last),
                null,
              )?.value ?? 1,
        });
        return made;
      }
    }

    async function startedOnClock() {
      vi.stubGlobal("AudioContext", ClockedAudioContext);
      return started();
    }

    it("closes on the graph's own clock once the delay has run, not before", async () => {
      const { processor, ctx, output } = await startedOnClock();
      processor.setGate("ptt", true, 0.3);
      expect(processor.isGateClosed("ptt")).toBe(true);
      expect(output.gain.value).toBe(1);
      ctx.currentTime = 0.299;
      expect(output.gain.value).toBe(1);
      ctx.currentTime = 0.3;
      expect(output.gain.value).toBe(0);
    });

    it("closes at once while the context is not running, whose stopped clock would hold the close", async () => {
      const { processor, ctx, output } = await startedOnClock();
      ctx.state = "suspended";
      processor.setGate("ptt", true, 0.3);
      expect(output.gain.value).toBe(0);

      // Once it runs, a release waits out its delay again.
      ctx.state = "running";
      processor.setGate("ptt", false);
      processor.setGate("ptt", true, 0.3);
      expect(output.gain.value).toBe(1);
      ctx.currentTime = 0.3;
      expect(output.gain.value).toBe(0);
    });

    it("a new press during the delay keeps the voice open; the next release closes", async () => {
      const { processor, ctx, output } = await startedOnClock();
      processor.setGate("ptt", true, 0.02);
      ctx.currentTime = 0.01;
      processor.setGate("ptt", false);
      ctx.currentTime = 1;
      expect(output.gain.value).toBe(1);

      processor.setGate("ptt", true, 0.02);
      ctx.currentTime = 1.019;
      expect(output.gain.value).toBe(1);
      ctx.currentTime = 1.02;
      expect(output.gain.value).toBe(0);
    });

    it("closes at once with no delay, and a voice gate change inside a delay keeps its end", async () => {
      const { processor, ctx, output } = await startedOnClock();
      processor.setGate("ptt", true);
      expect(output.gain.value).toBe(0);
      processor.setGate("ptt", false);
      expect(output.gain.value).toBe(1);

      processor.setGate("ptt", true, 0.5);
      ctx.currentTime = 0.1;
      processor.setGate("vad", true);
      expect(output.gain.value).toBe(0);
      ctx.currentTime = 0.2;
      processor.setGate("vad", false);
      expect(output.gain.value).toBe(1);
      ctx.currentTime = 0.5;
      expect(output.gain.value).toBe(0);
    });
  });

  describe("catching up after the gate opens", () => {
    /** A running gate with the voice gate's lookahead, open, at context time 10 s. */
    async function talking(silero = false) {
      const s = await started();
      s.ctx.currentTime = 10;
      s.processor.setLookahead(GATE_LOOKAHEAD_S);
      s.processor.setSileroActive(silero);
      s.processor.setGate("vad", true);
      s.processor.setGate("vad", false);
      return { ...s, delay: s.ctx.node("delay") };
    }
    const delaySets = (delay: ReturnType<FakeAudioContext["node"]>) =>
      delay.delayTime.setValueAtTime.mock.calls as [number, number][];

    it("skips the lookahead in a pause long enough to cover it, ducking around the jump", async () => {
      const { processor, delay, output } = await talking();
      const full = GATE_LOOKAHEAD_S;
      processor.catchUp(10, full + CATCH_UP_MARGIN_S);

      expect(processor.caughtUp).toBe(true);
      const [value, at] = delaySets(delay).at(-1)!;
      // The jump waits for the duck, and keeps only the time since the quiet was measured.
      expect(at).toBeCloseTo(10.004, 5);
      expect(value).toBeCloseTo(0.004 + 0.003, 5);
      expect(value).toBeLessThan(full);
      const targets = output.gain.setTargetAtTime.mock.calls.slice(-2) as number[][];
      expect(targets.map(([v, t]) => [v, t])).toEqual([
        [0, 10],
        [1, 10.004],
      ]);
    });

    it("keeps the lookahead for a pause shorter than it plus the margin, or a stale report", async () => {
      const { processor, delay } = await talking(true);
      const full = 0.1;
      const before = delaySets(delay).length;
      processor.catchUp(10, full + CATCH_UP_MARGIN_S - 0.01);
      expect(processor.caughtUp).toBe(false);
      // A report older than the lookahead: skipping would drop audio after it.
      processor.catchUp(10 - full, full + CATCH_UP_MARGIN_S + 0.2);
      expect(processor.caughtUp).toBe(false);
      expect(delaySets(delay)).toHaveLength(before);
    });

    it("does nothing while a gate is closed, or with no lookahead", async () => {
      const { processor, delay } = await talking();
      processor.setGate("vad", true);
      processor.catchUp(10, 1);
      expect(processor.caughtUp).toBe(false);
      processor.setGate("vad", false);
      processor.setGate("ptt", true);
      processor.catchUp(10, 1);
      expect(processor.caughtUp).toBe(false);
      processor.setGate("ptt", false);
      processor.setLookahead(0);
      processor.catchUp(10, 1);
      expect(processor.caughtUp).toBe(false);
      expect(delay.delayTime.value).toBe(0);
    });

    it("puts the whole lookahead back when the gate closes, behind a quick fade", async () => {
      const { processor, delay, output } = await talking(true);
      processor.catchUp(10, 1);
      processor.setGate("vad", true);

      expect(processor.caughtUp).toBe(false);
      // The output fades out first; the delay line moves once it is silent.
      const [value, at] = delaySets(delay).at(-1)!;
      expect(value).toBe(0.1);
      expect(at).toBeCloseTo(10.004, 5);
      expect(output.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.001);
    });

    it("an opening after the move back is the same as one that never caught up", async () => {
      const { processor, delay, output, ctx } = await talking();
      processor.catchUp(10, 1);
      processor.setGate("vad", true);
      const delayCalls = delaySets(delay).length;
      ctx.currentTime = 10.01;
      processor.setGate("vad", false);
      expect(delaySets(delay)).toHaveLength(delayCalls);
      expect(processor.caughtUp).toBe(false);
      expect(delay.delayTime.value).toBe(GATE_LOOKAHEAD_S);
      expect(output.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 10.01, 0.005);
    });

    it("an opening before the move back lands cancels it and carries on caught up", async () => {
      const { processor, delay, output } = await talking();
      processor.catchUp(10, 1);
      const keep = delaySets(delay).at(-1)![0];
      processor.setGate("vad", true);
      processor.setGate("vad", false);
      expect(processor.caughtUp).toBe(true);
      expect(delaySets(delay).at(-1)).toEqual([keep, 10]);
      expect(delay.delayTime.cancelScheduledValues).toHaveBeenLastCalledWith(10);
      expect(output.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 10, 0.005);
      // Its next close still moves the delay back.
      processor.setGate("vad", true);
      expect(processor.caughtUp).toBe(false);
      expect(delaySets(delay).at(-1)![0]).toBe(GATE_LOOKAHEAD_S);
    });

    it("a settings change during the talk lands as set, ducked, and ends the catch-up", async () => {
      const { processor, delay, output } = await talking(true);
      processor.catchUp(10, 1);
      const before = output.gain.setTargetAtTime.mock.calls.length;
      processor.setSileroBufferMs(250);
      expect(processor.caughtUp).toBe(false);
      const [value, at] = delaySets(delay).at(-1)!;
      expect(value).toBe(0.25);
      expect(at).toBeCloseTo(10.004, 5);
      // Its scheduled skip is cancelled with it, and the voice comes back up after the jump.
      expect(delay.delayTime.cancelScheduledValues).toHaveBeenLastCalledWith(10);
      const targets = output.gain.setTargetAtTime.mock.calls.slice(before) as number[][];
      expect(targets.map(([v, t]) => [v, t])).toEqual([
        [0, 10],
        [1, 10.004],
      ]);

      processor.catchUp(10, 1);
      processor.setLookahead(0);
      expect(processor.caughtUp).toBe(false);
      expect(delay.delayTime.value).toBe(0);
      processor.setGate("vad", true);
      processor.setGate("vad", false);
      expect(delay.delayTime.value).toBe(0);
    });

    it("a settings change while silent moves the delay at once, as before", async () => {
      const { processor, delay } = await talking(true);
      processor.setGate("vad", true);
      processor.setSileroBufferMs(250);
      expect(delaySets(delay).at(-1)).toEqual([0.25, 10]);
    });

    it("an opening that follows no catch-up changes nothing about how it opened before", async () => {
      const { processor, delay, output } = await talking();
      const delayCalls = delaySets(delay).length;
      processor.setGate("vad", true);
      processor.setGate("vad", false);
      expect(delaySets(delay)).toHaveLength(delayCalls);
      expect(output.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 10, 0.005);
    });
  });

  it("starts with the gates it was given before init", async () => {
    const processor = createMicProcessor();
    processor.setGate("ptt", true);
    processor.setInputGain(1.5);
    await processor.init({ kind: Track.Kind.Audio, track: fakeMediaStreamTrack("mic") } as never);

    const ctx = processor.context as unknown as FakeAudioContext;
    const [entry, output] = ctx.nodes.filter((n) => n.kind === "gain");
    expect(entry!.gain.value).toBe(1.5);
    expect(output!.gain.value).toBe(0);
    processor.setGate("ptt", false);
    expect(output!.gain.value).toBe(1);
  });

  it("routes through RNNoise when enhanced, and around it again when not", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(8) })),
    );
    const { processor, ctx, entry } = await started();
    ctx.audioWorklet.addModule.mockResolvedValue(undefined);
    // The worklet answers init with ready.
    const enabling = processor.setEnhanced(true);
    await vi.waitFor(() => expect(FakeAudioWorkletNode.instances).toHaveLength(1));
    FakeAudioWorkletNode.instances[0]!.emit({ type: "ready" });
    await enabling;

    const rnnoise = FakeAudioWorkletNode.instances[0]!;
    expect(processor.enhanced).toBe(true);
    expect(entry.outputs).toEqual([rnnoise]);
    expect(rnnoise.connect).toHaveBeenCalledWith(ctx.node("analyser"));
    expect(rnnoise.connect).toHaveBeenCalledWith(ctx.node("delay"));

    await processor.setEnhanced(false);
    expect(processor.enhanced).toBe(false);
    expect(entry.outputs).toEqual([ctx.node("analyser"), ctx.node("delay")]);
    expect(rnnoise.disconnect).toHaveBeenCalled();
  });

  describe("with RNNoise loaded", () => {
    beforeEach(() => {
      vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(8) })),
      );
    });

    // #1728: a context closed before a worklet's final process() call pins
    // the closed context (and RNNoise's WASM) for the page's lifetime.
    it("closes the context only after RNNoise's worklet has stopped", async () => {
      const { processor, ctx } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const enabling = processor.setEnhanced(true);
      const rnnoise = await ready();
      await enabling;

      const destroying = processor.destroy();
      await Promise.resolve();
      expect(rnnoise.port.postMessage).toHaveBeenCalledWith({ type: "destroy" });
      expect(ctx.close).not.toHaveBeenCalled();

      rnnoise.emit({ type: "stopped" });
      await destroying;
      expect(ctx.close).toHaveBeenCalledTimes(1);
    });

    it("runs a suspended graph again before stopping RNNoise, which only a render sees", async () => {
      const { processor, ctx } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const enabling = processor.setEnhanced(true);
      const rnnoise = await ready();
      await enabling;
      await processor.setIdle(true);
      expect(ctx.state).toBe("suspended");

      const destroying = processor.destroy();
      await vi.waitFor(() =>
        expect(rnnoise.port.postMessage).toHaveBeenCalledWith({ type: "destroy" }),
      );
      expect(ctx.state).toBe("running");
      const stopAt = rnnoise.port.postMessage.mock.calls.findIndex(([m]) => m.type === "destroy");
      expect(ctx.resume.mock.invocationCallOrder.at(-1)!).toBeLessThan(
        rnnoise.port.postMessage.mock.invocationCallOrder[stopAt]!,
      );
      rnnoise.emit({ type: "stopped" });
      await destroying;
      expect(ctx.close).toHaveBeenCalledTimes(1);
      // Gone: no later request reaches the closed context.
      await processor.setIdle(true);
      expect(ctx.suspend).toHaveBeenCalledTimes(1);
    });

    it("tries the resume again on the next wake when one failed", async () => {
      const { processor, ctx } = await started();
      await processor.setIdle(true);
      ctx.resume.mockRejectedValueOnce(new Error("resume refused"));

      await processor.setIdle(false);
      expect(ctx.state).toBe("suspended");
      await processor.setIdle(false);
      expect(ctx.state).toBe("running");
      // A running graph needs no resume.
      const resumes = ctx.resume.mock.calls.length;
      await processor.setIdle(false);
      expect(ctx.resume).toHaveBeenCalledTimes(resumes);
    });

    it("closes the context anyway when the worklet never reports stopped", async () => {
      vi.useFakeTimers();
      try {
        const { processor, ctx } = await started();
        ctx.audioWorklet.addModule.mockResolvedValue(undefined);
        const enabling = processor.setEnhanced(true);
        await vi.advanceTimersByTimeAsync(0);
        FakeAudioWorkletNode.instances[0]!.emit({ type: "ready" });
        await enabling;

        const destroying = processor.destroy();
        await vi.advanceTimersByTimeAsync(999);
        expect(ctx.close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await destroying;
        expect(ctx.close).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("settles toggles made while RNNoise loads on the last one, loading it once", async () => {
      const { processor, ctx, entry } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);

      const on = processor.setEnhanced(true);
      const off = processor.setEnhanced(false);
      const onAgain = processor.setEnhanced(true);
      const offAgain = processor.setEnhanced(false);
      await ready();
      await Promise.all([on, off, onAgain, offAgain]);

      expect(FakeAudioWorkletNode.instances).toHaveLength(1);
      expect(processor.enhanced).toBe(false);
      expect(entry.outputs).toEqual([ctx.node("analyser"), ctx.node("delay")]);
    });
  });

  describe("speech detection", () => {
    beforeEach(() => {
      vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(8) })),
      );
    });

    it("runs RNNoise for its verdict alone: the voice goes around it, the probability reaches the detector's node", async () => {
      const { processor, ctx, entry } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const speech = ctx.nodes.filter((n) => n.kind === "gain")[2]!;
      expect(processor.speechProbability).toBe(speech);

      const detecting = processor.setSpeechDetection(true);
      const rnnoise = await ready();
      await expect(detecting).resolves.toBe(true);

      expect(processor.speechDetection).toBe(true);
      expect(processor.enhanced).toBe(false);
      expect(entry.outputs).toEqual([rnnoise, ctx.node("analyser"), ctx.node("delay")]);
      expect(rnnoise.connect).toHaveBeenCalledWith(speech, 1, 0);
      expect(rnnoise.connect).not.toHaveBeenCalledWith(ctx.node("analyser"));

      await expect(processor.setSpeechDetection(false)).resolves.toBe(false);
      expect(processor.speechDetection).toBe(false);
      expect(entry.outputs).toEqual([ctx.node("analyser"), ctx.node("delay")]);
    });

    it("keeps the verdict flowing while Enhanced noise suppression toggles", async () => {
      const { processor, ctx, entry } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const speech = ctx.nodes.filter((n) => n.kind === "gain")[2]!;
      const detecting = processor.setSpeechDetection(true);
      const rnnoise = await ready();
      await detecting;

      await processor.setEnhanced(true);
      expect(entry.outputs).toEqual([rnnoise]);
      expect(rnnoise.connect).toHaveBeenLastCalledWith(ctx.node("delay"));
      expect(rnnoise.connect).toHaveBeenCalledWith(speech, 1, 0);

      rnnoise.connect.mockClear();
      await processor.setEnhanced(false);
      expect(processor.speechDetection).toBe(true);
      expect(entry.outputs).toEqual([rnnoise, ctx.node("analyser"), ctx.node("delay")]);
      expect(rnnoise.connect).toHaveBeenCalledWith(speech, 1, 0);
    });

    it("a request that changes nothing leaves the live graph alone", async () => {
      const { processor, ctx, entry } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const detecting = processor.setSpeechDetection(true);
      const rnnoise = await ready();
      await detecting;
      const rewire = vi.spyOn(entry, "disconnect");
      rnnoise.disconnect.mockClear();

      await processor.setSpeechDetection(true);
      await processor.setEnhanced(false);
      expect(rewire).not.toHaveBeenCalled();
      expect(rnnoise.disconnect).not.toHaveBeenCalled();
    });

    it("a destroy during the RNNoise load waits for it and stops the worklet before closing the context", async () => {
      const { processor, ctx } = await started();
      ctx.audioWorklet.addModule.mockResolvedValue(undefined);
      const detecting = processor.setSpeechDetection(true);

      const destroying = processor.destroy();
      const rnnoise = await ready();
      await vi.waitFor(() =>
        expect(rnnoise.port.postMessage).toHaveBeenCalledWith({ type: "destroy" }),
      );
      expect(ctx.close).not.toHaveBeenCalled();

      rnnoise.emit({ type: "stopped" });
      await destroying;
      expect(ctx.close).toHaveBeenCalledTimes(1);
      await expect(detecting).resolves.toBe(false);
    });

    it("leaves the gate on its level when RNNoise cannot load", async () => {
      const { processor, entry, ctx } = await started();

      await expect(processor.setSpeechDetection(true)).resolves.toBe(false);

      expect(processor.speechDetection).toBe(false);
      expect(entry.outputs).toEqual([ctx.node("analyser"), ctx.node("delay")]);
    });
  });

  it("stays off, and keeps passing audio, when RNNoise cannot load", async () => {
    const { processor, entry, ctx } = await started();

    await processor.setEnhanced(true);

    expect(processor.enhanced).toBe(false);
    expect(entry.outputs).toEqual([ctx.node("analyser"), ctx.node("delay")]);
  });

  it("swaps only the source on restart and closes the context on destroy", async () => {
    const { processor, ctx } = await started();
    const before = processor.processedTrack;

    await processor.restart({
      kind: Track.Kind.Audio,
      track: fakeMediaStreamTrack("mic-2"),
    } as never);
    expect(processor.processedTrack).toBe(before);
    expect(ctx.nodes.filter((n) => n.kind === "source")).toHaveLength(2);
    expect(ctx.nodes.filter((n) => n.kind === "source")[0]!.outputs).toEqual([]);

    await processor.destroy();
    await processor.destroy();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });
});
