import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mocks from "../helpers/attachmentsMocks";

vi.mock("@tauri-apps/plugin-http", () => mocks.httpPluginMock(mocks.fetchMock));
vi.mock("@lib/net/httpProxy", () => mocks.httpProxyMock(mocks.ensureHttpProxyMock));
vi.mock("@stores/auth.store", () => mocks.authStoreMock(mocks.getTokenMock));
vi.mock("@lib/logger", () => mocks.loggerMock());
vi.mock("@tauri-apps/plugin-dialog", () => mocks.dialogMock());
vi.mock("@tauri-apps/plugin-fs", () => mocks.fsMock());
vi.mock("@lib/icons", () => mocks.iconsMock());
vi.mock("/src/features/messaging/content/mediaVisibility", () => mocks.mediaVisibilityMock());
vi.mock("../../src/features/messaging/content/media", () => mocks.contentMediaMock());
vi.mock("../../src/features/content-consent/external", (importOriginal) =>
  mocks.consentExternalMock(importOriginal),
);
vi.mock("../../src/platform/desktop/externalContent", () =>
  mocks.externalContentMock(vi.fn(), mocks.brokerImageMock),
);

vi.stubGlobal("indexedDB", mocks.failingIndexedDb());

import {
  clearAttachmentCaches,
  fetchImageAsObjectUrl,
  fetchMediaAsObjectUrl,
  setServerHost,
} from "../../src/features/messaging/content/attachments";
import { fetchServerFile } from "../../src/features/messaging/content/attachmentServerFetch";
import {
  applyReadyCapabilities,
  resetServerCapabilities,
} from "../../src/lib/net/serverCapabilities";

URL.createObjectURL = vi.fn(() => "blob:test-media");
URL.revokeObjectURL = vi.fn();

const { fetchMock, arrangeServerImage, resetServerMocks } = mocks;
const BASE = "https://chat.example.com";
const WIRE = "http://127.0.0.1:49812";

/** The URL the last fetch went to. */
function lastWireUrl(): string {
  const call = fetchMock.mock.calls.at(-1);
  return String(call?.[0]);
}

describe("media URL extension on the wire", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetServerMocks();
    clearAttachmentCaches();
    setServerHost("chat.example.com");
    arrangeServerImage("session-token");
    applyReadyCapabilities({ media_suffix: true });
  });

  afterEach(() => {
    resetServerCapabilities();
    vi.useRealTimers();
  });

  const shapes: readonly (readonly [string, string])[] = [
    ["file", "/api/v1/files/0b9f1c2e-aaaa-4bbb-8ccc-123456789abc"],
    ["thumb", "/api/v1/files/abc/thumb"],
    ["emoji", "/api/v1/emoji/12/image"],
    ["sticker", "/api/v1/stickers/7/image"],
    ["link preview image", `/api/v1/link-previews/images/${"ab".repeat(32)}`],
  ];

  it.each(shapes)("adds .webp to an image load of a %s path", async (_name, path) => {
    await fetchServerFile(`${BASE}${path}`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}${path}.webp`);
  });

  it("uses .mp4 for video and .mp3 for audio", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "video");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.mp4`);
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "audio");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.mp3`);
  });

  it("keeps the query string", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc/thumb?size=128`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc/thumb.webp?size=128`);
  });

  it("changes nothing without a kind", async () => {
    await fetchServerFile(`${BASE}/api/v1/files/abc`);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
  });

  it("changes nothing against a server without media_suffix, or before ready", async () => {
    applyReadyCapabilities({});
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
    resetServerCapabilities();
    await fetchServerFile(`${BASE}/api/v1/files/abc`, {}, "image");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc`);
  });

  it("leaves other server paths and already suffixed paths alone", async () => {
    for (const path of [
      "/admin/api/stats",
      "/api/v1/files/abc.mp4",
      "/api/v1/files/abc/link",
      "/api/v1/files/a.b",
    ]) {
      await fetchServerFile(`${BASE}${path}`, {}, "image");
      expect(lastWireUrl()).toBe(`${WIRE}${path}`);
    }
  });

  it("still refuses an external URL", async () => {
    await expect(
      fetchServerFile("https://other.example.org/api/v1/files/abc", {}, "image"),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the canonical URL as the cache key", async () => {
    const url = `${BASE}/api/v1/files/abc`;
    await fetchImageAsObjectUrl(url);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/abc.webp`);
    await fetchImageAsObjectUrl(url);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes the media kind from the video and audio blob path", async () => {
    await fetchMediaAsObjectUrl(`${BASE}/api/v1/files/v1`);
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/v1.mp4`);
    await fetchMediaAsObjectUrl(`${BASE}/api/v1/files/a1`, "audio");
    expect(lastWireUrl()).toBe(`${WIRE}/api/v1/files/a1.mp3`);
  });
});
