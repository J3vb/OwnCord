import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetch, mockProxy } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockProxy: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mockFetch }));
vi.mock("../../src/lib/net/httpProxy", () => ({ ensureHttpProxy: mockProxy }));
import { createApiClient, type ApiClient } from "../../src/lib/api";
import { expectConsole } from "../helpers/console";
import type { RestReplyShapes } from "../../src/lib/net/restReplies";
import { validReply } from "../helpers/restReplyFixtures";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function response(data: unknown = {}, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "Error",
    headers: new Headers(),
    json: () => Promise.resolve(data),
  } as Response;
}

const requests: Array<
  [string, (api: ApiClient, signal?: AbortSignal) => Promise<unknown>, keyof RestReplyShapes]
> = [
  ["JSON", (api, signal) => api.getMe(signal), "MemberResponse"],
  [
    "admin",
    (api, signal) => api.adminUpdateChannel(1, { name: "renamed" }, signal),
    "ChannelResponse",
  ],
  [
    "avatar",
    (api, signal) => api.uploadAvatar(new File(["x"], "avatar.png"), signal),
    "UploadResponse",
  ],
  [
    "attachment",
    (api, signal) => api.uploadFile(new File(["x"], "file.txt"), signal),
    "UploadResponse",
  ],
  [
    "emoji",
    (api, signal) => api.uploadEmoji("wave", new File(["x"], "wave.png"), signal),
    "EmojiResponse",
  ],
  ["TOTP", (api, signal) => api.verifyTotp("123456", "partial-token", signal), "AuthResponse"],
];

beforeEach(() => {
  mockFetch.mockReset().mockResolvedValue(response(validReply("MemberResponse")));
  mockProxy.mockReset().mockImplementation((host: string) => Promise.resolve(`https://${host}`));
});

