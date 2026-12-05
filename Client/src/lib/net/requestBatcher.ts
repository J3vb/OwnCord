/**
 * Plain GETs fired in the same tick go out as one `POST /batch` when the server
 * advertises `batch_reads`. Each caller still gets exactly what it would have
 * got alone: an entry's answer is handed back as a `Response` carrying the
 * entry's status, JSON body and `Retry-After`, so the REST client's reply
 * checks, 401 handling and 429 hold run unchanged per caller. Anything the
 * batch cannot answer (an older server, an entry too large, the batch limit)
 * is fetched directly for the same caller.
 *
 * One batcher per API client; `clear()` is its session reset.
 */

import { desktop } from "../../platform/desktop";
import { Disposable } from "../disposable";
import { createLogger } from "../logger";
import { readReply } from "../apiReply";
import type { OnUnauthorized } from "../apiShared";
import { isWebPageContentType } from "./gatewayBlock";
import { batchReadsEnabled } from "./serverCapabilities";

const log = createLogger("requestBatcher");

/** The server's cap on entries in one batch. */
export const BATCH_MAX_ENTRIES = 20;

/** The server's cap on a path's length, in bytes. */
const BATCH_MAX_PATH_LENGTH = 2048;

/**
 * The routes a batch may carry, as `/api/v1`-relative path patterns without the
 * query. A mirror of `batchAllowed` in `Server/api/batch_handler.go`; a contract
 * test fails when the two differ.
 */
export const BATCH_ALLOWED_PATTERNS: readonly string[] = [
  "^/auth/me$",
  "^/users/me/recovery-kit$",
  "^/users/me/sessions$",
  "^/users/me/api-tokens$",
  "^/users/me/privacy$",
  "^/users/me/notes/[0-9]+$",
  "^/users/me/storage$",
  "^/users/me/moderation$",
  "^/dms/?$",
  "^/dm-requests/?$",
  "^/blocks/?$",
  "^/emoji/?$",
  "^/stickers/?$",
  "^/gif/favorites$",
  "^/push/vapid$",
  "^/channels/[0-9]+/messages$",
  "^/channels/[0-9]+/messages/around/[0-9]+$",
  "^/channels/[0-9]+/pins$",
  "^/channels/[0-9]+/threads$",
  "^/threads/[0-9]+$",
  "^/reports/mine$",
  "^/appeals/mine$",
];

const ALLOWED = BATCH_ALLOWED_PATTERNS.map((pattern) => new RegExp(pattern));

/** One entry of a batch reply. */
export interface BatchReadEntry {
  readonly id: string;
  readonly status: number;
  /** Seconds, present only when the route set `Retry-After`. */
  readonly retry_after?: number;
  readonly body: unknown;
}

/** The reply of `POST /batch`, entries in request order. */
export interface BatchReadsResponse {
  readonly responses: readonly BatchReadEntry[];
}

/** How one GET reaches the server, as `doFetch` sees it. */
export interface GetTransport {
  readonly send: (
    origin: string,
    prefix: string,
    path: string,
    init: RequestInit,
  ) => Promise<Response>;
  /** Replaces the client's sign-out callback for this call, when set. */
  readonly onUnauthorized?: OnUnauthorized;
}

/** What `doFetch` does without a batcher: one request, sent now. */
export const directTransport: GetTransport = {
  send: (origin, prefix, path, init) => desktop.http.fetch(`${origin}${prefix}${path}`, init),
};

