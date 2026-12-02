import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetch, mockProxy } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockProxy: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mockFetch }));
vi.mock("../../src/lib/net/httpProxy", () => ({ ensureHttpProxy: mockProxy }));
import { ApiClientError, createApiClient, TransportError } from "../../src/lib/api";
import { isBatchablePath } from "../../src/lib/net/requestBatcher";
import {
  automaticWorkHeldMs,
  configureGatewayProbe,
  isGatewayBlocked,
} from "../../src/lib/net/gatewayBlock";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import {
  applyReadyCapabilities,
  resetServerCapabilities,
} from "../../src/lib/net/serverCapabilities";
import { expectConsole } from "../helpers/console";
import { validReply } from "../helpers/restReplyFixtures";

const BATCH_URL = "https://s.example/api/v1/batch";

interface BatchEntryIn {
  readonly id: string;
  readonly path: string;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly retry_after?: number;
}

function replyWith(status: number, headers: Record<string, string>, json: () => Promise<unknown>) {
  const res = {
    ok: status < 300,
    status,
    statusText: "Status",
    headers: new Headers(headers),
    json,
  };
  return res as Response;
}

function jsonReply(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return replyWith(status, { "content-type": "application/json", ...extra }, () =>
    Promise.resolve(data),
  );
}

function pageReply(status: number): Response {
  return replyWith(status, { "content-type": "text/html" }, () =>
    Promise.reject(new SyntaxError("Unexpected token '<'")),
  );
}

const me = validReply("MemberResponse");
const vapid = validReply("PushVapidResponse");
const dms = validReply("DmChannelsResponse");
const sessions = validReply("SessionsListResponse");

const OK_BY_PATH: Record<string, unknown> = {
  "/auth/me": me,
  "/push/vapid": vapid,
  "/dms": dms,
  "/users/me/sessions": sessions,
};

function requestsOf(init: RequestInit | undefined): BatchEntryIn[] {
  return (JSON.parse(init?.body as string) as { requests: BatchEntryIn[] }).requests;
}

function batchCalls(): [string, RequestInit][] {
  return mockFetch.mock.calls.filter((c) => c[0] === BATCH_URL) as [string, RequestInit][];
}

function directPaths(): string[] {
  return mockFetch.mock.calls
    .filter((c) => c[0] !== BATCH_URL)
    .map((c) => (c[0] as string).replace("https://s.example/api/v1", ""));
}

/** Answer a batch with `answer(path)` per entry, and a direct GET with the plain body. */
function serve(
  answer: (path: string) => Answer = (path) => ({ status: 200, body: OK_BY_PATH[path] }),
) {
  mockFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url === BATCH_URL) {
      const responses = requestsOf(init).map((entry) => ({ id: entry.id, ...answer(entry.path) }));
      return Promise.resolve(jsonReply({ responses }));
    }
    const path = url.replace("https://s.example/api/v1", "");
    const a = answer(path);
    return Promise.resolve(jsonReply(a.body, a.status));
  });
}

/** Direct GETs answer with the plain body; the batch endpoint answers with `batchReply`. */
function serveBatchReply(batchReply: Response): void {
  mockFetch.mockImplementation((url: string) =>
    Promise.resolve(
      url === BATCH_URL
        ? batchReply
        : jsonReply(OK_BY_PATH[url.replace("https://s.example/api/v1", "")]),
    ),
  );
}

/** `getMe` and `getPushVapid` in one tick, each settling to its value or error. */
async function fireTwo(api: ReturnType<typeof client>): Promise<unknown[]> {
  const both = Promise.all([
    api.getMe().catch((e: unknown) => e),
    api.getPushVapid().catch((e: unknown) => e),
  ]);
  await tick();
  return both;
}

/** Every fetch stays pending until `release` answers the latest one. */
function holdFetch(): { release: (res: Response) => void } {
  const held = { release: (_res: Response): void => undefined };
  mockFetch.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        held.release = resolve;
      }),
  );
  return held;
}

async function readTwo(api: ReturnType<typeof client>): Promise<unknown[]> {
  const both = Promise.all([api.getMe(), api.getPushVapid()]);
  await tick();
  return both;
}

/** `getMe` with its own signal, and a plain `getPushVapid` beside it. */
function startAbortable(api: ReturnType<typeof client>) {
  const ac = new AbortController();
  const gone = api.getMe(ac.signal).catch((e: unknown) => e);
  return { ac, gone, stay: api.getPushVapid() };
}

