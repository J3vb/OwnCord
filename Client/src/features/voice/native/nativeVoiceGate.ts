// The native room's input-sensitivity gate, split from nativeRoom.ts. The
// session's capture gates on a threshold (on the web path's scale) and
// reports its verdicts and levels; "auto" runs the web path's noise-floor
// estimate over those levels here and retunes the session's gate as it moves.
import { NoiseFloorTracker } from "../../../lib/voice/noiseFloor";

/** Input sensitivity for a NativeRoom: the threshold a new capture opens
 *  behind, who hears its verdicts and the automatic estimate. */
export class NativeVoiceGate {
  /** The threshold; 0 runs no gate. */
  threshold = 0;
  private onSpeaking: (speaking: boolean | null) => void = () => {};
  /** Automatic sensitivity's estimate; null on a fixed threshold. */
  private autoFloor: NoiseFloorTracker | null = null;
  private onAutoThreshold: (threshold: number) => void = () => {};

  /** `send` sets the live session's gate, when there is one; `retune` moves
   *  an automatic threshold without restarting the gate. */
  constructor(private readonly send: (threshold: number, retune: boolean) => void) {}

  /** Verdicts go to `onSpeaking`: open at the start, as the web detector
   *  starts, and null when 0 runs no gate. "auto" starts at `auto.seed` and
   *  tells `auto.onThreshold` each step. */
  set(
    gate: number | "auto",
    onSpeaking: (speaking: boolean | null) => void,
    auto?: { seed?: number; onThreshold?: (threshold: number) => void },
  ): void {
    this.autoFloor = gate === "auto" ? new NoiseFloorTracker(auto?.seed) : null;
    this.onAutoThreshold = auto?.onThreshold ?? (() => {});
    this.threshold = this.autoFloor?.threshold ?? (gate === "auto" ? 0 : gate);
    this.onSpeaking = onSpeaking;
    onSpeaking(this.threshold > 0 ? true : null);
    this.send(this.threshold, false);
  }

  /** The session's gate opened or closed. */
  verdict(open: boolean): void {
    if (this.threshold > 0) this.onSpeaking(open);
  }

  /** A capture level report: automatic sensitivity follows the noise floor,
   *  taking the new level without restarting, as the web detector's worklet
   *  does. */
  level(rms: number): void {
    const next = this.autoFloor?.push(rms, performance.now()) ?? null;
    if (next === null) return;
    this.threshold = next;
    this.onAutoThreshold(next);
    this.send(next, true);
  }

  /** Drop the noise floor learned behind an old input volume, as the web
   *  detector's resetFloor does. */
  resetFloor(): void {
    this.autoFloor?.reset(performance.now());
  }
}
