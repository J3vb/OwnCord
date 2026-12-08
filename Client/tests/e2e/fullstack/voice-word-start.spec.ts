/**
 * The voice gate holds the microphone back by its lookahead so the word that
 * opens it keeps its first syllable, then drops that delay in the next pause.
 * Alice's microphone is a synthetic track playing two phrases of speech with
 * a short pause between them; the track her app hands to WebRTC is compared
 * with that input phrase by phrase: each phrase arrives whole, the first one
 * behind by the lookahead, the one after the pause without it.
 */
import { expect, test } from "./fixtures";
import { joinVoice, setPrefs } from "../support/media";
import {
  installSyntheticMic,
  startPulses,
  startRecording,
  stopRecording,
} from "../support/syntheticMic";

const PULSES = 3;
const PERIOD_S = 3.5;
const PAUSE_S = 0.35;

test.use({ media: true });
test.setTimeout(120_000);

// The level gate holds through any pause under ~500 ms, so it can catch up in
// every pause; one may miss when a busy main thread delivers the pause report
// too late to use. The speech model may score the end of a phrase as quiet and
// close inside the pause; the next phrase then reopens it with the full
// lookahead, as it should, so that setting only has to catch up once.
const SETTINGS = [
  { name: "the automatic voice gate", lookaheadMs: 50, catchUps: PULSES - 1, prefs: {} },
  {
    name: "Enhanced noise suppression",
    lookaheadMs: 100,
    catchUps: 1,
    prefs: { noiseSuppression: true, enhancedNoiseSuppression: true },
  },
];

for (const { name, lookaheadMs, catchUps, prefs } of SETTINGS) {
  test(`with ${name}, every phrase keeps its start and the delay goes after the first`, async ({
    alice,
  }) => {
    await setPrefs(alice, prefs);
    await installSyntheticMic(alice, PAUSE_S);
    await joinVoice(alice);
    // The capture, the gate's start-up grace and its automatic level settle.
    await alice.waitForTimeout(4_000);
    await startRecording(alice);
    await startPulses(alice, PERIOD_S, PULSES);
    await alice.waitForTimeout(PULSES * PERIOD_S * 1000 + 1_000);
    const phrases = await stopRecording(alice);

    expect(phrases).toHaveLength(PULSES * 2);
    for (const phrase of phrases) {
      // A start clipped by even ~10 ms of loud speech reads well under 0.9.
      expect(phrase.startRatio, JSON.stringify(phrases)).toBeGreaterThan(0.9);
      expect(phrase.wholeRatio, JSON.stringify(phrases)).toBeGreaterThan(0.9);
    }
    let caughtUp = 0;
    for (let k = 0; k < PULSES; k++) {
      const [opening, afterPause] = [phrases[2 * k]!, phrases[2 * k + 1]!];
      expect(opening.lagMs, JSON.stringify(phrases)).toBeGreaterThan(lookaheadMs - 10);
      if (afterPause.lagMs < opening.lagMs - (lookaheadMs - 20)) caughtUp++;
    }
    expect(caughtUp, JSON.stringify(phrases)).toBeGreaterThanOrEqual(catchUps);
  });
}
