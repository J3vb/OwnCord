import { describe, it, expect, vi } from "vitest";

import * as wsMocks from "./helpers/ws-mocks";

vi.mock("@tauri-apps/api/core", () => wsMocks.tauriCoreMock());
vi.mock("@tauri-apps/api/event", () => wsMocks.tauriEventMock());

import { mockInvoke, emitTauriEvent } from "./helpers/ws-mocks";
import { createWsClient } from "../../src/lib/ws";
import { desktop } from "../../src/platform/desktop";
import type { SocketDisconnectOptions } from "../../src/platform/contracts/socket";
import { expectConsole } from "../helpers/console";
import { useWsClientFixture } from "../helpers/wsClientFixture";
import { wsConnectCalls, trackStates, connectAndAuth, emitAuthOk } from "../helpers/wsSuiteHarness";

describe("client liveness deadline", () => {
  let client: ReturnType<typeof createWsClient>;
  useWsClientFixture((created) => {
    client = created;
  });

  it("reconnects when no frame arrives within the deadline", async () => {
    await connectAndAuth(client);

    const states = trackStates(client);
    mockInvoke.mockClear();

    // The app-level heartbeat keeps sending pings, but the half-open socket
    // delivers no pong (or anything else). Without a deadline the client would
    // sit on "connected" forever.
    await vi.advanceTimersByTimeAsync(61_000);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);
    expect(states).toContain("reconnecting");

    // And the reconnect policy re-dials the socket.
    await vi.advanceTimersByTimeAsync(1_100);
    const reconnects = wsConnectCalls();
    expect(reconnects.length).toBeGreaterThanOrEqual(1);
  });

  it("stays connected while pongs keep arriving", async () => {
    await connectAndAuth(client);

    const states = trackStates(client);
    mockInvoke.mockClear();

    await vi.advanceTimersByTimeAsync(30_000);
    emitTauriEvent("ws-message", JSON.stringify({ type: "pong" }));
    await vi.advanceTimersByTimeAsync(30_000);
    emitTauriEvent("ws-message", JSON.stringify({ type: "pong" }));
    await vi.advanceTimersByTimeAsync(30_000);
    emitTauriEvent("ws-message", JSON.stringify({ type: "pong" }));
    await vi.advanceTimersByTimeAsync(30_000);
    emitTauriEvent("ws-message", JSON.stringify({ type: "pong" }));

    expect(states).not.toContain("reconnecting");
    const reconnects = wsConnectCalls();
    expect(reconnects).toHaveLength(0);
  });

  it("any inbound frame refreshes the deadline", async () => {
    await connectAndAuth(client);

    await vi.advanceTimersByTimeAsync(50_000);
    // A broadcast (not a pong) still proves the socket is delivering bytes.
    emitTauriEvent(
      "ws-message",
      JSON.stringify({ type: "typing", payload: { channel_id: 1, user_id: 2, username: "u" } }),
    );

    const states = trackStates(client);

    // Past the original deadline, but the frame at t=50s moved it out.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(states).not.toContain("reconnecting");
  });

  it("does not count silence as dead until a heartbeat ping goes unanswered", async () => {
    // A minimised webview throttles the heartbeat setInterval; capture its
    // callback so the test decides when (and whether) a ping goes out.
    let heartbeat: (() => void) | null = null;
    const realSetInterval = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      if (ms === 30_000) {
        heartbeat = fn;
        return 0 as unknown as ReturnType<typeof setInterval>;
      }
      return realSetInterval(fn, ms);
    }) as typeof setInterval);
    try {
      await connectAndAuth(client);
    } finally {
      spy.mockRestore();
    }
    expect(heartbeat).not.toBeNull();
    const fireHeartbeat = (): void => heartbeat?.();

    const states = trackStates(client);

    // Past the deadline with no ping ever sent: silence is not yet evidence.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(states).not.toContain("reconnecting");

    // The throttled heartbeat finally fires; its pong lands within the grace.
    fireHeartbeat();
    await vi.advanceTimersByTimeAsync(5_000);
    emitTauriEvent("ws-message", JSON.stringify({ type: "pong" }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states).not.toContain("reconnecting");

    // A ping that stays unanswered past the grace is a dead link.
    fireHeartbeat();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(states).not.toContain("reconnecting");
    await vi.advanceTimersByTimeAsync(2_000);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);
    expect(states).toContain("reconnecting");
  });

  it("dial once when a close arrives while the silence deadline also fires", async () => {
    await connectAndAuth(client);

    // The deadline fires and schedules one retry (backoff >= 500ms), then the
    // socket's own close report lands before that retry dials. Both must share
    // one retry, not stack two.
    await vi.advanceTimersByTimeAsync(60_100);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);
    emitTauriEvent("ws-state", "closed");

    mockInvoke.mockClear();
    await vi.advanceTimersByTimeAsync(2_000);
    const reconnects = wsConnectCalls();
    expect(reconnects).toHaveLength(1);
  });

  it("does not arm a reconnect after an intentional disconnect", async () => {
    await connectAndAuth(client);
    client.disconnect();
    mockInvoke.mockClear();

    await vi.advanceTimersByTimeAsync(120_000);
    const reconnects = wsConnectCalls();
    expect(reconnects).toHaveLength(0);
  });

  it("disconnects proxy immediately and rejects stale frames/close reports during backoff after liveness timeout", async () => {
    await connectAndAuth(client);

    const chatCalls: unknown[] = [];
    const e2eeCalls: unknown[] = [];
    client.on("chat_message", (msg) => chatCalls.push(msg));
    client.on("voice_e2ee_announce", (msg) => e2eeCalls.push(msg));
    mockInvoke.mockClear();

    await vi.advanceTimersByTimeAsync(60_100);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "ws_disconnect")).toHaveLength(1);

    // Buffered frames arriving after liveness timeout but before redial must not dispatch or advance seq.
    emitTauriEvent(
      "ws-message",
      JSON.stringify({
        type: "voice_e2ee_announce",
        seq: 99,
        payload: { user_id: 2, public_key: "k" },
      }),
    );
    emitTauriEvent(
      "ws-message",
      JSON.stringify({
        type: "chat_message",
        seq: 100,
        payload: { id: 1, channel_id: 1, author_id: 2, content: "stale" },
      }),
    );
    emitTauriEvent("ws-state", "closed");

    expect(chatCalls).toHaveLength(0);
    expect(e2eeCalls).toHaveLength(0);

    // Redial once with lastSeq still 0 (not polluted by stale buffered frames).
    mockInvoke.mockClear();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wsConnectCalls()).toHaveLength(1);
    emitTauriEvent("ws-state", "open");
    await vi.advanceTimersByTimeAsync(10);
    const sendCalls = mockInvoke.mock.calls
      .filter((c) => c[0] === "ws_send")
      .map(
        (c) =>
          JSON.parse((c[1] as { message: string }).message) as {
            type: string;
            payload: { last_seq: number };
          },
      );
    const auth = sendCalls.find((m) => m.type === "auth");
    expect(auth?.payload.last_seq).toBe(0);
  });

  it("keeps the new attempt proxyOpen when an immediate wake kick races stale disconnectProxy", async () => {
    await connectAndAuth(client);
    mockInvoke.mockClear();

    let finishStaleDisconnect!: () => void;
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "ws_disconnect"
        ? new Promise<void>((resolve) => {
            finishStaleDisconnect = resolve;
          })
        : Promise.resolve(undefined),
    );

    await vi.advanceTimersByTimeAsync(60_100);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);

    // Immediate wake signal dials a fresh attempt while stale ws_disconnect is still pending.
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10);
    expect(wsConnectCalls()).toHaveLength(1);
    emitTauriEvent("ws-state", "open");
    await vi.advanceTimersByTimeAsync(10);

    // Resolving the earlier disconnectProxy must NOT clobber the live socket's proxyOpen.
    finishStaleDisconnect();
    await vi.advanceTimersByTimeAsync(10);
    emitAuthOk();

    mockInvoke.mockClear();
    client.send({
      type: "chat_send",
      payload: { channel_id: 1, content: "live", reply_to: null, attachments: [] },
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(mockInvoke).toHaveBeenCalledWith("ws_send", expect.anything());
  });
});

describe("liveness redial keeps the session", () => {
  let client: ReturnType<typeof createWsClient>;
  const disconnects: Array<SocketDisconnectOptions | undefined> = [];
  useWsClientFixture((created) => {
    client = created;
  });

  it("closes the stalled transport as a redial, and an intentional disconnect as final", async () => {
    // A client of its own, whose transport records how it is closed.
    const real = desktop.socket.create.bind(desktop.socket);
    const spy = vi.spyOn(desktop.socket, "create").mockImplementation(() => {
      const transport = real();
      const disconnect = transport.disconnect.bind(transport);
      transport.disconnect = (options?: SocketDisconnectOptions) => {
        disconnects.push(options);
        return disconnect(options);
      };
      return transport;
    });
    client.disconnect();
    const own = createWsClient();
    spy.mockRestore();

    await connectAndAuth(own);
    disconnects.length = 0;
    await vi.advanceTimersByTimeAsync(61_000);
    expectConsole("warn", /\[ws\] No inbound frame within the liveness deadline/);
    expect(disconnects).toEqual([{ redial: true }]);

    own.disconnect();
    expect(disconnects.at(-1)).toBeUndefined();
    expect(disconnects).toHaveLength(2);
  });
});
