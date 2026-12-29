import { describe, it, expect, vi, type Mock } from "vitest";
import * as mocks from "../../helpers/apiRequestsMocks";
import { ApiClientError, TransportError, type OnUnauthorized } from "../../../src/lib/api";
import { expectConsole } from "../../helpers/console";
import { validReply } from "../../helpers/restReplyFixtures";
import {
  Api,
  okResponse,
  failResponse,
  BASE,
  useRequestsClient,
  requestReaders,
} from "../../helpers/apiRequestsHarness";

vi.mock("@tauri-apps/plugin-http", () => mocks.pluginHttpMock());
vi.mock("@tauri-apps/api/event", () => mocks.apiEventMock());
vi.mock("../../../src/lib/net/httpProxy", () => mocks.netHttpProxyMock());

const { mockFetch, proxy, progressHandlers } = mocks;

describe("REST client requests", () => {
  let api: Api;
  let onUnauthorized: Mock<OnUnauthorized>;

  const { callUrl, callInit, callHeaders, callBody } = requestReaders(mockFetch);

  useRequestsClient(
    mocks,
    () => {
      vi.useRealTimers();
    },
    (client, unauthorized) => {
      api = client;
      onUnauthorized = unauthorized;
    },
  );

  describe("multipart uploads", () => {
    const file = new File(["hello"], "pic.png", { type: "image/png" });
    /** A JPEG that holds nothing but a comment. */
    const photo = new File(
      [Uint8Array.of(0xff, 0xd8, 0xff, 0xfe, 0, 4, 0x68, 0x69, 0xff, 0xd9)],
      "me.jpg",
    );

    async function sentForm(): Promise<FormData> {
      const body = callInit().body;
      expect(body).toBeInstanceOf(FormData);
      return body as FormData;
    }

    it.each([
      ["uploadAvatar", (a: Api) => a.uploadAvatar(file), "/users/me/avatar", "UploadResponse"],
      ["uploadBanner", (a: Api) => a.uploadBanner(file), "/users/me/banner", "UploadResponse"],
      ["uploadFile", (a: Api) => a.uploadFile(file), "/uploads", "UploadResponse"],
      [
        "uploadGroupDmIcon",
        (a: Api) => a.uploadGroupDmIcon(9, file),
        "/dms/9/icon",
        "GroupDmOrNone",
      ],
    ] as const)("%s posts the file as form data", async (_name, call, path, reply) => {
      mockFetch.mockResolvedValue(okResponse(validReply(reply)));
      await call(api);
      expect(callUrl()).toBe(`${BASE}${path}`);
      expect(callInit().method).toBe("POST");
      const form = await sentForm();
      const sent = form.get("file") as File;
      expect(sent.name).toBe("pic.png");
      expect(sent.size).toBe(5);
      expect(callHeaders()["Content-Type"]).toBeUndefined();
    });

    it.each([
      ["uploadAvatar", (a: Api, f: File) => a.uploadAvatar(f), "UploadResponse"],
      ["uploadBanner", (a: Api, f: File) => a.uploadBanner(f), "UploadResponse"],
      ["uploadFile", (a: Api, f: File) => a.uploadFile(f), "UploadResponse"],
      ["uploadGroupDmIcon", (a: Api, f: File) => a.uploadGroupDmIcon(9, f), "GroupDmOrNone"],
      ["uploadEmoji", (a: Api, f: File) => a.uploadEmoji("party", f), "EmojiResponse"],
    ] as const)("%s sends a photo without its camera data", async (_name, call, reply) => {
      mockFetch.mockResolvedValue(okResponse(validReply(reply)));
      await call(api, photo);
      const sent = (await sentForm()).get("file") as File;
      expect(sent.name).toBe("me.jpg");
      expect([...new Uint8Array(await sent.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    });

    it("sends nothing when the session ends while the photo is cleaned", async () => {
      const upload = api.uploadFile(photo);
      api.setConfig({ host: "other.test", token: "other" });
      await expect(upload).rejects.toMatchObject({ name: "AbortError" });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("uploadEmoji sends the shortcode and the image", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("EmojiResponse")));
      await api.uploadEmoji("party", file);
      expect(callUrl()).toBe(`${BASE}/emoji`);
      expect(callInit().method).toBe("POST");
      const form = await sentForm();
      expect(form.get("shortcode")).toBe("party");
      expect((form.get("file") as File).name).toBe("pic.png");
      expect(callHeaders()["Content-Type"]).toBeUndefined();
    });

    it("uploadFile declares a voice message's length and waveform in the query", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("UploadResponse")));
      await api.uploadFile(file, undefined, undefined, {
        durationMs: 1234.6,
        waveform: "AB_-cd",
      });
      expect(callUrl()).toBe(`${BASE}/uploads?voice_duration_ms=1235&voice_waveform=AB_-cd`);
    });

    it("uploadFile percent-encodes the waveform", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("UploadResponse")));
      await api.uploadFile(file, undefined, undefined, { durationMs: 10, waveform: "a b&c" });
      expect(callUrl()).toBe(`${BASE}/uploads?voice_duration_ms=10&voice_waveform=a%20b%26c`);
    });
  });

  describe("removeAvatar", () => {
    it("deletes the avatar", async () => {
      const member = validReply("MemberResponse");
      mockFetch.mockResolvedValue(okResponse(member));
      await expect(api.removeAvatar("ann")).resolves.toEqual(member);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(callUrl()).toBe(`${BASE}/users/me/avatar`);
      expect(callInit().method).toBe("DELETE");
    });

    it("falls back to a profile PATCH when the server answers 405", async () => {
      mockFetch
        .mockResolvedValueOnce(failResponse(405, { error: "METHOD_NOT_ALLOWED", message: "no" }))
        .mockResolvedValueOnce(okResponse({ ...validReply("MemberResponse"), avatar: "" }));
      await expect(api.removeAvatar("ann")).resolves.toEqual({
        ...validReply("MemberResponse"),
        avatar: "",
      });
      expectConsole("warn", /API error/);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(callUrl(1)).toBe(`${BASE}/users/me`);
      expect(callInit(1).method).toBe("PATCH");
      expect(callBody(1)).toEqual({ username: "ann", avatar: "" });
    });

    it.each([404, 500])("rethrows a %i without retrying", async (status) => {
      mockFetch.mockResolvedValue(failResponse(status, { error: "X", message: "no" }));
      await expect(api.removeAvatar("ann")).rejects.toMatchObject({ status });
      expectConsole("warn", /API error/);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("rethrows a transport failure without retrying", async () => {
      mockFetch.mockRejectedValue(new Error("offline"));
      await expect(api.removeAvatar("ann")).rejects.toBeInstanceOf(TransportError);
      expectConsole(
        "error",
        /fetch failed.*"method":"DELETE".*"path":"\/users\/me\/avatar".*"error":"Error: offline"/,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("sessions", () => {
    it("getSessions reads GET /users/me/sessions and unwraps the list", async () => {
      const sessions = [
        {
          id: 1,
          device: "d",
          ip: "i",
          created_at: "2026-11-06 10:00:00",
          last_used: "2026-11-06 10:00:00",
          is_current: true,
          unseen: false,
        },
      ];
      mockFetch.mockResolvedValue(okResponse({ sessions }));
      await expect(api.getSessions()).resolves.toEqual(sessions);
      expect(callUrl()).toBe(`${BASE}/users/me/sessions`);
      expect(callInit().method).toBe("GET");
    });

    it("getSessions rejects when the session ended while the call was in flight", async () => {
      let release: (r: Response) => void = () => {};
      mockFetch.mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
      const pending = api.getSessions();
      const settled = pending.catch((e: unknown) => e);
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
      api.endSession();
      release(okResponse({ sessions: [] }));
      await expect(settled).resolves.toMatchObject({ name: "AbortError" });
    });
  });

  describe("adminListUsers", () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...validReply("AdminUserList")[0]!, id: from + i }));

    it("fetches one page and stops on a short page", async () => {
      mockFetch.mockResolvedValue(okResponse(page(0, 3)));
      await expect(api.adminListUsers()).resolves.toHaveLength(3);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(callUrl()).toBe(`${BASE}/moderation/members?limit=500&offset=0`);
      expect(callInit().method).toBe("GET");
    });

    it("adds banned=1 on every page when asked for banned users only", async () => {
      mockFetch
        .mockResolvedValueOnce(okResponse(page(0, 500)))
        .mockResolvedValueOnce(okResponse(page(500, 2)));
      await expect(api.adminListUsers(undefined, { bannedOnly: true })).resolves.toHaveLength(502);
      expect(callUrl(0)).toBe(`${BASE}/moderation/members?limit=500&offset=0&banned=1`);
      expect(callUrl(1)).toBe(`${BASE}/moderation/members?limit=500&offset=500&banned=1`);
    });

    it("walks every page of 500 until a short one arrives", async () => {
      mockFetch
        .mockResolvedValueOnce(okResponse(page(0, 500)))
        .mockResolvedValueOnce(okResponse(page(500, 500)))
        .mockResolvedValueOnce(okResponse(page(1000, 7)));
      const users = await api.adminListUsers();
      expect(users).toHaveLength(1007);
      expect(users[1006]).toMatchObject({ id: 1006 });
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(callUrl(1)).toBe(`${BASE}/moderation/members?limit=500&offset=500`);
      expect(callUrl(2)).toBe(`${BASE}/moderation/members?limit=500&offset=1000`);
    });

    // 100,000 rows each pass the reply shape check, which is slow when the
    // nightly test-depth run has rewritten that check.
    it("stops after 200 pages when a server never sends a short one", async () => {
      mockFetch.mockImplementation(() => Promise.resolve(okResponse(page(0, 500))));
      const users = await api.adminListUsers();
      expect(mockFetch).toHaveBeenCalledTimes(200);
      expect(users).toHaveLength(200 * 500);
      expect(callUrl(199)).toBe(`${BASE}/moderation/members?limit=500&offset=${199 * 500}`);
    }, 20_000);
  });

  describe("logout", () => {
    it("does not run the session-expiry callback on a 401", async () => {
      mockFetch.mockResolvedValue(failResponse(401, { error: "UNAUTHORIZED", message: "gone" }));
      await expect(api.logout()).rejects.toMatchObject({ status: 401 });
      expectConsole("warn", /API error/);
      expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it("survives the end of the session it was sent from", async () => {
      let release: (r: Response) => void = () => {};
      mockFetch.mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
      const pending = api.logout();
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
      api.endSession();
      expect((callInit().signal as AbortSignal).aborted).toBe(false);
      release(okResponse(undefined, 204));
      await expect(pending).resolves.toBeUndefined();
    });

    it("gives up on a server that never answers after ten seconds", async () => {
      vi.useFakeTimers();
      mockFetch.mockReturnValue(new Promise<Response>(() => {}));
      const pending = api.logout().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(9_900);
      expect((callInit().signal as AbortSignal).aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect((callInit().signal as AbortSignal).aborted).toBe(true);
      await expect(pending).resolves.toMatchObject({ name: "AbortError" });
    });
  });

  describe("confirmTotp", () => {
    it("does not sign the user out on a refused enrolment code", async () => {
      mockFetch.mockResolvedValue(failResponse(401, { error: "UNAUTHORIZED", message: "bad" }));
      await expect(api.confirmTotp("pw", "000000")).rejects.toMatchObject({ status: 401 });
      expectConsole("warn", /API error/);
      expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it("other calls do run the session-expiry callback on a 401", async () => {
      mockFetch.mockResolvedValue(failResponse(401, { error: "UNAUTHORIZED", message: "bad" }));
      await expect(api.disableTotp("pw")).rejects.toMatchObject({ status: 401 });
      expectConsole("warn", /API error/);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
  });

  describe("upload progress", () => {
    it("is not subscribed for a JSON call", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("MemberResponse")));
      await api.getMe();
      expect(callHeaders()["X-Upload-Id"]).toBeUndefined();
      expect(progressHandlers.size).toBe(0);
    });

    async function progressSeenFor(
      ticks: readonly { sent: number; total: number }[],
    ): Promise<number[]> {
      const seen: number[] = [];
      let finish: (r: Response) => void = () => {};
      mockFetch.mockReturnValue(new Promise<Response>((resolve) => (finish = resolve)));
      const upload = api.uploadFile(new File(["x"], "a.png"), undefined, (f) => seen.push(f));
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(progressHandlers.size).toBe(1));
      const id = callHeaders()["X-Upload-Id"];
      for (const tick of ticks) {
        for (const handler of progressHandlers) handler({ payload: { id, ...tick } });
      }
      finish(okResponse(validReply("UploadResponse")));
      await upload;
      return seen;
    }

    it("reports the fraction sent", async () => {
      await expect(
        progressSeenFor([
          { sent: 0, total: 200 },
          { sent: 50, total: 200 },
          { sent: 200, total: 200 },
        ]),
      ).resolves.toEqual([0, 0.25, 1]);
    });

    it("never reports below 0 or above 1", async () => {
      await expect(
        progressSeenFor([
          { sent: -10, total: 100 },
          { sent: 250, total: 100 },
        ]),
      ).resolves.toEqual([0, 1]);
    });

    it("reports 0 while the total is unknown", async () => {
      await expect(
        progressSeenFor([
          { sent: 40, total: 0 },
          { sent: 40, total: -5 },
        ]),
      ).resolves.toEqual([0, 0]);
    });

    it("ignores another upload's ticks and stops listening once settled", async () => {
      const seen: number[] = [];
      mockFetch.mockResolvedValue(okResponse(validReply("UploadResponse")));
      const upload = api.uploadFile(new File(["x"], "a.png"), undefined, (f) => seen.push(f));
      await upload;
      for (const handler of progressHandlers) handler({ payload: { id: "x", sent: 1, total: 2 } });
      expect(seen).toEqual([]);
      expect(progressHandlers.size).toBe(0);
    });
  });

  describe("health and server-info probes", () => {
    it("getHealth fetches /health for the signed-in server with a signal and no auth", async () => {
      const health = validReply("HealthResponse");
      mockFetch.mockResolvedValue(okResponse(health));
      await expect(api.getHealth()).resolves.toEqual(health);
      expect(callUrl()).toBe(`${BASE}/health`);
      expect((callInit().signal as AbortSignal).aborted).toBe(false);
    });

    it("getHealth reaches an explicit host", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("HealthResponse")));
      await api.getHealth("other.test:9000");
      expect(callUrl()).toBe("https://other.test:9000/api/v1/health");
    });

    it("getHealth maps a refusal to a HEALTH_CHECK_FAILED error carrying the status", async () => {
      mockFetch.mockResolvedValue(failResponse(503, {}));
      const err = await api.getHealth().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiClientError);
      expect(err).toMatchObject({ status: 503, code: "HEALTH_CHECK_FAILED" });
    });

    it("getServerInfo fetches /server-info for the signed-in server", async () => {
      const info = validReply("ServerInfoResponse");
      mockFetch.mockResolvedValue(okResponse(info));
      await expect(api.getServerInfo()).resolves.toEqual(info);
      expect(callUrl()).toBe(`${BASE}/server-info`);
      expect((callInit().signal as AbortSignal).aborted).toBe(false);
    });

    it("getServerInfo reaches an explicit host", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("ServerInfoResponse")));
      await api.getServerInfo("other.test:9000");
      expect(callUrl()).toBe("https://other.test:9000/api/v1/server-info");
    });

    it("getServerInfo maps a refusal to a SERVER_INFO_FAILED error carrying the status", async () => {
      mockFetch.mockResolvedValue(failResponse(404, {}));
      const err = await api.getServerInfo().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiClientError);
      expect(err).toMatchObject({ status: 404, code: "SERVER_INFO_FAILED" });
    });

    it.each(["getHealth", "getServerInfo"] as const)(
      "%s on the signed-in server is cancelled when the session ends",
      async (name) => {
        mockFetch.mockReturnValue(new Promise<Response>(() => {}));
        const pending = api[name]().catch((e: unknown) => e);
        await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
        api.endSession();
        await expect(pending).resolves.toMatchObject({ name: "AbortError" });
        expect((callInit().signal as AbortSignal).aborted).toBe(true);
      },
    );

    it.each(["getHealth", "getServerInfo"] as const)(
      "%s on an explicit host outlives the signed-in session",
      async (name) => {
        let release: (r: Response) => void = () => {};
        mockFetch.mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
        const pending = api[name]("other.test:9000");
        await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
        api.endSession();
        expect((callInit().signal as AbortSignal).aborted).toBe(false);
        const body = validReply(name === "getHealth" ? "HealthResponse" : "ServerInfoResponse");
        release(okResponse(body));
        await expect(pending).resolves.toEqual(body);
      },
    );

    it("deleteAccount outlives the session its own erasure ends", async () => {
      let release: (r: Response) => void = () => {};
      mockFetch.mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
      const pending = api.deleteAccount("pw");
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
      api.endSession();
      expect((callInit().signal as AbortSignal).aborted).toBe(false);
      release({ ok: true, status: 204, headers: new Headers(), text: async () => "" } as Response);
      await expect(pending).resolves.toBeUndefined();
    });

    it.each(["getHealth", "getServerInfo"] as const)(
      "%s on an explicit host is cancelled by the caller's signal",
      async (name) => {
        mockFetch.mockReturnValue(new Promise<Response>(() => {}));
        const ac = new AbortController();
        const pending = api[name]("other.test:9000", 3000, ac.signal).catch((e: unknown) => e);
        await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
        ac.abort();
        await expect(pending).resolves.toMatchObject({ name: "AbortError" });
      },
    );

    it.each(["getHealth", "getServerInfo"] as const)(
      "%s times out after the given milliseconds and defaults to three seconds",
      async (name) => {
        vi.useFakeTimers();
        mockFetch.mockReturnValue(new Promise<Response>(() => {}));
        const first = api[name]().catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(2_900);
        expect((callInit().signal as AbortSignal).aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        await expect(first).resolves.toMatchObject({ name: "AbortError" });

        mockFetch.mockClear();
        mockFetch.mockReturnValue(new Promise<Response>(() => {}));
        const second = api[name](undefined, 500).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(600);
        await expect(second).resolves.toMatchObject({ name: "AbortError" });
      },
    );
  });

  describe("a session that ends while a call is completing", () => {
    // `then` settles the awaited value and ends the session in the same turn,
    // before the awaiting code resumes, so the work finished while the session
    // was still current and is only found stale afterwards.
    function endsAfterSettling<T>(
      settle: "resolve" | "reject",
      value: T,
      end: () => void,
    ): PromiseLike<T> {
      return {
        // oxlint-disable-next-line unicorn/no-thenable -- the test double is deliberately thenable
        then(onFulfilled: (v: T) => void, onRejected: (e: unknown) => void): void {
          if (settle === "resolve") onFulfilled(value);
          else onRejected(value);
          end();
        },
      } as unknown as PromiseLike<T>;
    }

    it("sends no request when the session ended as the proxy came up", async () => {
      proxy.impl = () =>
        endsAfterSettling("resolve", "https://host.test:8443", () => api.endSession());
      await expect(api.getMe()).rejects.toMatchObject({ name: "AbortError" });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("does not read the body when the session ended as the response arrived", async () => {
      const json = vi.fn(() => Promise.resolve({ id: 1 }));
      mockFetch.mockReturnValue(
        endsAfterSettling("resolve", { ...okResponse(), json }, () => api.endSession()),
      );
      await expect(api.getMe()).rejects.toMatchObject({ name: "AbortError" });
      expect(json).not.toHaveBeenCalled();
    });

    it("does not return data that arrived as the session ended", async () => {
      const res = okResponse();
      (res as { json: unknown }).json = () =>
        endsAfterSettling("resolve", { id: 1 }, () => api.endSession());
      mockFetch.mockResolvedValue(res);
      await expect(api.getMe()).rejects.toMatchObject({ name: "AbortError" });
    });

    it("reports the cancellation, not a parse error, when the body failed as the session ended", async () => {
      const res = okResponse();
      (res as { json: unknown }).json = () =>
        endsAfterSettling("reject", new SyntaxError("Unexpected token <"), () => api.endSession());
      mockFetch.mockResolvedValue(res);
      await expect(api.getMe()).rejects.toMatchObject({ name: "AbortError" });
    });

    it("does not report a server error that arrived as the session ended", async () => {
      // The request releases its transport hook just after its error body is
      // read; ending the session at that point lands between the two steps.
      let armed = false;
      const res = failResponse(500, { error: "X", message: "m" });
      (res as { json: unknown }).json = () => {
        armed = true;
        return Promise.resolve({ error: "X", message: "m" });
      };
      mockFetch.mockResolvedValue(res);
      const realDelete = Set.prototype.delete;
      Set.prototype.delete = function (this: Set<unknown>, value: unknown): boolean {
        if (armed) {
          armed = false;
          api.endSession();
        }
        return realDelete.call(this, value);
      };
      try {
        await expect(api.getMe()).rejects.toMatchObject({ name: "AbortError" });
      } finally {
        Set.prototype.delete = realDelete;
      }
    });

    it("does not hand back sessions listed as the session ended", async () => {
      mockFetch.mockResolvedValue(okResponse(validReply("SessionsListResponse")));
      // The request's own cleanup is the last thing to run before its result
      // reaches getSessions, so ending the session there lands in between.
      const clear = globalThis.clearTimeout;
      const spy = vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
        spy.mockRestore();
        api.endSession();
        clear(id);
      });
      const outcome = await api.getSessions().then(
        (v) => ({ value: v }),
        (e: unknown) => ({ error: e }),
      );
      spy.mockRestore();
      expect(outcome).toMatchObject({ error: { name: "AbortError" } });
    });
  });
});
