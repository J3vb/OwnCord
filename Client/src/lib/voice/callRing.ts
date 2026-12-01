/**
 * Incoming-call ring state.
 *
 * A "call" in a DM is not a server-side object — it is somebody being present
 * in that DM's voice channel. Ringing is the ephemeral nudge that says "come
 * look", and this module is the whole of its client-side lifetime:
 *
 *      (none) --call_incoming--> ringing --accept---> (none)  [+ join voice]
 *                                       --decline--> (none)  [+ call_decline]
 *                                       --timeout--> (none)   after 30s [+ missed]
 *                                       --ringer left-> (none)  [+ missed]
 *
 * It is kept apart from the banner that draws it because the interesting part
 * is the transitions, and a statechart with no DOM in it is a statechart that
 * can be tested without one. Every exit runs through `stopRinging`, so there
 * is exactly one place that can leave the chime playing.
 */

export const RING_TIMEOUT_MS = 30_000;

/** A ring in flight. */
export interface RingState {
  readonly channelId: number;
  readonly fromUserId: number;
  readonly fromUsername: string;
  /** When this ring (or this redial of it) arrived, in ms since the epoch:
   *  its 30 s answer window counts from here, whatever surface shows it. */
  readonly startedAt?: number;
}

/** Why a ring ended. Reported so the caller knows whether to answer back. */
export type RingEndReason = "accepted" | "declined" | "timeout" | "ringer-left" | "superseded";

export interface RingControllerOptions {
  /** Draw (or clear, with null) the incoming-call banner. */
  readonly onRingStateChange: (state: RingState | null) => void;
  /** Start/stop the repeating chime. */
  readonly onChime: (playing: boolean) => void;
  /** Join the DM's voice channel — the accept action. */
  readonly onAccept: (channelId: number) => void;
  /** Tell the ringer we are not picking up. Not sent on timeout: a timeout is
   *  "nobody was there", and the ringer's own 30s window covers it. */
  readonly onDecline: (channelId: number) => void;
  /** A new ring began: not a redial of the ring already on screen. The OS
   *  notification and the attention request hang off this, once per ring. */
  readonly onRingStart?: (state: RingState) => void;
  /** The ring on screen was rung again and its 30s started over, so whatever
   *  shows it for a set time can start over too. */
  readonly onRedial?: (state: RingState) => void;
  /** The ring ended with nobody answering: the timeout, or the ringer
   *  hanging up first. An accept, a decline or a newer call is not a miss. */
  readonly onMissed?: (state: RingState) => void;
  /** The ring ended, however it ended; reported before `onMissed`.
   *  `reason` is set where the end is known: "superseded" is a ring replaced by
   *  a ring from another channel (3B-4), which the page reports as missed. */
  readonly onRingEnd?: (state: RingState, reason?: RingEndReason) => void;
  /** Test seam for the 30s timer. */
  readonly setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface RingController {
  /** A call_incoming arrived. */
  readonly incoming: (state: RingState) => void;
  /** The user accepted. No-op when nothing is ringing. */
  readonly accept: () => void;
  /** The user declined. No-op when nothing is ringing. */
  readonly decline: () => void;
  /**
   * A call_declined arrived, or the ringer left the DM's voice channel — both
   * mean "stop ringing for this channel". Ignored when the current ring is for
   * a different channel, so a stale signal cannot silence a live call. Only
   * `reason: "ringer-left"` reports a missed call.
   */
  readonly cancel: (channelId: number, reason?: RingEndReason) => void;
  /** The ring in flight, or null. */
  readonly current: () => RingState | null;
  /** Tear down: stops the chime and the timer. */
  readonly destroy: () => void;
}

export function createRingController(opts: RingControllerOptions): RingController {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h));

  let state: RingState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function stopRinging(reason?: RingEndReason): void {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (state === null) return;
    const ended = state;
    state = null;
    opts.onChime(false);
    opts.onRingStateChange(null);
    opts.onRingEnd?.(ended, reason);
  }

  function incoming(next: RingState): void {
    // A second ring replaces the first rather than queueing: two banners at
    // once is two decisions the user did not ask to make, and the newer ring
    // is the one they can still answer.
    if (state !== null && state.channelId !== next.channelId) {
      stopRinging("superseded");
    }
    const redial = state !== null;
    state = next;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      // No decline goes back to the ringer (see onDecline's comment), but the
      // callee is told they missed it.
      const missed = state;
      stopRinging("timeout");
      if (missed !== null) opts.onMissed?.(missed);
    }, RING_TIMEOUT_MS);
    opts.onRingStateChange(next);
    opts.onChime(true);
    if (redial) opts.onRedial?.(next);
    else opts.onRingStart?.(next);
  }

  function accept(): void {
    const active = state;
    if (active === null) return;
    stopRinging("accepted");
    opts.onAccept(active.channelId);
  }

  function decline(): void {
    const active = state;
    if (active === null) return;
    stopRinging("declined");
    opts.onDecline(active.channelId);
  }

  function cancel(channelId: number, reason?: RingEndReason): void {
    if (state === null || state.channelId !== channelId) return;
    const missed = reason === "ringer-left" ? state : null;
    stopRinging(reason);
    if (missed !== null) opts.onMissed?.(missed);
  }

  return {
    incoming,
    accept,
    decline,
    cancel,
    current: () => state,
    destroy: () => stopRinging(),
  };
}

