// MicProcessor — the microphone's whole outbound chain as one livekit-client
// TrackProcessor:
//
//   capture track → GainNode (inputVolume) → [RNNoise] ─┬→ AnalyserNode (the voice detector's tap)
//                                                       └→ DelayNode (gate lookahead) → GainNode
//                                                            (voice gate × push-to-talk)
//                                                            → MediaStreamDestination = processedTrack
//
// RNNoise's second output, its speech probability, feeds a GainNode
// (`speechProbability`) the voice detector reads on its second input. With
// speech detection on and Enhanced Noise Suppression off, RNNoise still runs
// on the entry signal for that verdict while the voice goes around it.
//
// Input Volume sits ahead of the detector's tap so the gate, the settings
// meter and the slider agree: turning a quiet mic up lifts it over the gate.
//
// livekit-client publishes, republishes and restarts a track through
// `track.mediaStreamTrack`, which is `processor.processedTrack` whenever a
// processor is attached, and its own restart() keeps the processor and swaps
// only the capture track. So once this is attached before the first publish,
// every sender swap the SDK makes on its own (device change, hot-plug, a
// processing toggle, a device-ended restart, a full-reconnect republish)
// carries the gated output: raw or pre-gate audio never reaches the sender.
//
// The graph runs in its own 48 kHz AudioContext: RNNoise needs 48 kHz, and
// the SDK's restart() call site sends no audioContext.

import type { Track, TrackProcessor, AudioProcessorOptions } from "livekit-client";
import { createLogger } from "@lib/logger";
import { loadPref } from "@lib/prefs/preferences";
import {
  createRNNoiseNode,
  RNNOISE_SPEECH_OUTPUT,
  type RNNoiseNode,
} from "@lib/voice/noiseSuppression";

const log = createLogger("micProcessor");

/** How far the voice runs behind the detector while the gate is on. The gate
 *  opens only after ~32 ms of sustained level (vad-worklet.js), which is what
 *  keeps a mouse click from opening it; the delay covers that wait and the
 *  opening ramp, so the start of a word is not cut off. */
export const GATE_LOOKAHEAD_S = 0.05;
export const SILERO_BUFFER_PREF = "sileroBufferMs";
export const SILERO_BUFFER_MAX_MS = 300;
const SILERO_BUFFER_DEFAULT_MS = 100;

function clampSileroBufferMs(ms: number): number {
  if (!Number.isFinite(ms)) return SILERO_BUFFER_DEFAULT_MS;
  return Math.min(SILERO_BUFFER_MAX_MS, Math.max(0, Math.round(ms)));
}

export function sileroBufferMs(): number {
  return clampSileroBufferMs(loadPref(SILERO_BUFFER_PREF, SILERO_BUFFER_DEFAULT_MS));
}

/** "Let more soft speech through": the speech worker's second model at its
 *  lower bar (silero-vad-worker.js). On until the user turns it off. */
export const SOFT_SPEECH_PREF = "softSpeech";

export function softSpeechEnabled(): boolean {
  return loadPref(SOFT_SPEECH_PREF, true);
}
/** The lookahead is only needed while the gate opens. Once a pause inside
 *  the talk has run this much longer than the lookahead, the lookahead's
 *  worth of that quiet is skipped and the voice runs without the delay until
 *  the gate next opens. The margin keeps the tail of the last word. */
export const CATCH_UP_MARGIN_S = 0.1;
/** The output dips this long around the skip, so the jump in the delay line
 *  makes no click. */
const CATCH_UP_DUCK_S = 0.004;
/** Delay kept after the skip, over the time the pause report took to arrive. */
const CATCH_UP_SAFETY_S = 0.003;
/** Gain smoothing: opening has to finish inside the lookahead. */
const GATE_OPEN_TIME_CONSTANT_S = 0.005;
const GAIN_TIME_CONSTANT_S = 0.015;
/** Upper bound on waiting for a worklet's `stopped`; a context that is not
 *  rendering (suspended) never calls process() again. */
const WORKLET_STOP_TIMEOUT_MS = 1000;

