// The diagnostics read the app's clients when a check runs, not at boot: main.ts
// hands them over without loading the diagnostics. Its own file, so no clients
// have been handed over when the first test runs.
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@lib/api";
import type { WsClient } from "@lib/ws";
import { SessionScope } from "@lib/net/sessionScope";
import { setDiagnosticsClients } from "../../src/features/connection/diagnosticsClients";
import {
  getConnectionDiagnosticsSessionSignal,
  runConnectionDiagnostics,
} from "../../src/features/connection/connectionDiagnostics";

vi.mock("../../src/features/voice/livekitSession", () => ({ getRoomForStats: () => null }));

function clients(scope: SessionScope): { api: ApiClient; ws: WsClient; health: () => unknown } {
  const health = vi.fn().mockResolvedValue({});
  const api = {
    getSession: () => scope,
    getConfig: () => ({ host: "server.test", token: "[redacted]" }),
    getHealth: health,
    getMe: vi.fn().mockResolvedValue({ id: 1 }),
  } as unknown as ApiClient;
  const ws = { ping: vi.fn().mockResolvedValue(undefined) } as unknown as WsClient;
  return { api, ws, health };
}

describe("connection diagnostics clients", () => {
  it("refuses a check until the clients are handed over, then uses the latest ones", async () => {
    const signal = new AbortController().signal;
    expect(getConnectionDiagnosticsSessionSignal()).toBeUndefined();
    await expect(runConnectionDiagnostics(() => {}, signal, false)).rejects.toThrow(
      "not available yet",
    );

    const first = new SessionScope({ host: "server.test", generation: 1 });
    const a = clients(first);
    setDiagnosticsClients(a.api, a.ws);
    expect(getConnectionDiagnosticsSessionSignal()).toBe(first.signal);
    await runConnectionDiagnostics(() => {}, signal, false);
    expect(a.health).toHaveBeenCalledOnce();

    const second = new SessionScope({ host: "server.test", generation: 2 });
    const b = clients(second);
    setDiagnosticsClients(b.api, b.ws);
    expect(getConnectionDiagnosticsSessionSignal()).toBe(second.signal);
    await runConnectionDiagnostics(() => {}, signal, false);
    expect(b.health).toHaveBeenCalledOnce();
    expect(a.health).toHaveBeenCalledOnce();
    first.dispose();
    second.dispose();
  });
});
