import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Speech louder than this marks a phrase's first syllable. */
export const ONSET_LEVEL = 0.1;
const SCALE = 1.5;

const speechB64 = (): string =>
  readFileSync(resolve("tests/fixtures/audio/speech.wav")).toString("base64");

/**
 * Replace the page's microphone with a synthetic track that plays the speech
 * fixture (one second) at times this harness knows. A pulse is one phrase, or
 * with `gapS` two phrases with that much silence between them. Call before the
 * voice join; `startPulses` plays them. `window.__synth.onsets` holds each
 * phrase's first loud sample as wall-clock milliseconds.
 */
export async function installSyntheticMic(page: Page, gapS: number | null = null): Promise<void> {
  await page.evaluate(
    ([b64, scale, level, gap]) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const pcm = new Int16Array(bytes.buffer.slice(44));
      const ctx = new AudioContext({ sampleRate: 48000 });
      const buffer = ctx.createBuffer(1, pcm.length, 48000);
      const data = buffer.getChannelData(0);
      let firstLoud = -1;
      for (let i = 0; i < pcm.length; i++) {
        data[i] = (pcm[i]! / 32768) * scale;
        if (firstLoud < 0 && Math.abs(data[i]!) > level) firstLoud = i;
      }
      const dest = ctx.createMediaStreamDestination();
      const phrases = gap === null ? [0] : [0, buffer.duration + gap];
      const synth = {
        raw: dest.stream.getAudioTracks()[0]!,
        onsets: [] as number[],
        start(periodS: number, n: number) {
          void ctx.resume();
          const t0 = ctx.currentTime + 0.5;
          const nowWall = performance.timeOrigin + performance.now();
          for (let k = 0; k < n; k++) {
            for (const offset of phrases) {
              const at = t0 + k * periodS + offset;
              const src = ctx.createBufferSource();
              src.buffer = buffer;
              src.connect(dest);
              src.start(at);
              this.onsets.push(nowWall + (at - ctx.currentTime) * 1000 + firstLoud / 48);
            }
          }
        },
      };
      (window as unknown as { __synth: typeof synth }).__synth = synth;
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        if (!constraints?.audio) return original(constraints);
        const out = new MediaStream([synth.raw.clone()]);
        if (constraints.video) {
          const cam = await original({ video: constraints.video });
          for (const t of cam.getVideoTracks()) out.addTrack(t);
        }
        return out;
      };
    },
    [speechB64(), SCALE, ONSET_LEVEL, gapS] as const,
  );
}

export async function startPulses(page: Page, periodS: number, n: number): Promise<void> {
  await page.evaluate(
    ([p, count]) =>
      (window as unknown as { __synth: { start(p: number, n: number): void } }).__synth.start(
        p,
        count,
      ),
    [periodS, n] as const,
  );
}

/** One phrase as the app sent it, against the microphone input. */
export interface PhraseCheck {
  /** How far the sent voice runs behind the input, from cross-correlation. */
  lagMs: number;
  /** Sent energy over input energy in the first 100 ms of the phrase: a
   *  clipped word start reads near 0. */
  startRatio: number;
  /** The same over the whole phrase. */
  wholeRatio: number;
}

/**
 * Record the synthetic input and the track the app hands to WebRTC side by
 * side, on one clock, until `stopRecording` compares them phrase by phrase.
 */
