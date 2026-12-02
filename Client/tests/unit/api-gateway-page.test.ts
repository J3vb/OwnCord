import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetch, mockProxy } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockProxy: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mockFetch }));
vi.mock("../../src/lib/net/httpProxy", () => ({ ensureHttpProxy: mockProxy }));
import { ApiClientError, createApiClient } from "../../src/lib/api";
import { expectConsole } from "../helpers/console";
import {
  automaticWorkHeldMs,
  configureGatewayProbe,
  isGatewayBlocked,
} from "../../src/lib/net/gatewayBlock";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import { validReply } from "../helpers/restReplyFixtures";

function reply(opts: {
  status: number;
  contentType: string;
  json?: () => Promise<unknown>;
  retryAfter?: string;
}): Response {
  const headers = new Headers({ "content-type": opts.contentType });
  if (opts.retryAfter !== undefined) headers.set("retry-after", opts.retryAfter);
  return {
    ok: opts.status >= 200 && opts.status < 300,
    status: opts.status,
    statusText: "Status",
    headers,
    json:
      opts.json ??
      (() => Promise.reject(new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"))),
  } as Response;
}

beforeEach(() => {
  configureGatewayProbe(() => Promise.resolve(false));
  mockFetch.mockReset();
  mockProxy.mockReset().mockImplementation((host: string) => Promise.resolve(`https://${host}`));
});

afterEach(() => {
  runSessionResets("user");
  configureGatewayProbe(null);
});

describe("REST replies from a proxy or filter", () => {
  it("a 2xx web page is NOT_JSON and starts the block", async () => {
    mockFetch.mockResolvedValue(reply({ status: 200, contentType: "text/html" }));
    const api = createApiClient({ host: "s.example", token: "t" });
    const err = await api.getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).code).toBe("NOT_JSON");
    expect(isGatewayBlocked()).toBe(true);
    expectConsole("warn", /response is not JSON/);
  });

  it("a 403 web page is the same NOT_JSON error, not UNKNOWN, and does not sign out", async () => {
    const onUnauthorized = vi.fn();
    mockFetch.mockResolvedValue(reply({ status: 403, contentType: "text/html; charset=utf-8" }));
    const api = createApiClient({ host: "s.example", token: "t" }, onUnauthorized);
    const err = (await api.getMe().catch((e: unknown) => e)) as ApiClientError;
    expect(err.code).toBe("NOT_JSON");
    expect(err.status).toBe(403);
    expect(isGatewayBlocked()).toBe(true);
    expect(onUnauthorized).not.toHaveBeenCalled();
    expectConsole("warn", /response is not JSON/);
  });

  it("a 401 web page is not the server's refusal of the session", async () => {
    const onUnauthorized = vi.fn();
    mockFetch.mockResolvedValue(reply({ status: 401, contentType: "text/html" }));
    const api = createApiClient({ host: "s.example", token: "t" }, onUnauthorized);
    await expect(api.getMe()).rejects.toMatchObject({ code: "NOT_JSON" });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expectConsole("warn", /response is not JSON/);
  });

  it("the server's own JSON error does not start the block", async () => {
    mockFetch.mockResolvedValue(
      reply({
        status: 404,
        contentType: "application/json",
        json: () => Promise.resolve({ error: "NOT_FOUND", message: "no" }),
      }),
    );
    const api = createApiClient({ host: "s.example", token: "t" });
    await expect(api.getMe()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(isGatewayBlocked()).toBe(false);
    expectConsole("warn", /error/);
  });

  it("a 429 with Retry-After holds automatic work for that long", async () => {
    mockFetch.mockResolvedValue(
      reply({
        status: 429,
        contentType: "application/json",
        retryAfter: "12",
        json: () => Promise.resolve({ error: "RATE_LIMITED", message: "slow down" }),
      }),
    );
    const api = createApiClient({ host: "s.example", token: "t" });
    await expect(api.getMe()).rejects.toMatchObject({ retryAfterMs: 12000 });
    expect(automaticWorkHeldMs()).toBeGreaterThan(11000);
    expect(isGatewayBlocked()).toBe(false);
    expectConsole("warn", /error/);
  });

  it("a JSON reply leaves the state alone", async () => {
    mockFetch.mockResolvedValue(
      reply({
        status: 200,
        contentType: "application/json",
        json: () => Promise.resolve(validReply("MemberResponse")),
      }),
    );
    const api = createApiClient({ host: "s.example", token: "t" });
    await api.getMe();
    expect(isGatewayBlocked()).toBe(false);
  });
});