async function tick(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Let queued reads reach the batcher without firing its timer. */
async function enqueued(): Promise<void> {
  await Promise.all(Array.from({ length: 20 }, () => Promise.resolve()));
}

function client(onUnauthorized?: () => void) {
  return createApiClient({ host: "s.example", token: "t" }, onUnauthorized);
}

beforeEach(() => {
  vi.useFakeTimers();
  configureGatewayProbe(() => Promise.resolve(false));
  applyReadyCapabilities({ batch_reads: true });
  mockFetch.mockReset();
  mockProxy.mockReset().mockImplementation((host: string) => Promise.resolve(`https://${host}`));
});

afterEach(() => {
  runSessionResets("user");
  resetServerCapabilities();
  configureGatewayProbe(null);
  vi.useRealTimers();
});

describe("which reads are batchable", () => {
  it.each([
    "/auth/me",
    "/dms",
    "/dms/",
    "/channels/3/messages?limit=50&before=9",
    "/channels/3/messages/around/9",
    "/users/me/notes/7",
  ])("%s is", (path) => {
    expect(isBatchablePath(path)).toBe(true);
  });

  it.each([
    "/invites",
    "/files/3",
    "/admin/users",
    "/batch",
    "/channels/x/messages",
    "/auth/me/../x",
    "//auth/me",
    "/auth/me#frag",
    "/auth/me\\x",
    "/auth/me ",
    "/channels/3/messages%2f",
    `/dms?q=${"a".repeat(2100)}`,
    "auth/me",
  ])("%s is not", (path) => {
    expect(isBatchablePath(path)).toBe(false);
  });
});

describe("reads fired together", () => {
  it("two same-tick GETs make one POST and each caller gets its own body", async () => {
    serve();
    const api = client();
    const a = api.getMe();
    const b = api.getPushVapid();
    await tick();
    expect(batchCalls()).toHaveLength(1);
    expect(directPaths()).toEqual([]);
    expect(requestsOf(batchCalls()[0]![1]).map((r) => r.path)).toEqual(["/auth/me", "/push/vapid"]);
    const init = batchCalls()[0]![1];
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer t");
    await expect(a).resolves.toEqual(me);
    await expect(b).resolves.toEqual(vapid);
  });

  it("identical GETs still share one entry", async () => {
    serve();
    const api = client();
    const a = api.getMe();
    const b = api.getMe();
    const c = api.getPushVapid();
    await tick();
    expect(requestsOf(batchCalls()[0]![1])).toHaveLength(2);
    await expect(Promise.all([a, b, c])).resolves.toHaveLength(3);
  });

  it("a single GET goes direct", async () => {
    serve();
    const read = client().getMe();
    await tick();
    await read;
    expect(batchCalls()).toHaveLength(0);
    expect(directPaths()).toEqual(["/auth/me"]);
  });

  it("a path off the allow-list goes direct, the others still batch", async () => {
    mockFetch.mockImplementation((url: string, init?: RequestInit) =>
      Promise.resolve(
        url === BATCH_URL
          ? jsonReply({
              responses: requestsOf(init).map((r) => ({
                id: r.id,
                status: 200,
                body: OK_BY_PATH[r.path],
              })),
            })
          : jsonReply([]),
      ),
    );
    const api = client();
    const all = Promise.all([api.getInvites(), api.getMe(), api.getPushVapid()]);
    await tick();
    await all;
    expect(directPaths()).toEqual(["/invites"]);
    expect(requestsOf(batchCalls()[0]![1])).toHaveLength(2);
  });

  it("a write in the same tick is not queued", async () => {
    serve();
    const api = client();
    const write = api.deleteAccount("pw").catch(() => undefined);
    const read = api.getMe();
    await tick();
    await Promise.all([write, read]);
    expect(batchCalls()).toHaveLength(0);
    expect(mockFetch.mock.calls.map((c) => (c[1] as RequestInit).method).toSorted()).toEqual([
      "DELETE",
      "GET",
    ]);
  });

  it("without batch_reads nothing is batched", async () => {
    resetServerCapabilities();
    serve();
    const api = client();
    const both = readTwo(api);
    await both;
    expect(batchCalls()).toHaveLength(0);
    expect(directPaths().toSorted()).toEqual(["/auth/me", "/push/vapid"]);
  });

  it("21 GETs make two batches of 20 and 1", async () => {
    serve(() => ({ status: 200, body: validReply("MessagesResponse") }));
    const api = client();
    const calls = Array.from({ length: 21 }, (_, i) =>
      api.getMessages(i + 1).catch((e: unknown) => e),
    );
    await tick();
    await Promise.all(calls);
    const sizes = batchCalls().map((c) => requestsOf(c[1]).length);
    expect(sizes).toEqual([20, 1]);
    expect(directPaths()).toEqual([]);
  });
});

describe("fallbacks", () => {
  it.each([404, 405])("a %i batch endpoint falls back and stops batching", async (status) => {
    serveBatchReply(jsonReply({ error: "NOT_FOUND", message: "no" }, status));
    const api = client();
    const first = readTwo(api);
    await expect(first).resolves.toEqual([me, vapid]);
    expect(batchCalls()).toHaveLength(1);
    const second = readTwo(api);
    await second;
    expect(batchCalls()).toHaveLength(1);
  });

  it("a session reset allows batching again", async () => {
    serveBatchReply(jsonReply({}, 404));
    const api = client();
    const first = readTwo(api);
    await first;
    api.endSession();
    api.setConfig({ token: "t2" });
    serve();
    const again = readTwo(api);
    await again;
    expect(batchCalls().length).toBeGreaterThanOrEqual(1);
  });

  it("a late 404 from an ended session does not stop batching in the next one", async () => {
    const held = holdFetch();
    const api = client();
    const old = fireTwo(api);
    await tick();
    api.endSession();
    api.setConfig({ token: "t2" });
    held.release(jsonReply({ error: "NOT_FOUND", message: "no" }, 404));
    await old;
    serve();
    await readTwo(api);
    expect(batchCalls()).toHaveLength(2);
  });

  it("a 413 entry is fetched directly for its own caller", async () => {
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === BATCH_URL) {
        return Promise.resolve(
          jsonReply({
            responses: requestsOf(init).map((r) =>
              r.path === "/dms"
                ? { id: r.id, status: 413, body: { error: "PAYLOAD_TOO_LARGE", message: "x" } }
                : { id: r.id, status: 200, body: OK_BY_PATH[r.path] },
            ),
          }),
        );
      }
      return Promise.resolve(jsonReply(dms));
    });
    const api = client();
    const both = Promise.all([api.getMe(), api.getDmChannels()]);
    await tick();
    await expect(both).resolves.toEqual([me, dms]);
    expect(directPaths()).toEqual(["/dms"]);
  });

  it("a 429 batch falls back to direct requests", async () => {
    serveBatchReply(
      jsonReply({ error: "RATE_LIMITED", message: "slow" }, 429, { "retry-after": "1" }),
    );
    const api = client();
    const both = readTwo(api);
    await expect(both).resolves.toEqual([me, vapid]);
    expect(directPaths().toSorted()).toEqual(["/auth/me", "/push/vapid"]);
    expect(automaticWorkHeldMs()).toBe(0);
  });

  it.each([200, 403, 429])(
    "a %i web page batch reply reports the block, NOT_JSON for all",
    async (status) => {
      mockFetch.mockImplementation(() => Promise.resolve(pageReply(status)));
      const api = client();
      const errs = (await fireTwo(api)) as ApiClientError[];
      for (const err of errs) {
        expect(err).toBeInstanceOf(ApiClientError);
        expect(err.code).toBe("NOT_JSON");
        expect(err.status).toBe(status);
      }
      expect(isGatewayBlocked()).toBe(true);
      expect(directPaths()).toEqual([]);
      expectConsole("warn", /response is not JSON/);
      expectConsole("warn", /response is not JSON/);
    },
  );

  it("a batch the server refuses gives every member that refusal, and a 401 signs out once", async () => {
    const onUnauthorized = vi.fn();
    mockFetch.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "UNAUTHORIZED", message: "revoked" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const api = client(onUnauthorized);
    const both = fireTwo(api);
    for (const err of (await both) as ApiClientError[]) {
      expect(err.status).toBe(401);
      expect(err.code).toBe("UNAUTHORIZED");
    }
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expectConsole("warn", /API error/);
    expectConsole("warn", /API error/);
  });

  it("an unreadable batch reply falls back and stops batching", async () => {
    serveBatchReply(jsonReply({ nope: true }));
    const api = client();
    const both = readTwo(api);
    await expect(both).resolves.toEqual([me, vapid]);
    expectConsole("warn", /not the expected shape/);
    expectConsole("warn", /Batch reply unreadable/);
  });
});