describe("API session ownership", () => {
  it.each([
    ...requests,
    ["health", (api: ApiClient) => api.getHealth(), "HealthResponse"] as const,
  ])(
    "%s releases completed transport before disposing its logical request scope",
    async (_label, send, reply) => {
      mockFetch.mockResolvedValue(response(validReply(reply)));
      const api = createApiClient({ host: "same.example", token: "alice" });
      await send(api);
      const transport = (mockFetch.mock.calls[0]![1] as RequestInit).signal!;
      // A real plugin abort listener tries to close the already-removed native
      // response resource here. It must not run after completion or on logout.
      expect(transport.aborted).toBe(false);
      api.endSession();
      expect(transport.aborted).toBe(false);
    },
  );

  it("sends the logout revocation outside the ending session's scope", async () => {
    // features/connection/logout.ts calls clearAuth() synchronously after api.logout(), and
    // clearAuth ends the API session. The revocation must still go out, with
    // the credential it was called with.
    const api = createApiClient({ host: "same.example", token: "alice" });
    const revoked = api.logout();
    api.endSession();
    await revoked;
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://same.example/api/v1/auth/logout");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer alice");
  });

  it("a detached logout that never answers is aborted after the logout timeout", async () => {
    vi.useFakeTimers();
    try {
      mockFetch.mockImplementation(() => new Promise(() => {}));
      const api = createApiClient({ host: "same.example", token: "alice" });
      const revoked = api.logout();
      const settled = revoked.then(
        () => "resolved",
        () => "rejected",
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await settled).toBe("rejected");
      expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a consumed 401 body before onUnauthorized synchronously ends the session", async () => {
    let api: ApiClient;
    const unauthorized = vi.fn(() => api.endSession());
    api = createApiClient({ host: "same.example", token: "alice" }, unauthorized);
    mockFetch.mockResolvedValue(response({ error: "UNAUTHORIZED", message: "Expired" }, 401));
    await expect(api.getMe()).rejects.toMatchObject({ status: 401 });
    expectConsole("warn", /\[api\] API error/);
    expect(unauthorized).toHaveBeenCalledOnce();
    expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(false);
  });

  it.each(["request", "health"])(
    "%s does not abort a body consumed before a JSON parse error",
    async (kind) => {
      const api = createApiClient({ host: "same.example" });
      mockFetch.mockResolvedValue({
        ...response(),
        json: () => Promise.reject(new SyntaxError("Invalid JSON")),
      });
      await expect(kind === "health" ? api.getHealth() : api.getMe()).rejects.toThrow(
        kind === "health" ? "Invalid JSON" : "The server answered with a web page",
      );
      if (kind !== "health") expectConsole("warn", /response is not JSON/);
      expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(false);
    },
  );

  it("releases a completed response without a body", async () => {
    const api = createApiClient({ host: "same.example" });
    mockFetch.mockResolvedValue(response(undefined, 204));
    await api.logout();
    expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(false);
  });

  it("cancels an unread unsuccessful health response body", async () => {
    const api = createApiClient({ host: "same.example" });
    const json = vi.fn();
    mockFetch.mockResolvedValue({ ...response(undefined, 503), json });
    await expect(api.getHealth()).rejects.toMatchObject({ status: 503 });
    expect(json).not.toHaveBeenCalled();
    expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
  });

  it.each(["request", "health"])(
    "%s still aborts a body being read when its session ends",
    async (kind) => {
      const body = deferred<unknown>();
      const started = deferred<void>();
      mockFetch.mockResolvedValue({
        ...response(),
        json: () => {
          started.resolve();
          return body.promise;
        },
      });
      const api = createApiClient({ host: "same.example" });
      const result = kind === "health" ? api.getHealth() : api.getMe();
      const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
      await started.promise;
      api.endSession();
      expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
      await rejected;
      body.resolve({ old: true });
    },
  );

  it.each(requests)(
    "%s cancels deferred proxy setup without sending another account's credentials",
    async (_label, send) => {
      const proxy = deferred<string>();
      mockProxy.mockReturnValueOnce(proxy.promise);
      const api = createApiClient({ host: "old.example", token: "old-token" });
      const result = send(api);
      const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
      // An upload reads its file first.
      await vi.waitFor(() => expect(mockProxy).toHaveBeenCalledTimes(1));
      api.setConfig({ host: "new.example", token: "new-token" });
      await rejected;
      proxy.resolve("https://old.example");
      await Promise.resolve();
      await Promise.resolve();
      expect(mockFetch).not.toHaveBeenCalled();
      await api.getMe();
      expect(mockFetch).toHaveBeenCalledWith(
        "https://new.example/api/v1/auth/me",
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer new-token" }),
        }),
      );
    },
  );

  it.each(requests)(
    "%s rejects late success and aborts transport on same-host token replacement",
    async (_label, send) => {
      const fetch = deferred<Response>();
      mockFetch.mockReturnValueOnce(fetch.promise);
      const api = createApiClient({ host: "same.example", token: "alice" });
      const result = send(api);
      const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());
      const signal = (mockFetch.mock.calls[0]![1] as RequestInit).signal!;
      api.setConfig({ token: "bob" });
      expect(signal.aborted).toBe(true);
      await rejected;
      fetch.resolve(response({ user: "alice" }));
    },
  );

  it.each(requests)("%s guards deferred unauthorized response bodies", async (_label, send) => {
    const body = deferred<unknown>();
    const started = deferred<void>();
    const unauthorized = vi.fn();
    mockFetch.mockResolvedValue({
      ...response(undefined, 401),
      json: () => {
        started.resolve();
        return body.promise;
      },
    });
    const api = createApiClient({ host: "same.example", token: "alice" }, unauthorized);
    const result = send(api);
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    api.setConfig({ token: "bob" });
    body.resolve({ error: "UNAUTHORIZED", message: "Alice expired" });
    await rejected;
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("rejects old JSON success after fetch already completed", async () => {
    const body = deferred<unknown>();
    const started = deferred<void>();
    mockFetch.mockResolvedValue({
      ...response(),
      json: () => {
        started.resolve();
        return body.promise;
      },
    });
    const api = createApiClient({ host: "same.example", token: "alice" });
    const result = api.getMe();
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    api.endSession();
    body.resolve({ id: 1 });
    await rejected;
  });

  it("does not log out the new session when the old fetch returns a 401", async () => {
    const fetch = deferred<Response>();
    mockFetch.mockReturnValueOnce(fetch.promise);
    const unauthorized = vi.fn();
    const api = createApiClient({ host: "first.example", token: "alice" }, unauthorized);
    const result = api.getMe();
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());
    api.setConfig({ host: "second.example", token: "bob" });
    fetch.resolve(response({ error: "UNAUTHORIZED" }, 401));
    await rejected;
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it.each(requests)("%s preserves caller cancellation", async (_label, send) => {
    const api = createApiClient({ host: "same.example", token: "alice" });
    mockFetch.mockReturnValue(new Promise(() => {}));
    const caller = new AbortController();
    const result = send(api, caller.signal);
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());
    caller.abort();
    await rejected;
    expect((mockFetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
    expect(api.getSession().isCurrent()).toBe(true);
  });

  it("preserves identical config ownership but ends anonymous same-host attempts explicitly", () => {
    const api = createApiClient({ host: "same.example" });
    const original = api.getSession();
    const cleanup = vi.fn();
    original.addCleanup(cleanup);
    api.setConfig({ host: "same.example" });
    expect(api.getSession()).toBe(original);
    api.endSession();
    api.endSession();
    expect(original.isCurrent()).toBe(false);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(api.getSession().identity.generation).toBeGreaterThan(original.identity.generation);
    expect(api.getConfig().token).toBeUndefined();
  });

  it("health timeout covers proxy setup and never fetches after timing out", async () => {
    vi.useFakeTimers();
    try {
      const proxy = deferred<string>();
      mockProxy.mockReturnValue(proxy.promise);
      const api = createApiClient({ host: "same.example" });
      const result = api.getHealth(undefined, 50);
      const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(50);
      await rejected;
      proxy.resolve("https://same.example");
      await Promise.resolve();
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
