/**
 * The running time on an occupied voice channel's row. The row model carries
 * only the session's start (`timerStartedAtMs`); the text is drawn from it
 * here and rewritten once a second by one interval per sidebar, which runs
 * only while some timer is on screen.
 */

import { serverNow } from "@lib/net/serverClock";
import { formatDuration } from "@lib/text/duration";

/** The elapsed time since `startedAtMs` (server clock), as "m:ss" or "h:mm:ss". */
export function voiceTimerText(startedAtMs: number, now: number = serverNow()): string {
  return formatDuration(now - startedAtMs);
}

/** Rewrite every timer under the wrappers; false when there was none. */
function tickTimers(wrappers: ReadonlyMap<number, { readonly el: Element }>): boolean {
  const now = serverNow();
  let any = false;
  for (const { el: root } of wrappers.values()) {
    for (const el of root.querySelectorAll<HTMLElement>(".ch-timer[data-started-at]")) {
      any = true;
      const text = voiceTimerText(Number(el.dataset.startedAt), now);
      if (el.textContent !== text) el.textContent = text;
    }
  }
  return any;
}

export interface VoiceTimerTicker {
  /** Start ticking if not already; call after drawing a timer. */
  readonly ensure: () => void;
}

/**
 * One ticker over the sidebar's live voice wrappers. It stops by itself on a
 * tick that finds no timer, and for good when `signal` aborts.
 */
export function createVoiceTimerTicker(
  wrappers: ReadonlyMap<number, { readonly el: Element }>,
  signal: AbortSignal,
): VoiceTimerTicker {
  let handle: ReturnType<typeof setInterval> | null = null;
  const stop = (): void => {
    if (handle === null) return;
    clearInterval(handle);
    handle = null;
  };
  signal.addEventListener("abort", stop, { once: true });
  return {
    ensure: () => {
      if (handle !== null || signal.aborted) return;
      handle = setInterval(() => {
        if (!tickTimers(wrappers)) stop();
      }, 1000);
    },
  };
}