export async function startRecording(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as {
      __ocMedia: { peers: RTCPeerConnection[] };
      __synth: { raw: MediaStreamTrack };
      __rec: { chunks: [Float32Array, Float32Array][]; stop(): void };
    };
    const sent = w.__ocMedia.peers
      .flatMap((p) => p.getSenders())
      .map((s) => s.track)
      .find((t) => t !== null && t.kind === "audio" && t.readyState === "live");
    if (sent === undefined || sent === null) throw new Error("no live audio sender");
    const worklet = `
      class Rec extends AudioWorkletProcessor {
        constructor() { super(); this.on = true; this.port.onmessage = () => { this.on = false; }; }
        process(inputs) {
          if (!this.on) return false;
          const a = inputs[0] && inputs[0][0], b = inputs[1] && inputs[1][0];
          this.port.postMessage([
            a ? a.slice() : new Float32Array(128),
            b ? b.slice() : new Float32Array(128),
          ]);
          return true;
        }
      }
      registerProcessor("rec", Rec);`;
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.audioWorklet.addModule(
      URL.createObjectURL(new Blob([worklet], { type: "text/javascript" })),
    );
    const node = new AudioWorkletNode(ctx, "rec", { numberOfInputs: 2, numberOfOutputs: 0 });
    ctx.createMediaStreamSource(new MediaStream([w.__synth.raw])).connect(node, 0, 0);
    ctx.createMediaStreamSource(new MediaStream([sent])).connect(node, 0, 1);
    const chunks: [Float32Array, Float32Array][] = [];
    node.port.onmessage = (e) => chunks.push(e.data);
    await ctx.resume();
    w.__rec = {
      chunks,
      stop() {
        node.port.postMessage("stop");
        void ctx.close();
      },
    };
  });
}

export async function stopRecording(page: Page, level = ONSET_LEVEL): Promise<PhraseCheck[]> {
  return page.evaluate((onsetLevel) => {
    const w = window as unknown as {
      __rec: { chunks: [Float32Array, Float32Array][]; stop(): void };
    };
    w.__rec.stop();
    const n = w.__rec.chunks.length * 128;
    const input = new Float32Array(n);
    const sent = new Float32Array(n);
    w.__rec.chunks.forEach(([a, b], i) => {
      input.set(a, i * 128);
      sent.set(b, i * 128);
    });
    const rate = 48000;
    const ms = (v: number) => Math.round((v * rate) / 1000);
    // Phrase starts: the first loud sample after at least 200 ms of quiet.
    const onsets: number[] = [];
    let quiet = Infinity;
    let armed = false;
    for (let i = 0; i < n; i++) {
      const v = Math.abs(input[i]!);
      if (quiet >= ms(200)) armed = true;
      if (v >= onsetLevel && armed) {
        onsets.push(i);
        armed = false;
      }
      quiet = v < 0.03 ? quiet + 1 : 0;
    }
    const energy = (x: Float32Array, from: number, len: number) => {
      let e = 0;
      for (let i = Math.max(0, from); i < Math.min(x.length, from + len); i++) e += x[i]! * x[i]!;
      return e;
    };
    // Cross-correlate at 8 kHz over a 300 ms window from each onset.
    const step = 6;
    const lagOf = (onset: number) => {
      const win = ms(300);
      let best = 0;
      let bestScore = -Infinity;
      for (let lag = 0; lag <= ms(400); lag += step) {
        let score = 0;
        for (let i = 0; i < win; i += step)
          score += input[onset + i]! * (sent[onset + i + lag] ?? 0);
        if (score > bestScore) {
          bestScore = score;
          best = lag;
        }
      }
      // Refine at full rate around the coarse peak.
      const coarse = best;
      for (let lag = Math.max(0, coarse - step); lag <= coarse + step; lag++) {
        let score = 0;
        for (let i = 0; i < win; i++) score += input[onset + i]! * (sent[onset + i + lag] ?? 0);
        if (score > bestScore) {
          bestScore = score;
          best = lag;
        }
      }
      return best;
    };
    return onsets
      .filter((o) => o + ms(1400) < n)
      .map((onset) => {
        const lag = lagOf(onset);
        const start = energy(sent, onset + lag, ms(100)) / energy(input, onset, ms(100));
        const whole = energy(sent, onset + lag, ms(900)) / energy(input, onset, ms(900));
        return { lagMs: (lag / rate) * 1000, startRatio: start, wholeRatio: whole };
      });
  }, level);
}
