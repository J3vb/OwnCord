// N-1 COMPATIBILITY, EPOCH BOUNDARY. Not part of the normal client suite: the
// `.compat.ts` suffix is outside vitest.config.ts's include globs on purpose.
// When protocol_epoch moves past the previous release's, scripts/ci/protocol-n1-compat.mjs
// copies this file into THAT release's checkout as
// Client/tests/unit/n1-epoch-refusal.test.ts and runs it there, so every import
// below resolves against the OLD client.
//
// The new server refuses the old client at the handshake. This proves, with the
// old client's own code and the refusal frame today's server records, that the
// old client ends on the update screen and not in a reconnect loop:
//   - the auth frame it sends carries the epoch the refusal names;
//   - the refusal stops its socket and nothing reconnects;
//   - the dispatcher handler marks the host "update required" with both epochs
//     and keeps the stored sign-in for after the update;
//   - the connect page's notice offers to update this client.
//
// Only APIs present in the old tree may be used here (v2.12.0 has all of them).

import { describe, it, expect, vi } from "vitest";

import * as wsMocks from "../unit/helpers/ws-mocks";

vi.mock("@tauri-apps/api/core", () => wsMocks.tauriCoreMock());
vi.mock("@tauri-apps/api/event", () => wsMocks.tauriEventMock());

const hoisted = vi.hoisted(() => ({
  deleteCredential: vi.fn(async () => true),
  unregisterPush: vi.fn(),
}));
vi.mock("../../src/features/push/pushInstance", () => ({
  unregisterPushForHost: hoisted.unregisterPush,
}));
vi.mock("../../src/features/connection/credentials", () => ({
  deleteCredential: hoisted.deleteCredential,
}));

import { emitTauriEvent, mockInvoke } from "../unit/helpers/ws-mocks";
import { createWsClient } from "../../src/lib/ws";
import { handleAuthError } from "../../src/features/connection/wsHandlers";
import { createIncompatibleNotice } from "../../src/features/connection/IncompatibleNotice";
import { uiStore } from "../../src/stores/ui.store";
import { PROTOCOL_EPOCH } from "../../src/lib/protocolTypes";
import { expectConsole } from "../helpers/console";
import { useWsClientFixture } from "../helpers/wsClientFixture";
import { lastAuthPayload, openSocket, wsConnectCalls } from "../helpers/wsSuiteHarness";

interface RefusalFrame {
  readonly type: "auth_error";
  readonly payload: {
    readonly message: string;
    readonly code: "protocol_epoch_unsupported";
    readonly client_epoch: number;
    readonly server_epoch: number;
    readonly min_epoch: number;
  };
}

const RAW = process.env["N1_EPOCH_REFUSAL_FRAME"];
if (RAW === undefined || RAW === "") {
  throw new Error(
    "N1_EPOCH_REFUSAL_FRAME is not set; run this through scripts/ci/protocol-n1-compat.mjs",
  );
}
const refusal = JSON.parse(RAW) as RefusalFrame;
const HOST = "chat.example";

describe("previous release meets a server on a newer protocol epoch", () => {
  let client: ReturnType<typeof createWsClient>;
  useWsClientFixture((created) => {
    client = created;
  });

  it("speaks the epoch the refusal names", async () => {
    expect(PROTOCOL_EPOCH).toBe(refusal.payload.client_epoch);
    expect(refusal.payload.server_epoch).toBeGreaterThan(PROTOCOL_EPOCH);
    await openSocket(client, { host: HOST, token: "t" });
    expect(lastAuthPayload()["epoch"]).toBe(refusal.payload.client_epoch);
  });

  it("stops on the refusal and never reconnects", async () => {
    await openSocket(client, { host: HOST, token: "t" });
    const seen: unknown[] = [];
    client.on("auth_error", (p) => seen.push(p));

    emitTauriEvent("ws-message", JSON.stringify(refusal));
    expectConsole("error", /Authentication failed/);

    expect(seen).toEqual([refusal.payload]);
    expect(client.getState()).toBe("disconnected");
    mockInvoke.mockClear();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(wsConnectCalls()).toHaveLength(0);
  });

  it("marks the host as needing a client update and keeps the sign-in", async () => {
    const api = { getConfig: () => ({ host: HOST, token: "t" }) };
    handleAuthError(api as never, refusal.payload);
    expectConsole("error", /Auth failed/);
    await Promise.resolve();

    expect(uiStore.getState().updateRequiredHost).toEqual({
      host: HOST,
      serverEpoch: refusal.payload.server_epoch,
      clientEpoch: PROTOCOL_EPOCH,
    });
    expect(hoisted.deleteCredential).not.toHaveBeenCalled();
    expect(hoisted.unregisterPush).not.toHaveBeenCalled();
  });

  it("offers to update this client on the connect page", () => {
    const onUpdate = vi.fn();
    const notice = createIncompatibleNotice({ onUpdate, onLeave: vi.fn() });
    document.body.appendChild(notice.element);
    try {
      notice.show(HOST, refusal.payload.server_epoch, PROTOCOL_EPOCH);
      const update = notice.element.querySelector<HTMLButtonElement>(".incompatible-notice-update");
      expect(update).not.toBeNull();
      update!.click();
      expect(onUpdate).toHaveBeenCalledWith(HOST);
    } finally {
      notice.destroy();
      notice.element.remove();
    }
  });
});
