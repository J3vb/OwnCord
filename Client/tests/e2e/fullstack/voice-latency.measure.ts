// Voice delay from alice's microphone input to bob's decoded audio, through
// the real server, LiveKit and E2EE. Alice's microphone is a synthetic track
// (support/syntheticMic.ts) playing two phrases of speech with a short pause
// between them, at known times; each phrase's start is detected on the raw
// input (the harness's own cost), on the track alice's app sends (her mic
// chain) and on bob's decoded track (plus Opus, E2EE, SFU and his jitter
// buffer). Sound cards are not included. A measuring tool, not a gate: the
// name keeps it out of the fullstack run, and `npm run test:e2e:voice-latency`
// runs it. One JSON line per setting goes to test-results/voice-latency.jsonl.
//
//   OWNCORD_LATENCY_PULSES  pulses per setting (default 10, two phrases each)
//   OWNCORD_LATENCY_ONLY    run only the settings whose name contains this
import type { Page } from "@playwright/test";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fromClientRoot } from "../config/clientRoot";
import { joinVoice, setPrefs } from "../support/media";
import { installSyntheticMic, ONSET_LEVEL, startPulses } from "../support/syntheticMic";
import { test } from "./fixtures";

const OUT = fromClientRoot("test-results/voice-latency.jsonl");
const PULSES = Number(process.env.OWNCORD_LATENCY_PULSES ?? 10);
const ONLY = process.env.OWNCORD_LATENCY_ONLY;
const PERIOD_S = 3.5;
const PAUSE_S = 0.35;

test.use({ media: true });
test.setTimeout(PULSES * PERIOD_S * 1000 + 180_000);

type Tap = "receivers" | "senders" | "raw";

async function installOnsetDetector(page: Page, tap: Tap): Promise<void> {
  await page.evaluate(
    async ([level, tap]) => {
      const worklet = `const LEVEL = ${String(level)};
      class Onset extends AudioWorkletProcessor {
        constructor() { super(); this.quiet = 1e9; }
        process(inputs) {
          const ch = inputs[0] && inputs[0][0];
          if (!ch) return true;
          let peak = 0;
          for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
          if (this.quiet >= 0.15 * sampleRate) this.armed = true;
          if (peak >= LEVEL && this.armed) {
            this.armed = false;
            this.port.postMessage({ hit: currentTime });
          }
          this.quiet = peak < 0.03 ? this.quiet + ch.length : 0;
          return true;
        }
      }
      registerProcessor("onset", Onset);`;
      const ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.audioWorklet.addModule(
        URL.createObjectURL(new Blob([worklet], { type: "text/javascript" })),
      );
      const w = window as unknown as {
        __ocMedia: { peers: RTCPeerConnection[] };
        __synth: { raw: MediaStreamTrack };
        __dets?: Record<string, { hits: number[]; tracks: Set<string> }>;
      };
      const det = { hits: [] as number[], tracks: new Set<string>() };
      (w.__dets ??= {})[tap] = det;
      const candidates = (): (MediaStreamTrack | null)[] => {
        if (tap === "raw") return [w.__synth.raw];
        const out: (MediaStreamTrack | null)[] = [];
        for (const peer of w.__ocMedia.peers) {
          if (tap === "receivers") for (const r of peer.getReceivers()) out.push(r.track);
          else for (const s of peer.getSenders()) out.push(s.track);
        }
        return out;
      };
      const attach = (): void => {
        for (const t of candidates()) {
          if (t === null) continue;
          if (t.kind !== "audio" || t.readyState !== "live" || det.tracks.has(t.id)) continue;
          det.tracks.add(t.id);
          const node = new AudioWorkletNode(ctx, "onset");
          node.port.onmessage = (e) => {
            if (e.data?.hit !== undefined)
              det.hits.push(performance.timeOrigin + performance.now());
          };
          ctx.createMediaStreamSource(new MediaStream([t])).connect(node);
        }
      };
      void ctx.resume();
      attach();
      setInterval(attach, 250);
    },
    [ONSET_LEVEL, tap] as const,
  );
}

interface AudioStats {
  jitterBufferMs: number | null;
  targetMs: number | null;
  minimumMs: number | null;
  rttMs: number | null;
  codec: string | null;
  fmtp: string | null;
  packetsLost: number | null;
  concealed: number | null;
}

