// Suspends the mic processor while its microphone track stays muted. A mute
// stops the capture (stopMicTrackOnMute), so the processor would only render
// silence through RNNoise, the voice gate and the speech worker.

import { TrackEvent, type LocalAudioTrack } from "livekit-client";
import type { MicProcessor } from "@lib/voice/micProcessor";

/** How long a muted microphone's processor keeps rendering before it is
 *  suspended. The stopped capture feeds it silence, so by then the gate has
 *  closed, the lookahead holds no speech and the speech model has seen
 *  silence: a resume starts from a quiet graph. A quick mute and unmute
 *  never suspends it at all. */
export const MIC_IDLE_GRACE_MS = 5000;

export interface MicIdleWatch {
  /** Resume the processor. While the track is still muted (an unmute in
   *  flight, or one that failed) it is suspended again after the grace. */
  wake(): void;
  /** Stop following the track. The processor is left as it is: destroy()
   *  resumes a suspended one itself. */
  stop(): void;
}

/** Follow `track`'s mutes: suspend `processor` once the track has been muted
 *  for the grace period with `gateClosed()` true (an open gate waits another
 *  grace), and resume it on unmute. */
export function watchMicIdle(
  track: LocalAudioTrack,
  processor: MicProcessor,
  gateClosed: () => boolean,
): MicIdleWatch {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = (): void => {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      if (!track.isMuted) return;
      // The stopped capture's silence closes an open gate within a second; one
      // that stays open only re-arms this, once a grace, until the unmute.
      if (gateClosed()) void processor.setIdle(true);
      else schedule();
    }, MIC_IDLE_GRACE_MS);
  };
  const wake = (): void => {
    void processor.setIdle(false);
    if (track.isMuted) schedule();
    else cancel();
  };
  track.on(TrackEvent.Muted, schedule);
  track.on(TrackEvent.Unmuted, wake);
  if (track.isMuted) schedule();
  return {
    wake,
    stop(): void {
      track.off(TrackEvent.Muted, schedule);
      track.off(TrackEvent.Unmuted, wake);
      cancel();
    },
  };
}
