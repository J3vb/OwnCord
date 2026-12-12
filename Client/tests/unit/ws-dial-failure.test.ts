import { describe, it, expect, vi, afterEach } from "vitest";

import * as wsMocks from "./helpers/ws-mocks";

vi.mock("@tauri-apps/api/core", () => wsMocks.tauriCoreMock());
vi.mock("@tauri-apps/api/event", () => wsMocks.tauriEventMock());

import { emitTauriEvent } from "./helpers/ws-mocks";
import { createWsClient } from "../../src/lib/ws";
import { desktop } from "../../src/platform/desktop";
import { attachRecorder } from "../../src/lib/diagnostics/eventSink";
import { expectConsole } from "../helpers/console";
import { useWsClientFixture } from "../helpers/wsClientFixture";
import { emitAuthOk, trackStates } from "../helpers/wsSuiteHarness";

type Seen = { code: string; fields: Readonly<Record<string, unknown>> };

const CFG = { host: "chat.example.org", token: "t" };

interface HeldDials {
  readonly client: ReturnType<typeof createWsClient>;
  /** Rejects the n-th transport.connect() call (0-based). */
  fail(n: number): void;
  /** Lets the n-th transport.connect() call (0-based) dial for real. */
  succeed(n: number): void;
}

// A client whose transport.connect() calls stay pending until the test settles
// them, so a dial can fail after the attempt that started it was superseded.
function clientWithHeldDials(): HeldDials {
  const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  const real = desktop.socket.create.bind(desktop.socket);
  const spy = vi.spyOn(desktop.socket, "create").mockImplementation(() => {
    const transport = real();
    const connect = transport.connect.bind(transport);
    transport.connect = (options) =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve: () => void connect(options).then(resolve, reject), reject });
      });
    return transport;
  });
  const client = createWsClient();
  spy.mockRestore();
  return {
    client,
    fail: (n) => pending[n]!.reject(new Error("no native host")),
    succeed: (n) => pending[n]!.resolve(),
  };
}

describe("a failed dial", () => {
  let fixtureClient: ReturnType<typeof createWsClient>;
  useWsClientFixture((created) => {
    fixtureClient = created;
  });

  let own: ReturnType<typeof createWsClient> | null = null;
  let detach: (() => void) | null = null;
  afterEach(() => {
    own?.disconnect();
    own = null;
    detach?.();
    detach = null;
  });

  function setup(): HeldDials & { seen: Seen[] } {
    fixtureClient.disconnect();
    const held = clientWithHeldDials();
    own = held.client;
    const seen: Seen[] = [];
    detach = attachRecorder((code, fields) => seen.push({ code, fields }));
    return { ...held, seen };
  }

  it("of the live attempt leaves the client disconnected", async () => {
    const { client, fail, seen } = setup();
    const states = trackStates(client);

    void client.connect(CFG);
    await vi.advanceTimersByTimeAsync(10);
    fail(0);
    await vi.advanceTimersByTimeAsync(10);

    expectConsole("error", /Tauri APIs not available, cannot connect WebSocket/);
    expect(states).toEqual(["connecting", "disconnected"]);
    expect(client.getState()).toBe("disconnected");
    expect(seen.some((e) => e.code === "ws.stale_event")).toBe(false);
  });

  it("after disconnect() is recorded as stale and changes nothing", async () => {
    const { client, fail, seen } = setup();

    void client.connect(CFG);
    await vi.advanceTimersByTimeAsync(10);
    client.disconnect();
    const states = trackStates(client);
    const gen = seen.find((e) => e.code === "ws.connecting")!.fields.generation as number;

    fail(0);
    await vi.advanceTimersByTimeAsync(10);

    expect(states).toEqual([]);
    const stale = seen.filter((e) => e.code === "ws.stale_event");
    expect(stale).toHaveLength(1);
    expect(stale[0]!.fields).toEqual({ generation: gen, live_generation: gen + 1 });
  });

  it("of a superseded attempt leaves the newer attempt to finish", async () => {
    const { client, fail, succeed, seen } = setup();
    const states = trackStates(client);

    void client.connect(CFG);
    await vi.advanceTimersByTimeAsync(10);
    void client.connect(CFG);
    await vi.advanceTimersByTimeAsync(10);

    fail(0);
    await vi.advanceTimersByTimeAsync(10);

    expect(states).not.toContain("disconnected");
    expect(client.getState()).toBe("connecting");
    expect(seen.filter((e) => e.code === "ws.stale_event")).toHaveLength(1);

    // The newer attempt's socket opens and signs in as usual.
    succeed(1);
    await vi.advanceTimersByTimeAsync(10);
    emitTauriEvent("ws-state", "open");
    emitAuthOk();
    await vi.advanceTimersByTimeAsync(10);
    expect(client.getState()).toBe("connected");
    expect(states).not.toContain("disconnected");
  });
});