/**
 * Outgoing-call state: the caller's side of a ring.
 *
 *      (none) --start--> ringing --every callee declined--> declined
 *                                --30s, nobody joined-----> no-answer
 *      (none) --start, 1:1 callee offline--> offline        no window, no ringback
 *      any    --clear--> (none)   someone joined, or the caller left
 *
 * The server holds no call record, so the caller's only signals are the
 * callees' call_declined frames and the room filling up; everything else is
 * this client's own 30s window, the same RING_TIMEOUT_MS the callees ring for.
 * A declined or unanswered call leaves the caller in the room (Ring again),
 * so `clear` is the only way back to (none).
 */
export type OutgoingCallPhase = "ringing" | "declined" | "no-answer" | "offline";

export interface OutgoingCallState {
  readonly channelId: number;
  readonly phase: OutgoingCallPhase;
  /** Callees who have neither joined nor declined. */
  readonly pending: readonly number[];
}

export interface OutgoingCallOptions {
  readonly onChange: (state: OutgoingCallState | null) => void;
  /** The caller's ringback: true while `phase === "ringing"`, false the moment
   *  the ring ends for any reason. Never true after `clear`. */
  readonly onRingback?: (playing: boolean) => void;
  /** The ring ended without a call: declined, unanswered, or the 1:1 callee
   *  offline. Once per ring, after `onRingback(false)` and `onChange`; never
   *  for a ring that was answered or that the caller ended. */
  readonly onUnanswered?: () => void;
  /** Test seam for the 30s timer. */
  readonly setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface OutgoingCall {
  /** A ring went out (or went out again) to these callees. `offline`: the
   *  1:1 callee shows as offline, so say so at once rather than ring back for
   *  the whole window. */
  readonly start: (channelId: number, calleeIds: readonly number[], offline?: boolean) => void;
  /** A callee's call_declined arrived. Ignored for any other channel. */
  readonly declined: (channelId: number, userId: number) => void;
  /** Someone joined, or the caller left: the ring is over. */
  readonly clear: () => void;
  readonly current: () => OutgoingCallState | null;
  readonly destroy: () => void;
}

export function createOutgoingCall(opts: OutgoingCallOptions): OutgoingCall {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h));

  let state: OutgoingCallState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the ringback is currently playing, so it is toggled once per
   *  phase change and not on every pending update. */
  let ringbackPlaying = false;

  function stopTimer(): void {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  }

  function set(next: OutgoingCallState | null): void {
    state = next;
    const playing = next?.phase === "ringing";
    if (playing !== ringbackPlaying) {
      ringbackPlaying = playing;
      opts.onRingback?.(playing);
    }
    opts.onChange(next);
  }

  /** The ring is over without a call. */
  function end(next: OutgoingCallState): void {
    set(next);
    opts.onUnanswered?.();
  }

  function start(channelId: number, calleeIds: readonly number[], offline = false): void {
    stopTimer();
    if (offline) {
      end({ channelId, phase: "offline", pending: [...calleeIds] });
      return;
    }
    timer = setTimer(() => {
      timer = null;
      if (state?.phase === "ringing") end({ ...state, phase: "no-answer" });
    }, RING_TIMEOUT_MS);
    set({ channelId, phase: "ringing", pending: [...calleeIds] });
  }

  function declined(channelId: number, userId: number): void {
    if (state === null || state.channelId !== channelId || state.phase !== "ringing") return;
    const pending = state.pending.filter((id) => id !== userId);
    if (pending.length === state.pending.length) return;
    // In a group a decline only takes that person off the list: the call
    // is still ringing for everyone else.
    if (pending.length > 0) {
      set({ ...state, pending });
      return;
    }
    stopTimer();
    end({ ...state, phase: "declined", pending });
  }

  function clear(): void {
    stopTimer();
    if (state !== null) set(null);
  }

  return { start, declined, clear, current: () => state, destroy: clear };
}
