/**
 * A filter's web page answering where a picture or clip was expected: never
 * cached, never marked missing, and automatic fetches wait while it lasts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/attachmentsMocks";

interface Recorded {
  readonly url: string;
  readonly settle: (res: unknown) => void;
}

const { recorded, idbPutSpy, nativeFetch } = vi.hoisted(() => {
  const recorded: Recorded[] = [];
  return {
    recorded,
    idbPutSpy: vi.fn(),
    nativeFetch: (url: string): Promise<unknown> =>
      new Promise((resolve) => {
        recorded.push({ url, settle: resolve });
      }),
  };
});

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: nativeFetch }));
vi.mock("@lib/net/httpProxy", () => mocks.httpProxyMock());
vi.mock("../../src/platform/desktop/externalContent", () =>
  mocks.externalContentMock(vi.fn(), mocks.brokerImageMock),
);
vi.mock("../../src/features/messaging/content/attachmentIdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/features/messaging/content/attachmentIdb")>()),
  getCacheScope: () => "scope",
  idbGet: () => Promise.resolve(null),
  idbPut: idbPutSpy,
}));

import { authStore, clearAuth } from "../../src/stores/auth.store";
import {
  clearAttachmentCaches,
  fetchImageAsObjectUrl,
  hasCachedImage,
  setServerHost,
} from "../../src/features/messaging/content/attachments";
import { fetchMediaAsObjectUrl } from "../../src/features/messaging/content/attachmentMedia";
import {
  configureGatewayProbe,
  isGatewayBlocked,
  reportGatewayPage,
} from "../../src/lib/net/gatewayBlock";
import { setLogLevel } from "../../src/lib/logger";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import { missingImages } from "../../src/features/messaging/content/attachmentCacheState";

const createUrl = vi.fn(() => "blob:test");
URL.createObjectURL = createUrl;
URL.revokeObjectURL = vi.fn();

const url = (n: number | string): string => `https://a.test/api/v1/files/${n}`;

function reply(status: number, contentType: string, bytes = [1, 2, 3]): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name === "content-type" ? contentType : null) },
    arrayBuffer: () => Promise.resolve(Uint8Array.from(bytes).buffer),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

/** With six downloads running, ends the first and says which URL took its slot. */
async function nextStartedAfterFirstEnds(): Promise<string> {
  expect(recorded).toHaveLength(6);
  recorded[0]!.settle(reply(200, "image/png"));
  await flush();
  return recorded[6]!.url;
}

beforeEach(() => {
  recorded.length = 0;
  idbPutSpy.mockClear();
  createUrl.mockClear();
  configureGatewayProbe(() => Promise.resolve(false));
  clearAuth("user");
  clearAttachmentCaches();
  setServerHost("a.test");
  authStore.setState((prev) => ({ ...prev, token: "TOKEN" }));
});

afterEach(() => {
  runSessionResets("user");
  clearAuth("user");
  configureGatewayProbe(null);
  vi.useRealTimers();
});

