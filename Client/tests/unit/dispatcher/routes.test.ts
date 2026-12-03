// Features list their own events (wsRoutes in features/*/wsHandlers.ts) and
// the dispatcher subscribes them. These pin the two ways a table can go wrong:
// an event claimed twice, and listeners that outlive the connection they were
// wired for.
import { describe, expect, it, vi } from "vitest";
import * as dispatcherMocks from "../../helpers/dispatcherMocks";
import { createMockWs } from "../../helpers/dispatcherHarness";
import { featureRoutes, wireDispatcher } from "../../../src/app/dispatcher";
import { resetSafetyStore } from "../../../src/features/safety/store";
import { expectConsole } from "../../helpers/console";

vi.mock("/src/features/notifications/notifications", () => dispatcherMocks.notificationsMock());
vi.mock("../../../src/features/voice/livekitSession", () => dispatcherMocks.livekitSessionMock());
vi.mock("../../../src/features/voice/screenShare", () => dispatcherMocks.screenShareMock());
vi.mock("@lib/ui/toast", () => dispatcherMocks.toastMock());
vi.mock("../../../src/features/connection/identity", () => dispatcherMocks.identityMock());

/** Events whose handlers run in a set order across features, written out in the dispatcher. */
const orderedEvents = ["auth_ok", "ready", "error"];

function listenerCounts(mock: ReturnType<typeof createMockWs>): Map<string, number> {
  return new Map([...mock.listeners].map(([type, set]) => [type, set.size]));
}

describe("feature routes", () => {
  it("claim each event once, and never one of the ordered chains", () => {
    const types = featureRoutes.map((r) => r.type);
    expect(new Set(types).size).toBe(types.length);
    for (const type of orderedEvents) expect(types).not.toContain(type);
  });

  it("give every event exactly one listener, routed or ordered", () => {
    const mock = createMockWs();
    const cleanup = wireDispatcher(mock.ws);
    try {
      const counts = listenerCounts(mock);
      for (const type of [...featureRoutes.map((r) => r.type), ...orderedEvents]) {
        expect(counts.get(type), type).toBe(1);
      }
      expect([...counts.values()].every((n) => n === 1)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("leave nothing subscribed after cleanup, and a rewire starts from one listener each", () => {
    const mock = createMockWs();
    wireDispatcher(mock.ws)();
    expect([...mock.listeners.values()].every((set) => set.size === 0)).toBe(true);

    const cleanup = wireDispatcher(mock.ws);
    for (const r of featureRoutes) expect(mock.listeners.get(r.type)?.size, r.type).toBe(1);
    cleanup();
    expect([...mock.listeners.values()].every((set) => set.size === 0)).toBe(true);
  });

  // A lift arrives while the read the timeout started is still in flight: the
  // lift's re-read must not take that older answer.
  it("forget the shared reads before a routed or ordered handler reads again", () => {
    const mock = createMockWs();
    const calls: string[] = [];
    const cleanup = wireDispatcher(mock.ws, {
      listBlocks: () => Promise.resolve({ blocked_user_ids: [] }),
      forgetSharedReads: () => calls.push("forget"),
      getOwnModeration: () => {
        calls.push("read");
        return Promise.resolve([]);
      },
    });
    try {
      mock.dispatch("mod_action", { kind: "timeout", id: 1, reason: "", expires_at: null });
      expect(calls).toEqual(["forget", "read"]);
      mock.dispatch("error", { code: "TIMED_OUT", message: "" });
      expectConsole("error", /\[dispatcher\] Server error/);
      expect(calls).toEqual(["forget", "read", "forget", "read"]);
    } finally {
      cleanup();
      resetSafetyStore();
    }
  });
});
