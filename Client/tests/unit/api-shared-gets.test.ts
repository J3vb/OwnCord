import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetch, mockProxy } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockProxy: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mockFetch }));
vi.mock("../../src/lib/net/httpProxy", () => ({ ensureHttpProxy: mockProxy }));
import { createApiClient } from "../../src/lib/api";
import { expectConsole } from "../helpers/console";
import { validReply } from "../helpers/restReplyFixtures";

interface Pending {
  readonly url: string;
  readonly signal: AbortSignal | undefined;
  readonly settle: (res: Response) => void;
  readonly fail: (err: unknown) => void;
}

const pending: Pending[] = [];

function json(data: unknown, status = 200): Response {
  return {
    ok: status < 300,
    status,
    statusText: "Status",
    headers: new Headers({ "content-type": "application/json" }),
    json: () => Promise.resolve(data),
  } as Response;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  pending.length = 0;
  mockProxy.mockReset().mockImplementation((host: string) => Promise.resolve(`https://${host}`));
  mockFetch.mockReset().mockImplementation(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((settle, fail) => {
        pending.push({ url, signal: init?.signal ?? undefined, settle, fail });
      }),
  );
});

describe("identical GETs in flight", () => {
  it("two callers share one request", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe();
    const b = api.getMe();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    pending[0]!.settle(json(validReply("MemberResponse")));
    const [ra, rb] = await Promise.all([a, b]);
    expect(rb).toEqual(ra);
  });

  it("each caller gets its own copy", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe();
    const b = api.getMe();
    await flush();
    pending[0]!.settle(json(validReply("MemberResponse")));
    const [ra, rb] = await Promise.all([a, b]);
    expect(rb).not.toBe(ra);
    (ra as { username: string }).username = "changed";
    expect((rb as { username: string }).username).not.toBe("changed");
  });

  it("one caller aborting rejects it at once and the other still resolves", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const ctl = new AbortController();
    const a = api.getMe(ctl.signal);
    const b = api.getMe();
    await flush();
    ctl.abort();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    expect(pending[0]!.signal?.aborted).toBe(false);
    pending[0]!.settle(json(validReply("MemberResponse")));
    await expect(b).resolves.toBeTruthy();
  });

  it("the shared request is cancelled only when every caller has aborted", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const one = new AbortController();
    const two = new AbortController();
    const a = api.getMe(one.signal);
    const b = api.getMe(two.signal);
    await flush();
    one.abort();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    expect(pending[0]!.signal?.aborted).toBe(false);
    two.abort();
    await expect(b).rejects.toMatchObject({ name: "AbortError" });
    expect(pending[0]!.signal?.aborted).toBe(true);
  });

  it("a new caller after every caller aborted starts its own request", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const ctl = new AbortController();
    const a = api.getMe(ctl.signal);
    await flush();
    ctl.abort();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    const b = api.getMe();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    pending[1]!.settle(json(validReply("MemberResponse")));
    await expect(b).resolves.toBeTruthy();
  });

  it("different paths are not shared", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe();
    const b = api.getSessions();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    pending[0]!.settle(json(validReply("MemberResponse")));
    pending[1]!.settle(json(validReply("SessionsListResponse")));
    await Promise.all([a, b]);
  });

  it("a failure rejects every waiting caller with the same error", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe().catch((e: unknown) => e);
    const b = api.getMe().catch((e: unknown) => e);
    await flush();
    pending[0]!.fail(new Error("offline"));
    const [ea, eb] = await Promise.all([a, b]);
    expect(ea).toBe(eb);
    expect(ea).toBeInstanceOf(Error);
    expectConsole("error", /API fetch failed/);
  });

  it("a call made after the first settled goes out again", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe();
    await flush();
    pending[0]!.settle(json(validReply("MemberResponse")));
    await a;
    const b = api.getMe();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    pending[1]!.settle(json(validReply("MemberResponse")));
    await b;
  });

  it("does not share across a session switch", async () => {
    const api = createApiClient({ host: "s.example", token: "alice" });
    const a = api.getMe().catch((e: unknown) => e);
    await flush();
    api.setConfig({ token: "bob" });
    const b = api.getMe();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    pending[1]!.settle(json(validReply("MemberResponse")));
    await expect(b).resolves.toBeTruthy();
    expect(await a).toMatchObject({ name: "AbortError" });
  });

  it("leaves a different call, such as an explicit-host health check, on its own request", async () => {
    const api = createApiClient({ host: "s.example", token: "t" });
    const a = api.getMe();
    const b = api.getMe();
    const c = api.getHealth("other.example", 3000);
    void c.catch(() => undefined);
    await flush();
    // getMe twice shares; the explicit-host health check is its own call.
    expect(mockFetch).toHaveBeenCalledTimes(2);
    pending[0]!.settle(json(validReply("MemberResponse")));
    await Promise.all([a, b]);
  });
});