describe("image loader and a web page in place of the picture", () => {
  it("a 200 web page is not cached in memory or IndexedDB, not marked missing, and starts the block", async () => {
    const load = fetchImageAsObjectUrl(url(1));
    await flush();
    recorded[0]!.settle(reply(200, "text/html; charset=utf-8"));
    expect(await load).toBeNull();
    expect(hasCachedImage(url(1))).toBe(false);
    expect(idbPutSpy).not.toHaveBeenCalled();
    expect(missingImages.has(url(1))).toBe(false);
    expect(isGatewayBlocked()).toBe(true);
  });

  it("a 403 web page is not marked missing, so the picture can come back", async () => {
    const load = fetchImageAsObjectUrl(url(2));
    await flush();
    recorded[0]!.settle(reply(403, "text/html"));
    expect(await load).toBeNull();
    expect(missingImages.has(url(2))).toBe(false);
    expect(isGatewayBlocked()).toBe(true);
  });

  it("the server's own 404 is still marked missing", async () => {
    const load = fetchImageAsObjectUrl(url(3));
    await flush();
    recorded[0]!.settle(reply(404, "application/json"));
    expect(await load).toBeNull();
    expect(missingImages.has(url(3))).toBe(true);
    expect(isGatewayBlocked()).toBe(false);
  });

  it("a 2xx that is not an image is refused without caching", async () => {
    const load = fetchImageAsObjectUrl(url(4));
    await flush();
    recorded[0]!.settle(reply(200, "application/json"));
    expect(await load).toBeNull();
    expect(idbPutSpy).not.toHaveBeenCalled();
    expect(isGatewayBlocked()).toBe(false);
  });

  it("a real image is cached after an earlier page for the same URL", async () => {
    const first = fetchImageAsObjectUrl(url(5));
    await flush();
    recorded[0]!.settle(reply(200, "text/html"));
    await first;
    runSessionResets("user");
    setServerHost("a.test");
    const second = fetchImageAsObjectUrl(url(5));
    await flush();
    recorded[1]!.settle(reply(200, "image/png"));
    expect(await second).toBe("blob:test");
    expect(idbPutSpy).toHaveBeenCalledTimes(1);
  });

  it("waits while blocked and loads once the block clears", async () => {
    vi.useFakeTimers();
    configureGatewayProbe(() => Promise.resolve(true));
    reportGatewayPage();
    const load = fetchImageAsObjectUrl(url(6));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(recorded).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(isGatewayBlocked()).toBe(false);
    expect(recorded).toHaveLength(1);
    recorded[0]!.settle(reply(200, "image/png"));
    expect(await load).toBe("blob:test");
  });

  it("keeps at most six network fetches in flight and starts the next as one ends", async () => {
    const loads = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => fetchImageAsObjectUrl(url(`c${n}`)));
    await flush();
    expect(recorded).toHaveLength(6);
    recorded[0]!.settle(reply(200, "image/png"));
    await flush();
    expect(recorded).toHaveLength(7);
    for (const r of recorded.slice(1)) r.settle(reply(200, "image/png"));
    await flush();
    expect(recorded).toHaveLength(8);
    recorded[7]!.settle(reply(200, "image/png"));
    await Promise.all(loads);
  });
});

describe("a load the viewer asked for does not wait", () => {
  it.each([
    ["image", (u: string, o?: { userInitiated: true }) => fetchImageAsObjectUrl(u, o), "image/png"],
    [
      "clip",
      (u: string, o?: { userInitiated: true }) => fetchMediaAsObjectUrl(u, "video", o),
      "video/mp4",
    ],
  ])("a %s skips the block wait and still takes a slot", async (_kind, load, type) => {
    reportGatewayPage();
    const automatic = load(url("u1"));
    const clicked = load(url("u2"), { userInitiated: true });
    await flush();
    expect(recorded.map((r) => r.url.split("/").pop())).toEqual(["u2"]);
    recorded[0]!.settle(reply(200, type));
    expect(await clicked).toBe("blob:test");
    void automatic;
  });

  it.each([
    ["image", (u: string, o?: { userInitiated: true }) => fetchImageAsObjectUrl(u, o), "image/png"],
    [
      "clip",
      (u: string, o?: { userInitiated: true }) => fetchMediaAsObjectUrl(u, "video", o),
      "video/mp4",
    ],
  ])(
    "a %s click on a URL an automatic load is waiting for starts it now",
    async (_kind, load, type) => {
      reportGatewayPage();
      const automatic = load(url("same"));
      await flush();
      expect(recorded).toHaveLength(0);
      const clicked = load(url("same"), { userInitiated: true });
      await flush();
      expect(recorded.map((r) => r.url.split("/").pop())).toEqual(["same"]);
      recorded[0]!.settle(reply(200, type));
      expect(await clicked).toBe("blob:test");
      expect(await automatic).toBe("blob:test");
      expect(isGatewayBlocked()).toBe(true);
    },
  );

  it("a click on a queued thumbnail moves it to the front of the line", async () => {
    const loads = [1, 2, 3, 4, 5, 6].map((n) => fetchImageAsObjectUrl(url(`p${n}`)));
    await flush();
    loads.push(fetchImageAsObjectUrl(url("p7")), fetchImageAsObjectUrl(url("p8")));
    await flush();
    loads.push(fetchImageAsObjectUrl(url("p8"), { userInitiated: true }));
    expect(await nextStartedAfterFirstEnds()).toMatch(/\/p8$/);
    for (const r of recorded) r.settle(reply(200, "image/png"));
    await flush();
    for (const r of recorded.slice(7)) r.settle(reply(200, "image/png"));
    await Promise.all(loads);
  });

  it("an image jumps ahead of the queued thumbnails", async () => {
    const loads = [1, 2, 3, 4, 5, 6].map((n) => fetchImageAsObjectUrl(url(`q${n}`)));
    await flush();
    loads.push(fetchImageAsObjectUrl(url("q7")), fetchImageAsObjectUrl(url("q8")));
    await flush();
    loads.push(fetchImageAsObjectUrl(url("qc"), { userInitiated: true }));
    await flush();
    expect(await nextStartedAfterFirstEnds()).toMatch(/\/qc$/);
    for (const r of recorded) r.settle(reply(200, "image/png"));
    await flush();
    for (const r of recorded.slice(7)) r.settle(reply(200, "image/png"));
    await Promise.all(loads);
  });
});

