import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import * as wsMocks from "./helpers/ws-mocks";

vi.mock("@tauri-apps/api/core", () => wsMocks.tauriCoreMock());
vi.mock("@tauri-apps/api/event", () => wsMocks.tauriEventMock());

import { mockInvoke } from "./helpers/ws-mocks";
import { createWsClient, setIdentityKeyProvider } from "../../src/lib/ws";
import { useWsClientFixture } from "../helpers/wsClientFixture";
import { expectConsole } from "../helpers/console";
import { authOkFrame, openSocket } from "../helpers/wsSuiteHarness";
import { emitTauriEvent } from "./helpers/ws-mocks";

/** The `type` of every frame put on the wire, in order. */
function sentTypes(): string[] {
  return mockInvoke.mock.calls
    .filter((c) => c[0] === "ws_send" && typeof c[1]?.message === "string")
    .map((c) => (JSON.parse((c[1] as { message: string }).message) as { type: string }).type);
}

function authFrames(): Array<Record<string, unknown>> {
  return mockInvoke.mock.calls
    .filter(
      (c) =>
        c[0] === "ws_send" &&
        typeof c[1]?.message === "string" &&
        (c[1].message as string).includes('"type":"auth"'),
    )
    .map(
      (c) =>
        (JSON.parse((c[1] as { message: string }).message) as { payload: Record<string, unknown> })
          .payload,
    );
}

/** Exactly one auth frame went out, and it carries no identity key. */
function expectKeylessAuth(): void {
  const frames = authFrames();
  expect(frames).toHaveLength(1);
  expect(Object.prototype.hasOwnProperty.call(frames[0], "identity_public_key")).toBe(false);
}

describe("auth frame: identity_public_key", () => {
  let client: ReturnType<typeof createWsClient>;

  useWsClientFixture((created) => {
    client = created;
  });

  beforeEach(() => setIdentityKeyProvider(null));
  afterEach(() => setIdentityKeyProvider(null));

  async function open(): Promise<void> {
    await openSocket(client);
    await vi.advanceTimersByTimeAsync(10);
  }

  it("carries this device's key, asked for the host being dialled", async () => {
    const provider = vi.fn(async () => "device-key");
    setIdentityKeyProvider(provider);
    await open();
    expect(provider).toHaveBeenCalledWith("localhost:8443");
    const frames = authFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.identity_public_key).toBe("device-key");
    expect(frames[0]?.token).toBe("t");
  });

  it("still sends auth, without the key, when the keyring fails", async () => {
    setIdentityKeyProvider(async () => {
      throw new Error("keyring locked");
    });
    await open();
    expectKeylessAuth();
  });

  it("still sends auth, without the key, when the provider has none", async () => {
    setIdentityKeyProvider(async () => null);
    await open();
    expectKeylessAuth();
  });

  it("does not wait on a hung keyring: auth goes out without the key after the cap", async () => {
    setIdentityKeyProvider(() => new Promise<string | null>(() => {}));
    await open();
    expect(authFrames()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expectKeylessAuth();
  });

  it("drops the frame of an attempt that a disconnect superseded while the key loaded", async () => {
    let release: (key: string) => void = () => {};
    setIdentityKeyProvider(() => new Promise<string | null>((resolve) => (release = resolve)));
    await open();
    client.disconnect();
    release("late-key");
    await vi.advanceTimersByTimeAsync(10);
    expect(authFrames()).toHaveLength(0);
  });

  it("sends only the newer attempt's frame when a reconnect overtakes a pending key lookup", async () => {
    const releases: Array<(key: string) => void> = [];
    setIdentityKeyProvider(() => new Promise<string | null>((resolve) => releases.push(resolve)));
    await open();
    client.disconnect();
    await openSocket(client, { host: "localhost:8443", token: "t2" });
    await vi.advanceTimersByTimeAsync(10);
    expect(releases).toHaveLength(2);
    releases[0]?.("first-key");
    releases[1]?.("second-key");
    await vi.advanceTimersByTimeAsync(10);
    const frames = authFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.token).toBe("t2");
    expect(frames[0]?.identity_public_key).toBe("second-key");
  });

  it("sends a frame without the key when no provider is registered", async () => {
    await open();
    expectKeylessAuth();
  });

  it("refuses a send made before auth_ok as OFFLINE; the auth frame still goes first", async () => {
    let release: (key: string) => void = () => {};
    setIdentityKeyProvider(() => new Promise<string | null>((resolve) => (release = resolve)));
    const failures: Array<[string, string]> = [];
    client.onSendFailure((id, code) => failures.push([id, code]));
    await open();
    expect(client.getState()).toBe("authenticating");

    const id = client.send({ type: "channel_focus", payload: { channel_id: 5 } });
    expectConsole("warn", /Cannot send, session not authenticated/);
    release("device-key");
    await vi.advanceTimersByTimeAsync(10);

    expect(sentTypes()).toEqual(["auth"]);
    expect(failures).toEqual([[id, "OFFLINE"]]);
  });

  it("lets a sender re-send from its auth_ok listener once the session is connected", async () => {
    await open();
    client.send({ type: "channel_focus", payload: { channel_id: 5 } });
    expectConsole("warn", /Cannot send, session not authenticated/);
    client.on("auth_ok", () => {
      client.send({ type: "channel_focus", payload: { channel_id: 5 } });
    });
    emitTauriEvent("ws-message", authOkFrame());
    await vi.advanceTimersByTimeAsync(10);
    expect(sentTypes()).toEqual(["auth", "channel_focus"]);
  });

  it("stops the last session's heartbeat on a new connect, so no ping precedes auth", async () => {
    await open();
    emitTauriEvent("ws-message", authOkFrame());
    await vi.advanceTimersByTimeAsync(10);
    mockInvoke.mockClear();
    await open();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(sentTypes()).toEqual(["auth"]);
  });
});