/**
 * Resolve once `node`'s processor has made its final process() call, which
 * posts `{type:"stopped"}` (vad-worklet.js, rnnoise-worklet.js), or after a
 * timeout. Chromium keeps an AudioWorkletNode, and with it the AudioContext,
 * alive until process() returns false; closing the context first ends
 * rendering before the processor sees its stop, which pins the closed
 * context for the page's lifetime. Replaces the port's handler: nothing but
 * `stopped` is acted on once a node is stopping.
 */
export function workletStopped(node: AudioWorkletNode): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      // oxlint-disable-next-line prefer-add-event-listener -- MessagePort does not support addEventListener
      node.port.onmessage = null;
      resolve();
    };
    const timer = setTimeout(done, WORKLET_STOP_TIMEOUT_MS);
    // oxlint-disable-next-line prefer-add-event-listener -- MessagePort does not support addEventListener
    node.port.onmessage = (event: MessageEvent) => {
      if ((event.data as { type?: string }).type === "stopped") done();
    };
  });
}

export type GateSource = "vad" | "ptt";

export interface MicProcessor extends TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  /** The graph's own context; set on the LocalAudioTrack before setProcessor(). */
  readonly context: AudioContext;
  /** Post-RNNoise tap for the voice detector; null before init(). */
  readonly analyser: AnalyserNode | null;
  readonly speechInput: AudioNode | null;
  readonly sileroActive: boolean;
  setSileroActive(active: boolean): void;
  /** RNNoise's speech probability as a signal, for the voice detector's
   *  second input; null before init(). Silent until RNNoise runs. */
  readonly speechProbability: AudioNode | null;
  /** Whether RNNoise is running for the detector's verdict. */
  readonly speechDetection: boolean;
  /** The GainNode's current value; null before init(). */
  readonly gainValue: number | null;
  readonly inputGain: number;
  readonly enhanced: boolean;
  setInputGain(gain: number): void;
  /** Close or open one of the two gates; the output is open only when both are.
   *  A push-to-talk close with `closeAfterS` (the release delay) takes effect
   *  that many seconds later on the graph's own clock, which keeps time while
   *  the window is hidden; an open before then cancels it. */
  setGate(source: GateSource, closed: boolean, closeAfterS?: number): void;
  isGateClosed(source: GateSource): boolean;
  setLookahead(seconds: number): void;
  setSileroBufferMs(ms: number): void;
  /** The open voice gate's input has stayed quiet for `quietS` seconds up to
   *  `at` on the graph's clock: drop the lookahead delay if that pause covers
   *  it with room to spare. The gate's next close restores it. */
  catchUp(at: number, quietS: number): void;
  /** Whether the lookahead has been dropped since the gate last opened. */
  readonly caughtUp: boolean;
  /** Suspend (true) or resume (false) the whole graph: RNNoise, the detector
   *  and its speech worker. Only for a stopped capture, whose output is
   *  silence. */
  setIdle(idle: boolean): Promise<void>;
  /** Route through RNNoise or around it; a load failure leaves it off. */
  setEnhanced(on: boolean): Promise<void>;
  /** Run RNNoise for its speech probability (the sensitivity gate's speech
   *  rule), with or without Enhanced Noise Suppression. Resolves whether it runs: a
   *  load failure leaves the detector on its level alone. */
  setSpeechDetection(on: boolean): Promise<boolean>;
}