describe("a proxy's page while the server restarts", () => {
  it.each([502, 503, 504])(
    "a %i web page is not cached or missing and starts no block",
    async (status) => {
      const image = fetchImageAsObjectUrl(url(`r${status}`));
      const clip = fetchMediaAsObjectUrl(url(`p${status}`));
      await flush();
      for (const r of recorded) r.settle(reply(status, "text/html"));
      expect(await image).toBeNull();
      expect(await clip).toBeNull();
      expect(missingImages.has(url(`r${status}`))).toBe(false);
      expect(idbPutSpy).not.toHaveBeenCalled();
      expect(isGatewayBlocked()).toBe(false);
    },
  );
});

describe("a reply that outlived its session", () => {
  it.each([
    ["image", fetchImageAsObjectUrl],
    ["clip", fetchMediaAsObjectUrl],
  ])("a %s page does not start the block for the next session", async (_kind, load) => {
    const pending = load(url("s1"));
    await flush();
    runSessionResets("user");
    setServerHost("a.test");
    recorded[0]!.settle(reply(200, "text/html"));
    expect(await pending).toBeNull();
    expect(isGatewayBlocked()).toBe(false);
  });
});

describe("a reply refused for its type", () => {
  it("logs one debug line with the type for an image and for a clip", async () => {
    setLogLevel("debug");
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const image = fetchImageAsObjectUrl(url("t1"));
    await flush();
    recorded[0]!.settle(reply(200, "application/json"));
    await image;
    const clip = fetchMediaAsObjectUrl(url("t2"));
    await flush();
    recorded[1]!.settle(reply(200, "text/plain"));
    await clip;
    const lines = debug.mock.calls.map((c) => JSON.stringify(c));
    expect(
      lines.filter((l) => /Image reply refused for its type.*application\/json/.test(l)),
    ).toHaveLength(1);
    expect(
      lines.filter((l) => /Media reply refused for its type.*text\/plain/.test(l)),
    ).toHaveLength(1);
    debug.mockRestore();
    setLogLevel("warn");
  });
});

describe("media loader and a web page in place of the clip", () => {
  it("shares the six download slots with images", async () => {
    const images = [1, 2, 3, 4, 5, 6].map((n) => fetchImageAsObjectUrl(url(`i${n}`)));
    await flush();
    const clip = fetchMediaAsObjectUrl(url("k1"));
    await flush();
    expect(await nextStartedAfterFirstEnds()).toMatch(/\/k1$/);
    for (const r of recorded.slice(1)) r.settle(reply(200, "video/mp4"));
    await Promise.allSettled([...images, clip]);
  });

  it("a 200 web page is not cached and starts the block", async () => {
    const load = fetchMediaAsObjectUrl(url("v1"));
    await flush();
    recorded[0]!.settle(reply(200, "text/html"));
    expect(await load).toBeNull();
    expect(createUrl).not.toHaveBeenCalled();
    expect(isGatewayBlocked()).toBe(true);
  });

  it.each(["application/octet-stream", "application/ogg"])(
    "accepts a clip stored as %s, as older uploads are",
    async (type) => {
      const load = fetchMediaAsObjectUrl(url(`o-${type}`));
      await flush();
      recorded[0]!.settle(reply(200, type));
      expect(await load).toBe("blob:test");
    },
  );

  it("accepts video and refuses a 2xx of another type", async () => {
    const video = fetchMediaAsObjectUrl(url("v2"));
    await flush();
    recorded[0]!.settle(reply(200, "video/mp4"));
    expect(await video).toBe("blob:test");
    const other = fetchMediaAsObjectUrl(url("v3"));
    await flush();
    recorded[1]!.settle(reply(200, "application/json"));
    expect(await other).toBeNull();
  });

  it("waits while blocked", async () => {
    vi.useFakeTimers();
    configureGatewayProbe(() => Promise.resolve(true));
    reportGatewayPage();
    const load = fetchMediaAsObjectUrl(url("v4"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(recorded).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(recorded).toHaveLength(1);
    recorded[0]!.settle(reply(200, "audio/mpeg"));
    expect(await load).toBe("blob:test");
  });
});
