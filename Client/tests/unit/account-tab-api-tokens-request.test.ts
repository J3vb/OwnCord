/**
 * The password form and the API-token list both read the account's tokens when
 * the Account tab mounts. Through the REST client that is one request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetch, mockProxy } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockProxy: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mockFetch }));
vi.mock("../../src/lib/net/httpProxy", () => ({ ensureHttpProxy: mockProxy }));
vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));

import { createApiClient } from "@lib/api";
import { buildAccountTab } from "../../src/features/settings/AccountTab";
import { signInAs } from "../helpers/storeSeeds";
import { makeOverlayOptions } from "../helpers/settingsOverlayOptions";
import { validReply } from "../helpers/restReplyFixtures";

function json(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: new Headers({ "content-type": "application/json" }),
    json: () => Promise.resolve(data),
  } as Response;
}

const requested = (): string[] => mockFetch.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  mockProxy.mockReset().mockImplementation((host: string) => Promise.resolve(`https://${host}`));
  mockFetch.mockReset().mockImplementation((url: string) => {
    if (url.endsWith("/users/me/api-tokens")) return Promise.resolve(json({ tokens: [] }));
    if (url.endsWith("/users/me/sessions"))
      return Promise.resolve(json(validReply("SessionsListResponse")));
    return Promise.resolve(json({}));
  });
  signInAs(
    { role_ids: [], id: 1, username: "alice", avatar: null, role: "member" },
    { serverName: "s" },
  );
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("Account tab mount", () => {
  it("asks the server for the API tokens once", async () => {
    const api = createApiClient({ host: "s.example", token: "tok" });
    const ac = new AbortController();
    const options = makeOverlayOptions({
      onListApiTokens: () => api.getApiTokens(),
      onRevokeApiToken: vi.fn().mockResolvedValue(undefined),
    });
    document.body.appendChild(buildAccountTab(options, ac.signal));
    await vi.waitFor(() =>
      expect(requested().filter((u) => u.endsWith("/users/me/api-tokens"))).toHaveLength(1),
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(requested().filter((u) => u.endsWith("/users/me/api-tokens"))).toHaveLength(1);
    ac.abort();
  });
});