export function createMicProcessor(): MicProcessor {
  const ctx = new AudioContext({ sampleRate: 48000 });
  let source: MediaStreamAudioSourceNode | null = null;
  let entry: GainNode | null = null;
  let analyser: AnalyserNode | null = null;
  let delay: DelayNode | null = null;
  let gain: GainNode | null = null;
  let dest: MediaStreamAudioDestinationNode | null = null;
  let speech: GainNode | null = null;
  let speechInput: GainNode | null = null;
  let baseLookahead = 0;
  let sileroLookahead = sileroBufferMs() / 1000;
  let sileroActive = false;
  let caughtUp = false;
  // The short delay a catch-up left, and when a close's move back lands.
  let caughtUpDelay = 0;
  let restoreAt = 0;
  let rnnoise: RNNoiseNode | null = null;
  let loadingRnnoise: Promise<void> | null = null;
  /** The last setEnhanced request: a load that settles late applies it. */
  let wantEnhanced = false;
  let enhanced = false;
  /** The last setSpeechDetection request, applied once RNNoise is loaded. */
  let wantDetect = false;
  let detecting = false;
  let inputGain = 1;
  const closed: Record<GateSource, boolean> = { vad: false, ptt: false };
  /** When a delayed push-to-talk close takes effect, on `ctx`'s clock. */
  let pttClosesAt = 0;
  let destroyed = false;
  let idle = false;

  function applyGain(timeConstant: number): void {
    if (gain === null) return;
    const now = ctx.currentTime;
    // A release still inside its delay keeps the voice going until then.
    const releasing = closed.ptt && pttClosesAt > now;
    const open = !closed.vad && (!closed.ptt || releasing);
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(open ? 1 : 0, now, timeConstant);
    if (open && releasing) gain.gain.setTargetAtTime(0, pttClosesAt, GAIN_TIME_CONSTANT_S);
  }

  function lookahead(): number {
    return baseLookahead > 0 && sileroActive ? sileroLookahead : baseLookahead;
  }

  function setDelay(seconds: number, at: number): void {
    if (delay === null) return;
    delay.delayTime.cancelScheduledValues(ctx.currentTime);
    delay.delayTime.setValueAtTime(seconds, at);
  }

  /** Move the delay line to `seconds` behind a short dip of the output, so
   *  the jump makes no click (while talking it still replays or skips the
   *  difference), and leave the output at `after` (1 open, 0 closed).
   *  Returns when the jump lands. */
  function duckedJump(seconds: number, after: 0 | 1): number {
    const now = ctx.currentTime;
    const jumpAt = now + CATCH_UP_DUCK_S;
    if (gain === null) return jumpAt;
    setDelay(seconds, jumpAt);
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, CATCH_UP_DUCK_S / 4);
    if (after === 1) gain.gain.setTargetAtTime(1, jumpAt, CATCH_UP_DUCK_S / 4);
    return jumpAt;
  }

  /** A settings change always lands as set: it ends a catch-up. Coming out
   *  of one while the voice is audible, the jump back is ducked. */
  function applyLookahead(): void {
    const audible = caughtUp && !closed.vad && !closed.ptt;
    caughtUp = false;
    restoreAt = 0;
    if (audible) duckedJump(lookahead(), 1);
    else setDelay(lookahead(), ctx.currentTime);
  }

  function resetEntryRoute(): void {
    entry?.disconnect();
    if (speechInput !== null) entry?.connect(speechInput);
  }

  /** The RNNoise node the graph was last wired with, and how. */
  let wired: { rnnoise: RNNoiseNode | null; enhanced: boolean; detecting: boolean } | null = null;

  /** Wire entry → (RNNoise →) analyser + delay for the current `enhanced`,
   *  and RNNoise → speech probability while it runs for either reason. A
   *  request that changes nothing leaves the live graph alone: a rewire is
   *  a disconnect and a reconnect, between which a render quantum can run. */
  function route(): void {
    if (entry === null || analyser === null || delay === null || speech === null) return;
    enhanced = wantEnhanced && rnnoise !== null;
    detecting = wantDetect && rnnoise !== null;
    if (routeUnchanged()) return;
    wired = { rnnoise, enhanced, detecting };
    wireGraph(entry, analyser, delay, speech);
  }

  function routeUnchanged(): boolean {
    return (
      wired !== null &&
      wired.rnnoise === rnnoise &&
      wired.enhanced === enhanced &&
      wired.detecting === detecting
    );
  }

  function wireGraph(
    entryNode: GainNode,
    analyserNode: AnalyserNode,
    delayNode: DelayNode,
    speechNode: GainNode,
  ): void {
    resetEntryRoute();
    if (rnnoise !== null) rnnoise.node.disconnect();
    if (rnnoise !== null && (enhanced || detecting)) {
      entryNode.connect(rnnoise.node);
      rnnoise.node.connect(speechNode, RNNOISE_SPEECH_OUTPUT, 0);
    }
    const head = enhanced && rnnoise !== null ? rnnoise.node : entryNode;
    head.connect(analyserNode);
    head.connect(delayNode);
  }

  /** Load RNNoise once; later callers share the load. Resolves once it is
   *  loaded, or failed (then `rnnoise` stays null). A destroy() during the
   *  load waits for it, so the node is stopped the same way as one that
   *  loaded in time. */
  function loadRnnoise(): Promise<void> {
    if (rnnoise !== null || destroyed) return Promise.resolve();
    loadingRnnoise ??= createRNNoiseNode(ctx)
      .then(
        (node) => {
          rnnoise = node;
        },
        (err) => {
          // Enhanced Noise Suppression was asked for and is not there: say
          // so. Detection alone falls back to the level gate quietly.
          if (wantEnhanced)
            log.warn("RNNoise failed to start — Enhanced Noise Suppression stays off", err);
          else log.info("RNNoise failed to start — the voice gate runs on its level alone", err);
        },
      )
      .finally(() => {
        loadingRnnoise = null;
      });
    return loadingRnnoise;
  }

  function connectSource(track: MediaStreamTrack): void {
    source?.disconnect();
    source = ctx.createMediaStreamSource(new MediaStream([track]));
    if (entry !== null) source.connect(entry);
  }

  return {
    name: "owncord-mic",
    context: ctx,
    get analyser() {
      return analyser;
    },
    get gainValue() {
      return gain === null || entry === null ? null : gain.gain.value * entry.gain.value;
    },
    get inputGain() {
      return inputGain;
    },
    get enhanced() {
      return enhanced;
    },
    get speechInput() {
      if (entry === null) return null;
      if (speechInput === null) {
        speechInput = ctx.createGain();
        entry.connect(speechInput);
      }
      return speechInput;
    },
    get sileroActive() {
      return sileroActive;
    },
    get speechProbability() {
      return speech;
    },
    get speechDetection() {
      return detecting;
    },
    get processedTrack(): MediaStreamTrack | undefined {
      return dest?.stream.getAudioTracks()[0];
    },

    async init(opts: AudioProcessorOptions): Promise<void> {
      // WebView2 autoplay policy can leave it suspended. A destroy() before the
      // resume settles closes the context and rejects it.
      ctx.resume().catch((err: unknown) => log.debug("AudioContext resume did not complete", err));
      entry = ctx.createGain();
      entry.gain.setValueAtTime(inputGain, ctx.currentTime);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.3;
      delay = ctx.createDelay(SILERO_BUFFER_MAX_MS / 1000);
      delay.delayTime.value = 0;
      caughtUp = false;
      gain = ctx.createGain();
      gain.gain.setValueAtTime(closed.vad || closed.ptt ? 0 : 1, ctx.currentTime);
      dest = ctx.createMediaStreamDestination();
      delay.connect(gain);
      gain.connect(dest);
      speech = ctx.createGain();
      route();
      connectSource(opts.track);
      log.info("Mic processor started", { inputGain, gated: closed });
    },

    async restart(opts: AudioProcessorOptions): Promise<void> {
      // The SDK swaps only the capture track; the gated graph and its output
      // track stay as they are, so the sender never sees the new raw track.
      connectSource(opts.track);
      log.debug("Mic processor source replaced");
    },

    async destroy(): Promise<void> {
      if (destroyed) return;
      destroyed = true;
      source?.disconnect();
      // A suspended graph never calls process() again, so its worklets could
      // not see their stop below: let it render to the end.
      if (idle) {
        idle = false;
        await ctx.resume().catch((err: unknown) => log.debug("AudioContext resume failed", err));
      }
      // A load still in flight lands a worklet on this context: wait for
      // it, so it is stopped below before the context closes, or it would
      // pin the closed context (and RNNoise's WASM) for the page's lifetime.
      await loadingRnnoise;
      const rnnoiseStopped = rnnoise === null ? null : workletStopped(rnnoise.node);
      rnnoise?.destroy();
      rnnoise = null;
      entry?.disconnect();
      analyser?.disconnect();
      delay?.disconnect();
      gain?.disconnect();
      dest?.disconnect();
      speech?.disconnect();
      speechInput?.disconnect();
      await rnnoiseStopped;
      void ctx.close();
      log.info("Mic processor destroyed");
    },

    setInputGain(next: number): void {
      inputGain = next;
      entry?.gain.setTargetAtTime(next, ctx.currentTime, GAIN_TIME_CONSTANT_S);
    },

    setGate(gate: GateSource, isClosed: boolean, closeAfterS = 0): void {
      if (closed[gate] === isClosed) return;
      closed[gate] = isClosed;
      // A context that is not running yet has a stopped clock, and a close
      // scheduled on it would wait until it starts: close at once instead.
      if (gate === "ptt")
        pttClosesAt = isClosed && ctx.state === "running" ? ctx.currentTime + closeAfterS : 0;
      // A close after a catch-up puts the whole lookahead back at once,
      // behind a quick fade, so a word right after it opens the gate exactly
      // as it always did. The audio it replays is the quiet that closed it.
      if (gate === "vad" && isClosed && caughtUp) {
        caughtUp = false;
        restoreAt = duckedJump(lookahead(), 0);
        return;
      }
      // An opening before that move lands keeps the voice on the short delay.
      if (gate === "vad" && !isClosed && restoreAt > ctx.currentTime) {
        setDelay(caughtUpDelay, ctx.currentTime);
        caughtUp = true;
      }
      if (gate === "vad") restoreAt = 0;
      // Closing is gentle; opening has to finish inside the lookahead.
      applyGain(isClosed ? GAIN_TIME_CONSTANT_S : GATE_OPEN_TIME_CONSTANT_S);
    },

    get caughtUp() {
      return caughtUp;
    },

    catchUp(at: number, quietS: number): void {
      if (gain === null || caughtUp || closed.vad || closed.ptt) return;
      const full = lookahead();
      if (full === 0 || quietS < full + CATCH_UP_MARGIN_S) return;
      const now = ctx.currentTime;
      const jumpAt = now + CATCH_UP_DUCK_S;
      // Only quiet up to `at` is known: keep everything after it.
      const keep = Math.max(0, jumpAt - at) + CATCH_UP_SAFETY_S;
      if (keep >= full) return;
      caughtUp = true;
      caughtUpDelay = keep;
      duckedJump(keep, 1);
    },

    isGateClosed(gate: GateSource): boolean {
      return closed[gate];
    },

    setLookahead(seconds: number): void {
      baseLookahead = seconds;
      applyLookahead();
    },

    setSileroBufferMs(ms: number): void {
      sileroLookahead = clampSileroBufferMs(ms) / 1000;
      applyLookahead();
    },

    async setIdle(next: boolean): Promise<void> {
      if (destroyed) return;
      if (next) {
        if (idle) return;
        idle = true;
        await ctx.suspend().catch((err: unknown) => log.debug("AudioContext suspend failed", err));
        return;
      }
      // A wake reads the context, not the flag: a resume that failed left it
      // suspended, and the next wake has to try again.
      if (!idle && ctx.state === "running") return;
      idle = false;
      await ctx.resume().catch((err: unknown) => log.warn("AudioContext resume failed", err));
    },

    setSileroActive(active: boolean): void {
      sileroActive = active;
      applyLookahead();
    },

    async setEnhanced(on: boolean): Promise<void> {
      wantEnhanced = on;
      if (on) await loadRnnoise();
      if (destroyed) return;
      route();
    },

    async setSpeechDetection(on: boolean): Promise<boolean> {
      wantDetect = on;
      if (on) await loadRnnoise();
      if (destroyed) return false;
      route();
      return detecting;
    },
  };
}
