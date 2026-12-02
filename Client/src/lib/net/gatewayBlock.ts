/**
 * "A proxy or filter in front of the server is answering instead of it": one
 * state per server session. A security filter (CrowdSec and the like) can
 * answer every request with a captcha or block page until it lifts its
 * decision. The app cannot show that page, so the REST client and the media
 * loaders report it here, automatic work waits, and one probe re-checks with
 * growing gaps until the server itself answers again.
 *
 * Leaf module under `lib/`: the probe is injected, so it imports no API client.
 */

import { setOwnedTimeout } from "../dom";
import { Disposable } from "../disposable";
import { createLogger } from "../logger";
import { registerSessionReset } from "./sessionRegistry";

const log = createLogger("gatewayBlock");

/** Gaps between probes while blocked; the last one repeats. */
export const GATEWAY_PROBE_GAPS_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000, 300_000];

/**
 * Asks the server itself something only it answers in JSON. Resolves true when
 * it did, false when a page, an error or nothing came back. Takes the signal of
 * the attempt, which ends with the session.
 */
export type GatewayProbe = (signal: AbortSignal) => Promise<boolean>;

type BlockListener = (blocked: boolean) => void;

let blocked = false;
let probe: GatewayProbe | null = null;
let probeAttempt: Disposable | null = null;
let probeIndex = 0;
let holdUntil = 0;
const listeners = new Set<BlockListener>();
const waiters = new Set<() => void>();

/** Whether a proxy or filter is answering instead of the server right now. */
export function isGatewayBlocked(): boolean {
  return blocked;
}

/** Install the check that tells when the server itself answers again. */
export function configureGatewayProbe(next: GatewayProbe | null): void {
  probe = next;
}

/**
 * Whether a web page with this status is a filter's answer (a captcha or block
 * page): a 2xx, 403 or 429. A 502, 503 or 504 page is a proxy's page while the
 * server restarts or is down, which is a plain failure, not a block.
 */
export function isFilterPageStatus(status: number): boolean {
  return (status >= 200 && status < 300) || status === 403 || status === 429;
}

/** Whether a Content-Type is a web page, which an API or media route never sends. */
export function isWebPageContentType(contentType: string | null | undefined): boolean {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime === "text/html" || mime === "application/xhtml+xml";
}

function notify(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(blocked);
    } catch (err) {
      log.debug("Gateway block listener failed", { error: String(err) });
    }
  }
}

function releaseWaiters(): void {
  const pending = [...waiters];
  waiters.clear();
  for (const resolve of pending) resolve();
}

function clearBlock(): void {
  probeAttempt?.destroy();
  probeAttempt = null;
  probeIndex = 0;
  if (!blocked) return;
  blocked = false;
  notify();
  releaseWaiters();
}

function scheduleProbe(attempt: Disposable): void {
  const gap = GATEWAY_PROBE_GAPS_MS[Math.min(probeIndex, GATEWAY_PROBE_GAPS_MS.length - 1)]!;
  probeIndex += 1;
  setOwnedTimeout(attempt.signal, () => void runProbe(attempt), gap);
}

async function runProbe(attempt: Disposable): Promise<void> {
  let reached = false;
  try {
    // Without a probe nothing can tell, so the block does not outlive one gap.
    reached = probe === null ? true : await probe(attempt.signal);
  } catch (err) {
    log.debug("Gateway probe failed", { error: String(err) });
  }
  if (attempt.signal.aborted || probeAttempt !== attempt) return;
  if (reached) clearBlock();
  else scheduleProbe(attempt);
}

/** The server itself answered in JSON: whatever blocked it has lifted, so end the block now. */
export function reportServerAnswered(): void {
  if (blocked) clearBlock();
}

/** A reply came from a proxy or filter, not the server. Idempotent. */
export function reportGatewayPage(): void {
  if (blocked) return;
  blocked = true;
  // The reply that reported it logged the details; this is the state change.
  log.debug("A proxy or filter is answering instead of the server");
  const attempt = new Disposable();
  probeAttempt = attempt;
  probeIndex = 0;
  scheduleProbe(attempt);
  notify();
}

/**
 * Resolves once the block is clear (at once when there is none). Rejects with an
 * AbortError when `signal` aborts first. A session end also resolves it: the
 * caller's own session checks then drop the work.
 */
export function whenGatewayClear(signal?: AbortSignal): Promise<void> {
  if (!blocked) return Promise.resolve();
  if (signal?.aborted === true) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    const done = (): void => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = (): void => {
      waiters.delete(done);
      reject(abortError());
    };
    waiters.add(done);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Like `whenGatewayClear`, but asks again once woken: a block that started
 * again in between holds the caller back again.
 */
export async function untilGatewayClear(signal?: AbortSignal): Promise<void> {
  if (!blocked) return;
  await whenGatewayClear(signal);
  await untilGatewayClear(signal);
}

function abortError(): DOMException {
  // i18n-exempt: AbortError cancellation signal, never rendered
  return new DOMException("Waiting for the gateway was cancelled", "AbortError");
}

/**
 * Hear the block start and clear. `signal` ends the subscription; the returned
 * function does the same.
 */
export function onGatewayBlockChange(listener: BlockListener, signal?: AbortSignal): () => void {
  if (signal?.aborted === true) return () => {};
  listeners.add(listener);
  const off = (): void => {
    listeners.delete(listener);
    signal?.removeEventListener("abort", off);
  };
  signal?.addEventListener("abort", off, { once: true });
  return off;
}

/** The longest a 429's Retry-After may hold automatic work, whatever the header says. */
export const MAX_AUTOMATIC_HOLD_MS = 5 * 60 * 1000;

/** The server asked for a pause (429 Retry-After): automatic work waits that long, at most 5 minutes. */
export function holdAutomaticWork(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  holdUntil = Math.max(holdUntil, Date.now() + Math.min(ms, MAX_AUTOMATIC_HOLD_MS));
}

/** Milliseconds automatic paging still has to wait on a server request to pause; 0 when none. */
export function automaticWorkHeldMs(): number {
  return Math.max(0, holdUntil - Date.now());
}

// App-lifetime: the state is per server session and resets with it.
void registerSessionReset(
  "gatewayBlock:state",
  () => {
    holdUntil = 0;
    clearBlock();
  },
  { phase: "session" },
);
