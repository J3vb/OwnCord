// The host bindings of Windows own screen and window capture
// (`src-tauri/src/windows_capture/`), loaded on first use by `./hostCapture.ts`.
// The host posts each capture's shared buffers to the page while
// `start_host_capture` runs, tagged with the capture's session, so the
// listener is in place before the first start and the buffers wait here until
// their start claims them.
import { createLogger } from "@lib/logger";
import type {
  HostCapture,
  HostCaptureErrorCode,
  HostCaptureRequest,
  HostCaptureSession,
  HostCaptureSource,
  HostCaptureStart,
  HostCaptureUpdate,
} from "../contracts/hostCapture";
import { tryInvoke } from "./nativeInvoke";

const log = createLogger("hostCapture");

/** Buffers a capture is handed: three, one per slot. */
const SLOTS = 3;
/** How long a start waits for its buffers after the host answered. */
const BUFFER_WAIT_MS = 2000;

interface SharedBufferEvent extends Event {
  readonly additionalData?: unknown;
  getBuffer(): ArrayBuffer;
}

interface WebviewBridge {
  addEventListener(type: "sharedbufferreceived", listener: (e: SharedBufferEvent) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}

function bridge(): WebviewBridge | null {
  const chrome = (globalThis as { chrome?: { webview?: Partial<WebviewBridge> } }).chrome;
  const webview = chrome?.webview;
  return typeof webview?.addEventListener === "function" &&
    typeof webview.releaseBuffer === "function"
    ? (webview as WebviewBridge)
    : null;
}

/** How long buffers nobody claimed are kept: well past the longest start
 *  (the host waits up to 3 s for a first frame). */
const STRAY_MS = 10_000;

/** Buffers that arrived, by session then slot, and when the first came. */
const arrived = new Map<number, ArrayBuffer[]>();
const arrivedAt = new Map<number, number>();
/** Sessions whose start gave up waiting: their late buffers go straight back. */
const abandoned = new Set<number>();
/** A start waiting for its session's buffers. */
const waiting = new Map<number, () => void>();
let listening = false;

function tagOf(data: unknown): { session: number; slot: number } | null {
  if (typeof data !== "object" || data === null) return null;
  const { ownCordCapture, slot } = data as { ownCordCapture?: unknown; slot?: unknown };
  return Number.isInteger(ownCordCapture) && Number.isInteger(slot)
    ? { session: ownCordCapture as number, slot: slot as number }
    : null;
}

function release(buffers: readonly ArrayBuffer[]): void {
  const webview = bridge();
  for (const b of buffers) {
    try {
      webview?.releaseBuffer(b);
    } catch (err) {
      log.debug("releaseBuffer failed", err);
    }
  }
}

function onBuffer(e: SharedBufferEvent): void {
  const tag = tagOf(e.additionalData);
  if (tag === null || tag.slot < 0 || tag.slot >= SLOTS) return;
  if (abandoned.has(tag.session)) {
    release([e.getBuffer()]);
    return;
  }
  if (!arrivedAt.has(tag.session)) arrivedAt.set(tag.session, Date.now());
  const slots = arrived.get(tag.session) ?? [];
  slots[tag.slot] = e.getBuffer();
  arrived.set(tag.session, slots);
  if (slots.filter(Boolean).length === SLOTS) waiting.get(tag.session)?.();
}

function listen(): boolean {
  const webview = bridge();
  if (webview === null) return false;
  if (!listening) {
    webview.addEventListener("sharedbufferreceived", onBuffer);
    listening = true;
  }
  return true;
}

/** Hand a start its buffers once all have arrived, or null after the wait. */
function claim(session: number): Promise<ArrayBuffer[] | null> {
  const take = (): ArrayBuffer[] | null => {
    const slots = arrived.get(session);
    if (slots === undefined || slots.filter(Boolean).length !== SLOTS) return null;
    arrived.delete(session);
    arrivedAt.delete(session);
    return slots;
  };
  const ready = take();
  if (ready !== null) return Promise.resolve(ready);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(session);
      abandoned.add(session);
      dropSession(session);
      resolve(null);
    }, BUFFER_WAIT_MS);
    waiting.set(session, () => {
      clearTimeout(timer);
      waiting.delete(session);
      resolve(take());
    });
  });
}

function dropSession(session: number): void {
  const slots = arrived.get(session);
  arrived.delete(session);
  arrivedAt.delete(session);
  if (slots !== undefined) release(slots.filter(Boolean));
}

/** Give back buffers nobody claimed for a long time: a start the host failed
 *  after posting them, so the page never learnt its session. */
function dropStrays(): void {
  const now = Date.now();
  for (const [session, at] of arrivedAt) {
    if (now - at >= STRAY_MS && !waiting.has(session)) dropSession(session);
  }
}

function codeOf(reason: unknown): HostCaptureErrorCode {
  return reason === "unavailable" || reason === "not_found" ? reason : "failed";
}

interface Started {
  session: number;
  url: string;
  width: number;
  height: number;
}

async function start(request: HostCaptureRequest): Promise<HostCaptureStart> {
  if (!listen()) return { ok: false, code: "unavailable" };
  dropStrays();
  const res = await tryInvoke<Started>("start_host_capture", { ...request });
  if (!res.ok) {
    log.warn("start_host_capture failed", res.error.message);
    return { ok: false, code: codeOf(res.error.reason) };
  }
  const { session, url, width, height } = res.value;
  const buffers = await claim(session);
  if (buffers === null) {
    log.warn("Shared buffers did not arrive", { session });
    await tryInvoke<void>("stop_host_capture", { session });
    return { ok: false, code: "failed" };
  }
  return { ok: true, capture: { session, url, width, height, buffers } };
}

async function stop(capture: HostCaptureSession): Promise<void> {
  const res = await tryInvoke<void>("stop_host_capture", { session: capture.session });
  if (!res.ok) log.debug("stop_host_capture failed", res.error.message);
  release(capture.buffers);
}

async function available(): Promise<boolean> {
  if (bridge() === null) return false;
  const res = await tryInvoke<boolean>("host_capture_available");
  return res.ok && res.value === true;
}

async function sources(thumbnails: boolean): Promise<readonly HostCaptureSource[] | null> {
  const res = await tryInvoke<HostCaptureSource[]>("list_capture_sources", { thumbnails });
  if (!res.ok) {
    log.warn("list_capture_sources failed", res.error.message);
    return null;
  }
  return Array.isArray(res.value) ? res.value : null;
}

async function update(request: HostCaptureUpdate): Promise<boolean> {
  const res = await tryInvoke<boolean>("update_host_capture", { ...request });
  if (!res.ok) {
    log.debug("update_host_capture failed", res.error.message);
    return false;
  }
  return res.value === true;
}

export const hostCapture: HostCapture = { available, sources, start, update, stop };