/** Whether `path` (relative to `/api/v1`, with its query) may ride in a batch. */
export function isBatchablePath(path: string): boolean {
  if (path.length > BATCH_MAX_PATH_LENGTH || !path.startsWith("/")) return false;
  // eslint-disable-next-line no-control-regex -- the server refuses control characters and spaces
  if (/[\u0000- \u007f\\#]/.test(path)) return false;
  const pathPart = path.split("?")[0] ?? "";
  if (pathPart.includes("..") || pathPart.includes("//")) return false;
  if (/%2f|%2e|%5c|%00/i.test(pathPart)) return false;
  return ALLOWED.some((pattern) => pattern.test(pathPart));
}

function abortError(): DOMException {
  // i18n-exempt: AbortError cancellation signal, never rendered
  return new DOMException("The request was cancelled", "AbortError");
}

interface Batch {
  readonly owner: Disposable;
  /** Entries still waiting for the batch's answer. */
  live: number;
  signedOut: boolean;
}

interface Entry {
  readonly origin: string;
  readonly prefix: string;
  readonly path: string;
  readonly init: RequestInit;
  readonly resolve: (res: Response) => void;
  readonly reject: (err: unknown) => void;
  batch: Batch | null;
  settled: boolean;
  detach: () => void;
}

/** A reply that stands in for an entry's own answer. */
function entryResponse(
  status: number,
  body: unknown,
  contentType: string,
  retryAfter?: string,
): Response {
  const headers = new Headers({ "content-type": contentType });
  if (retryAfter !== undefined) headers.set("retry-after", retryAfter);
  const bodiless = status === 204 || status === 205 || status === 304;
  const empty = bodiless || body === null || body === undefined;
  const res = new Response(empty ? null : JSON.stringify(body), { status, headers });
  // No body to parse: reading it fails the way an empty or non-JSON reply does,
  // whichever realm the runtime's own Response comes from.
  if (empty && !bodiless) {
    // i18n-exempt: parse error text, never rendered
    res.json = () => Promise.reject(new SyntaxError("Unexpected end of JSON input"));
  }
  return res;
}

function fromEntry(entry: BatchReadEntry): Response {
  return entryResponse(
    entry.status,
    entry.body,
    "application/json",
    entry.retry_after === undefined ? undefined : String(entry.retry_after),
  );
}

function usableEntry(entry: BatchReadEntry | undefined): entry is BatchReadEntry {
  return (
    entry !== undefined &&
    Number.isInteger(entry.status) &&
    entry.status >= 200 &&
    entry.status <= 599
  );
}

const TOO_LARGE = 413;

/** Whether the batch endpoint is missing, so reads go direct from now on. */
function endpointMissing(status: number): boolean {
  return status === 404 || status === 405;
}

async function readEntries(batchRes: Response): Promise<readonly BatchReadEntry[] | null> {
  try {
    const data: unknown = await batchRes.json();
    const reply = await readReply("BatchReadsResponse", data, {
      method: "POST",
      path: "/batch",
      status: batchRes.status,
    });
    return reply.responses;
  } catch (err) {
    log.warn("Batch reply unreadable", { error: String(err) });
    return null;
  }
}

export interface RequestBatcher {
  /**
   * The transport for a GET of `path`: batched when the server allows it and the
   * path is on the allow-list, otherwise undefined (send it directly).
   */
  transportFor(path: string): GetTransport | undefined;
  /** The session ended: drop what is queued and allow batching again. */
  clear(): void;
}

export function createRequestBatcher(deps: {
  readonly onUnauthorized?: OnUnauthorized | undefined;
}): RequestBatcher {
  let queue: Entry[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disabled = false;
  /** Bumped by `clear()`: a batch from an earlier session never writes `disabled`. */
  let epoch = 0;

  function finish(entry: Entry, settle: () => void): void {
    if (entry.settled) return;
    entry.settled = true;
    entry.detach();
    settle();
  }

  function direct(entry: Entry): void {
    if (entry.settled) return;
    desktop.http.fetch(`${entry.origin}${entry.prefix}${entry.path}`, entry.init).then(
      (res) => finish(entry, () => entry.resolve(res)),
      (err: unknown) => finish(entry, () => entry.reject(err)),
    );
  }

  function leaveBatch(entry: Entry): void {
    const batch = entry.batch;
    if (batch === null) return;
    entry.batch = null;
    batch.live -= 1;
    if (batch.live <= 0) batch.owner.destroy();
  }

  function onAbort(entry: Entry): void {
    if (entry.settled) return;
    queue = queue.filter((queued) => queued !== entry);
    if (queue.length === 0) cancelTimer();
    finish(entry, () => entry.reject(abortError()));
    leaveBatch(entry);
  }

  function pageLike(batchRes: Response, entries: readonly Entry[]): void {
    const type = batchRes.headers.get("content-type") ?? "application/json";
    const retryAfter = batchRes.headers.get("retry-after") ?? undefined;
    for (const entry of entries) {
      finish(entry, () =>
        entry.resolve(entryResponse(batchRes.status, undefined, type, retryAfter)),
      );
    }
  }

  function answer(entries: readonly Entry[], replies: readonly BatchReadEntry[]): void {
    const byId = new Map<string, BatchReadEntry>();
    for (const reply of replies) byId.set(reply.id, reply);
    entries.forEach((entry, index) => {
      const reply = byId.get(`e${index}`);
      if (!usableEntry(reply) || reply.status === TOO_LARGE) {
        direct(entry);
        return;
      }
      finish(entry, () => entry.resolve(fromEntry(reply)));
    });
  }

  function failAll(entries: readonly Entry[], err: unknown): void {
    for (const entry of entries) finish(entry, () => entry.reject(err));
  }

  function directAll(entries: readonly Entry[]): void {
    for (const entry of entries) direct(entry);
  }

  /** Whether a batch still has a caller in this session waiting on it. */
  function stillWanted(entries: readonly Entry[], sentEpoch: number): boolean {
    return sentEpoch === epoch && entries.some((entry) => !entry.settled);
  }

  async function settleBatch(
    entries: readonly Entry[],
    batchRes: Response,
    sentEpoch: number,
  ): Promise<void> {
    if (!stillWanted(entries, sentEpoch)) return;
    const isPage = isWebPageContentType(batchRes.headers.get("content-type"));
    if (isPage) {
      pageLike(batchRes, entries);
      return;
    }
    if (endpointMissing(batchRes.status)) {
      disabled = true;
      directAll(entries);
      return;
    }
    if (batchRes.status === 429) {
      directAll(entries);
      return;
    }
    if (batchRes.status !== 200) {
      await failedBatch(entries, batchRes);
      return;
    }
    const replies = await readEntries(batchRes);
    // Every caller aborted, or the session ended, while the body was read.
    if (!stillWanted(entries, sentEpoch)) return;
    if (replies === null) {
      disabled = true;
      directAll(entries);
      return;
    }
    answer(entries, replies);
  }

  async function failedBatch(entries: readonly Entry[], batchRes: Response): Promise<void> {
    let text: string;
    try {
      text = await batchRes.text();
    } catch {
      text = "";
    }
    const headers: Record<string, string> = {
      "content-type": batchRes.headers.get("content-type") ?? "application/json",
    };
    const retryAfter = batchRes.headers.get("retry-after");
    if (retryAfter !== null) headers["retry-after"] = retryAfter;
    for (const entry of entries) {
      finish(entry, () =>
        entry.resolve(
          new Response(text === "" ? null : text, { status: batchRes.status, headers }),
        ),
      );
    }
  }

  function sendBatch(entries: readonly Entry[]): void {
    const owner = new Disposable();
    const sentEpoch = epoch;
    const batch: Batch = { owner, live: entries.length, signedOut: false };
    for (const entry of entries) {
      if (entry.settled) batch.live -= 1;
      else entry.batch = batch;
    }
    if (batch.live <= 0) return;
    const first = entries[0]!;
    log.debug("Batch of reads", { size: entries.length });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const authorization = (first.init.headers as Record<string, string> | undefined)?.[
      "Authorization"
    ];
    if (authorization !== undefined) headers["Authorization"] = authorization;
    const body = JSON.stringify({
      requests: entries.map((entry, index) => ({ id: `e${index}`, path: entry.path })),
    });
    const sent = desktop.http.fetch(`${first.origin}${first.prefix}/batch`, {
      method: "POST",
      headers,
      body,
      signal: owner.signal,
    });
    sent
      .then(
        (res) => settleBatch(entries, res, sentEpoch),
        (err: unknown) => failAll(entries, err),
      )
      .catch((err: unknown) => failAll(entries, err))
      .finally(() => owner.destroy());
  }

  function groups(entries: readonly Entry[]): Entry[][] {
    const byKey = new Map<string, Entry[]>();
    for (const entry of entries) {
      const auth = (entry.init.headers as Record<string, string> | undefined)?.["Authorization"];
      const key = `${entry.origin}\n${entry.prefix}\n${auth ?? ""}`;
      const list = byKey.get(key) ?? [];
      list.push(entry);
      byKey.set(key, list);
    }
    return [...byKey.values()];
  }

  function flush(): void {
    timer = undefined;
    const entries = queue.filter((entry) => !entry.settled);
    queue = [];
    if (entries.length === 0) return;
    if (entries.length === 1) {
      direct(entries[0]!);
      return;
    }
    for (const group of groups(entries)) {
      if (group.length === 1) {
        direct(group[0]!);
        continue;
      }
      for (let at = 0; at < group.length; at += BATCH_MAX_ENTRIES) {
        sendBatch(group.slice(at, at + BATCH_MAX_ENTRIES));
      }
    }
  }

  function cancelTimer(): void {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function enqueue(
    origin: string,
    prefix: string,
    path: string,
    init: RequestInit,
    onQueued: (entry: Entry) => void,
  ): Promise<Response> {
    const signal = init.signal ?? undefined;
    if (signal?.aborted === true) return Promise.reject(abortError());
    return new Promise<Response>((resolve, reject) => {
      const entry: Entry = {
        origin,
        prefix,
        path,
        init,
        resolve,
        reject,
        batch: null,
        settled: false,
        detach: () => undefined,
      };
      const listener = (): void => onAbort(entry);
      signal?.addEventListener("abort", listener, { once: true });
      entry.detach = () => signal?.removeEventListener("abort", listener);
      queue.push(entry);
      onQueued(entry);
      timer ??= setTimeout(flush, 0);
    });
  }

  function signOutOnce(entry: Entry | null): void {
    const batch = entry?.batch ?? null;
    if (batch !== null) {
      if (batch.signedOut) return;
      batch.signedOut = true;
    }
    deps.onUnauthorized?.();
  }

  return {
    transportFor(path) {
      if (disabled || !batchReadsEnabled() || !isBatchablePath(path)) return undefined;
      let mine: Entry | null = null;
      return {
        send: (origin, prefix, requestPath, init) =>
          enqueue(origin, prefix, requestPath, init, (entry) => {
            mine = entry;
          }),
        onUnauthorized: () => signOutOnce(mine),
      };
    },
    clear() {
      cancelTimer();
      const dropped = queue;
      queue = [];
      for (const entry of dropped) finish(entry, () => entry.reject(abortError()));
      disabled = false;
      epoch += 1;
    },
  };
}