describe("answers per entry", () => {
  it("an entry's retry_after reaches the 429 hold and the error", async () => {
    serve((path) =>
      path === "/auth/me"
        ? { status: 429, retry_after: 30, body: { error: "RATE_LIMITED", message: "slow" } }
        : { status: 200, body: vapid },
    );
    const api = client();
    const a = api.getMe().catch((e: unknown) => e);
    const b = api.getPushVapid();
    await tick();
    const err = (await a) as ApiClientError;
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(30_000);
    expect(automaticWorkHeldMs()).toBeGreaterThan(0);
    await expect(b).resolves.toEqual(vapid);
    expectConsole("warn", /API error/);
  });

  it("a session revoked mid-batch signs out once", async () => {
    const onUnauthorized = vi.fn();
    serve((path) =>
      path === "/auth/me"
        ? { status: 200, body: me }
        : { status: 401, body: { error: "UNAUTHORIZED", message: "revoked" } },
    );
    const api = client(onUnauthorized);
    const all = Promise.all(
      [api.getMe(), api.getPushVapid(), api.getDmChannels(), api.getSessions()].map((p) =>
        p.catch((e: unknown) => e),
      ),
    );
    await tick();
    const results = await all;
    expect(results[0]).toEqual(me);
    for (const err of results.slice(1)) expect((err as ApiClientError).status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i++) expectConsole("warn", /API error/);
  });

  it("a dropped connection fails every member with the transport error, and nothing retries", async () => {
    mockFetch.mockImplementation(() => Promise.reject(new TypeError("connection reset")));
    const api = client();
    const both = fireTwo(api);
    const errs = await both;
    for (const err of errs) {
      expect(err).toBeInstanceOf(TransportError);
      expect((err as TransportError).message).toBe("connection reset");
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expectConsole("error", /fetch failed/);
    expectConsole("error", /fetch failed/);
  });
});

describe("aborts", () => {
  it("a caller aborting before the flush leaves the queue", async () => {
    serve();
    const api = client();
    const { ac, gone, stay } = startAbortable(api);
    const stay2 = api.getDmChannels();
    await enqueued();
    ac.abort();
    await tick();
    expect(((await gone) as DOMException).name).toBe("AbortError");
    await Promise.all([stay, stay2]);
    const sent = requestsOf(batchCalls()[0]![1]).map((r) => r.path);
    expect(sent).not.toContain("/auth/me");
  });

  it("a caller aborting before the flush leaves the others to go direct when alone", async () => {
    serve();
    const api = client();
    const { ac, gone, stay } = startAbortable(api);
    await enqueued();
    ac.abort();
    await tick();
    await expect(stay).resolves.toEqual(vapid);
    expect(((await gone) as DOMException).name).toBe("AbortError");
    expect(batchCalls()).toHaveLength(0);
    expect(directPaths()).toEqual(["/push/vapid"]);
  });

  it("a caller aborting after the flush rejects and the batch goes on", async () => {
    const held = holdFetch();
    const api = client();
    const { ac, gone, stay } = startAbortable(api);
    await tick();
    expect(batchCalls()).toHaveLength(1);
    ac.abort();
    expect(((await gone) as DOMException).name).toBe("AbortError");
    const signal = batchCalls()[0]![1].signal!;
    expect(signal.aborted).toBe(false);
    held.release(
      jsonReply({
        responses: [
          { id: "e0", status: 200, body: me },
          { id: "e1", status: 200, body: vapid },
        ],
      }),
    );
    await expect(stay).resolves.toEqual(vapid);
  });

  it("every member aborting aborts the batch fetch", async () => {
    mockFetch.mockImplementation(() => new Promise<Response>(() => undefined));
    const api = client();
    const a = new AbortController();
    const b = new AbortController();
    const pa = api.getMe(a.signal).catch((e: unknown) => e);
    const pb = api.getPushVapid(b.signal).catch((e: unknown) => e);
    await tick();
    const signal = batchCalls()[0]![1].signal!;
    a.abort();
    expect(signal.aborted).toBe(false);
    b.abort();
    expect(signal.aborted).toBe(true);
    expect(((await pa) as DOMException).name).toBe("AbortError");
    expect(((await pb) as DOMException).name).toBe("AbortError");
  });

  it("ending the session drops what is queued", async () => {
    serve();
    const api = client();
    const a = api.getMe().catch((e: unknown) => e);
    const b = api.getPushVapid().catch((e: unknown) => e);
    await enqueued();
    api.endSession();
    await tick();
    await Promise.all([a, b]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("a reply that arrives after the session ended is dropped for every member", async () => {
    const held = holdFetch();
    const onUnauthorized = vi.fn();
    const api = client(onUnauthorized);
    const a = api.getMe().catch((e: unknown) => e);
    const b = api.getPushVapid().catch((e: unknown) => e);
    await tick();
    api.endSession();
    held.release(jsonReply({ error: "UNAUTHORIZED", message: "revoked" }, 401));
    const results = await Promise.all([a, b]);
    for (const result of results) expect(result).not.toBeInstanceOf(ApiClientError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