async function readAudioStats(page: Page): Promise<AudioStats> {
  return page.evaluate(async () => {
    const w = window as unknown as { __ocMedia: { peers: RTCPeerConnection[] } };
    const out: AudioStats = {
      jitterBufferMs: null,
      targetMs: null,
      minimumMs: null,
      rttMs: null,
      codec: null,
      fmtp: null,
      packetsLost: null,
      concealed: null,
    };
    for (const peer of w.__ocMedia.peers) {
      const report = await peer.getStats();
      const codecs = new Map<string, { mimeType: string; sdpFmtpLine?: string }>();
      report.forEach((s) => {
        if (s.type === "codec") codecs.set(s.id, s);
      });
      report.forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "audio" && s.jitterBufferEmittedCount > 0) {
          out.jitterBufferMs = (s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000;
          out.targetMs = (s.jitterBufferTargetDelay / s.jitterBufferEmittedCount) * 1000;
          out.minimumMs = (s.jitterBufferMinimumDelay / s.jitterBufferEmittedCount) * 1000;
          out.packetsLost = s.packetsLost;
          out.concealed = s.concealedSamples;
          const c = codecs.get(s.codecId);
          out.codec = c?.mimeType ?? null;
          out.fmtp = c?.sdpFmtpLine ?? null;
        }
        if (s.type === "candidate-pair" && s.nominated && s.currentRoundTripTime !== undefined)
          out.rttMs = s.currentRoundTripTime * 1000;
      });
    }
    return out;
  });
}

async function senderCodec(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const w = window as unknown as { __ocMedia: { peers: RTCPeerConnection[] } };
    for (const peer of w.__ocMedia.peers) {
      const report = await peer.getStats();
      const codecs = new Map<string, { mimeType: string; sdpFmtpLine?: string }>();
      report.forEach((s) => {
        if (s.type === "codec") codecs.set(s.id, s);
      });
      let line: string | null = null;
      report.forEach((s) => {
        if (s.type === "outbound-rtp" && s.kind === "audio") {
          const c = codecs.get(s.codecId);
          line = `${c?.mimeType} ${c?.sdpFmtpLine ?? ""}`;
        }
      });
      if (line !== null) return line;
    }
    return null;
  });
}

const SETTINGS: Record<string, Record<string, unknown>> = {
  "gate off (push-to-talk held)": { autoInputSensitivity: false, voiceSensitivity: 100 },
  "automatic voice gate (default)": {},
  "enhanced noise suppression": { noiseSuppression: true, enhancedNoiseSuppression: true },
};

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)]!);
};

for (const [label, prefs] of Object.entries(SETTINGS)) {
  if (ONLY !== undefined && !label.includes(ONLY)) continue;
  test(`voice delay: ${label}`, async ({ alice, bob }) => {
    mkdirSync(dirname(OUT), { recursive: true });
    await setPrefs(alice, prefs);
    await installSyntheticMic(alice, PAUSE_S);
    await joinVoice(bob);
    await joinVoice(alice);
    await installOnsetDetector(alice, "raw");
    await installOnsetDetector(alice, "senders");
    await installOnsetDetector(bob, "receivers");
    // Let the connection, the jitter buffer and the gate's automatic level settle.
    await bob.waitForTimeout(5_000);
    await startPulses(alice, PERIOD_S, PULSES);
    await bob.waitForTimeout(PULSES * PERIOD_S * 1000 + 3_000);
    const onsets = await alice.evaluate(
      () => (window as unknown as { __synth: { onsets: number[] } }).__synth.onsets,
    );
    const hitsOf = (page: Page, tap: Tap) =>
      page.evaluate(
        (t) =>
          (window as unknown as { __dets: Record<string, { hits: number[] }> }).__dets[t]!.hits,
        tap,
      );
    // Even phrases open the gate; odd ones follow the pause.
    const summarize = (hits: number[]) => {
      const opening: number[] = [];
      const afterPause: number[] = [];
      let missed = 0;
      onsets.forEach((onset, i) => {
        const hit = hits.find((h) => h >= onset - 20 && h < onset + 1000);
        if (hit === undefined) missed++;
        else (i % 2 === 0 ? opening : afterPause).push(hit - onset);
      });
      return { missed, opening: median(opening), afterPause: median(afterPause) };
    };
    const row = {
      label,
      prefs,
      phrases: onsets.length,
      raw: summarize(await hitsOf(alice, "raw")),
      sent: summarize(await hitsOf(alice, "senders")),
      received: summarize(await hitsOf(bob, "receivers")),
      bobJitterBuffer: await readAudioStats(bob),
      aliceSends: await senderCodec(alice),
    };
    appendFileSync(OUT, `${JSON.stringify(row)}\n`);
    test.info().annotations.push({ type: "voice-latency", description: JSON.stringify(row) });
  });
}
