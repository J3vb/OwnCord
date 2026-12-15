// Page stall trace: one log line per long stall of the page's main thread,
// naming the scripts that ran and splitting the time into script and render
// work. A stall with little script time points at drawing or the GPU, one
// full of script time at the app's own code. Built on Chromium's long
// animation frame report, so WebKitGTK and old WebView2 builds log nothing.
import { createLogger } from "../logger";

const log = createLogger("stallTrace");

/** Frames shorter than this are ordinary jank, not a freeze worth a line. */
export const STALL_MIN_MS = 1000;
/** Lines per minute, so a page that keeps freezing cannot fill the log. */
export const STALL_LINES_PER_MINUTE = 5;
const MINUTE_MS = 60_000;
const TOP_SCRIPTS = 3;

/** The fields of a long animation frame script entry this trace reads. */
export interface StallScript {
  readonly duration: number;
  readonly invokerType?: string;
  readonly invoker?: string;
  readonly sourceURL?: string;
  readonly sourceFunctionName?: string;
}

/** The fields of a long animation frame entry this trace reads. */
export interface StallFrame {
  readonly startTime: number;
  readonly duration: number;
  readonly blockingDuration?: number;
  readonly renderStart?: number;
  readonly scripts?: readonly StallScript[];
}

interface ObserverLike {
  observe(options: { type: string; buffered?: boolean }): void;
  disconnect(): void;
}

type ObserverCtor = new (
  callback: (list: { getEntries(): readonly unknown[] }) => void,
) => ObserverLike;

export interface StallTraceDeps {
  readonly Observer?: ObserverCtor;
  readonly supportedTypes?: readonly string[];
  readonly now?: () => number;
  readonly warn?: (message: string, data: unknown) => void;
}

/** A URL cut to its file name: paths can hold a user's home folder. */
function fileName(value: string | undefined): string {
  if (value === undefined || value === "") return "";
  if (!value.includes("://")) return value;
  const path = value.split(/[?#]/, 1)[0] ?? "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function describeScript(script: StallScript): Record<string, unknown> {
  return {
    ms: Math.round(script.duration),
    by: script.invokerType ?? "",
    invoker: fileName(script.invoker),
    fn: script.sourceFunctionName ?? "",
    file: fileName(script.sourceURL),
  };
}

/** The log fields for one stalled frame. */
export function describeStall(frame: StallFrame): Record<string, unknown> {
  const scripts = frame.scripts ?? [];
  const scriptMs = scripts.reduce((sum, s) => sum + s.duration, 0);
  const end = frame.startTime + frame.duration;
  const renderMs =
    frame.renderStart !== undefined && frame.renderStart > 0 ? end - frame.renderStart : 0;
  const top = scripts.toSorted((a, b) => b.duration - a.duration).slice(0, TOP_SCRIPTS);
  return {
    ms: Math.round(frame.duration),
    blockingMs: Math.round(frame.blockingDuration ?? frame.duration),
    scriptMs: Math.round(scriptMs),
    renderMs: Math.round(Math.max(0, renderMs)),
    otherMs: Math.round(Math.max(0, frame.duration - scriptMs - Math.max(0, renderMs))),
    scripts: top.map(describeScript),
  };
}

function isFrame(entry: unknown): entry is StallFrame {
  if (typeof entry !== "object" || entry === null) return false;
  const { duration, startTime } = entry as Partial<StallFrame>;
  return typeof duration === "number" && typeof startTime === "number";
}

/** Count lines per minute; the next line after a full minute says how many
 *  stalls were left out, so a burst still shows in the log. */
function createLimiter(now: () => number): {
  take(): boolean;
  dropped(): number;
} {
  let windowStart = Number.NEGATIVE_INFINITY;
  let used = 0;
  let skipped = 0;
  return {
    take() {
      const t = now();
      if (t - windowStart >= MINUTE_MS) {
        windowStart = t;
        used = 0;
      }
      if (used >= STALL_LINES_PER_MINUTE) {
        skipped++;
        return false;
      }
      used++;
      return true;
    },
    dropped() {
      const n = skipped;
      skipped = 0;
      return n;
    },
  };
}

/** Start the trace for the page's lifetime. Returns a stop function; a
 *  webview without long animation frame reports gets a no-op one. */
export function installStallTrace(deps: StallTraceDeps = {}): () => void {
  const Observer =
    deps.Observer ?? (typeof PerformanceObserver === "undefined" ? undefined : PerformanceObserver);
  const supported =
    deps.supportedTypes ??
    (typeof PerformanceObserver === "undefined" ? [] : PerformanceObserver.supportedEntryTypes);
  if (Observer === undefined || !supported.includes("long-animation-frame")) return () => {};
  const warn = deps.warn ?? ((message: string, data: unknown) => log.warn(message, data));
  const limiter = createLimiter(deps.now ?? (() => performance.now()));

  let observer: ObserverLike;
  try {
    observer = new Observer((list) => {
      for (const entry of list.getEntries()) {
        if (!isFrame(entry) || entry.duration < STALL_MIN_MS) continue;
        if (!limiter.take()) continue;
        const dropped = limiter.dropped();
        const fields = describeStall(entry);
        // i18n-exempt: diagnostic log line for support bundles
        warn("Page stalled", dropped > 0 ? { ...fields, droppedBefore: dropped } : fields);
      }
    });
    observer.observe({ type: "long-animation-frame", buffered: true });
  } catch (err) {
    log.debug("Stall trace unavailable", err);
    return () => {};
  }
  return () => observer.disconnect();
}
