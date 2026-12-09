/**
 * The sidebar pins store and its dispatcher door: ready replaces, an update
 * applies only when its revision is not older than the one held, a session
 * reset clears it, and a pin command with no live socket says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wireDispatcher } from "../../src/app/dispatcher";
import { createMockWsClient } from "../helpers/mock-ws";
import { resetChannelsStore } from "../../src/stores/channels.store";
import {
  applyReadySidebarPins,
  applySidebarPins,
  isPinned,
  pinnedIds,
  resetSidebarPins,
  setSidebarPin,
  setSidebarPinSender,
  sidebarPinsStore,
  sidebarPinsSupported,
} from "../../src/stores/sidebarPins.store";
import { uiStore } from "../../src/stores/ui.store";
import { showToast } from "@lib/ui/toast";
import type { ReadyPayload } from "../../src/lib/types";

vi.mock("@lib/ui/toast", () => ({ showToast: vi.fn() }));

beforeEach(() => resetSidebarPins());
afterEach(() => {
  resetSidebarPins();
  setSidebarPinSender(null);
  vi.mocked(showToast).mockClear();
});

describe("sidebar pins store", () => {
  it("replaces with a newer or equal revision and keeps pin order", () => {
    applyReadySidebarPins({ channel_ids: [5], rev: 3 }, true);
    applySidebarPins([5, 2], 4);
    expect(pinnedIds()).toEqual([5, 2]);
    applySidebarPins([2], 4);
    expect(pinnedIds()).toEqual([2]);
    expect(isPinned(2)).toBe(true);
    expect(isPinned(5)).toBe(false);
  });

  it("an out-of-order sidebar_pins_update with a lower rev does not undo a newer list", () => {
    applyReadySidebarPins({ channel_ids: [], rev: 1 }, true);
    applySidebarPins([7, 8], 5);
    applySidebarPins([7], 4);
    expect(pinnedIds()).toEqual([7, 8]);
    expect(sidebarPinsStore.getState().rev).toBe(5);
  });

  it("ready always replaces, even with a lower rev, and restarts the revision", () => {
    applySidebarPins([1, 2, 3], 40);
    applyReadySidebarPins({ channel_ids: [9], rev: 2 }, true);
    expect(sidebarPinsStore.getState()).toMatchObject({ ids: [9], rev: 2, supported: true });
    applySidebarPins([9, 4], 3);
    expect(pinnedIds()).toEqual([9, 4]);
  });

  it("a ready without the capability turns pins off and empties the list", () => {
    applyReadySidebarPins({ channel_ids: [1], rev: 1 }, true);
    expect(sidebarPinsSupported()).toBe(true);
    applyReadySidebarPins(undefined, false);
    expect(sidebarPinsSupported()).toBe(false);
    expect(pinnedIds()).toEqual([]);
  });

  it("a ready that leaves the pins out (the server could not read them) keeps the list held", () => {
    applyReadySidebarPins({ channel_ids: [4, 1], rev: 6 }, true);
    applyReadySidebarPins(undefined, true);
    expect(sidebarPinsStore.getState()).toMatchObject({ ids: [4, 1], rev: 6, supported: true });
  });

  it("a session reset clears it", () => {
    applyReadySidebarPins({ channel_ids: [1], rev: 6 }, true);
    resetSidebarPins();
    expect(sidebarPinsStore.getState()).toEqual({ ids: [], rev: 0, supported: false });
  });

  it("sends the command when connected and toasts when there is no socket", () => {
    const sender = vi.fn();
    setSidebarPin(3, true);
    expect(showToast).toHaveBeenCalledTimes(1);
    setSidebarPinSender(sender);
    uiStore.setState((s) => ({ ...s, connectionStatus: "connected" }));
    setSidebarPin(3, true);
    expect(sender).toHaveBeenCalledWith(3, true);
    uiStore.setState((s) => ({ ...s, connectionStatus: "disconnected" }));
    setSidebarPin(3, false);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(2);
  });
});

describe("sidebar pins through the dispatcher", () => {
  let mock: ReturnType<typeof createMockWsClient>;
  let cleanup: () => void;
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    mock = createMockWsClient();
    cleanup = wireDispatcher(mock, { listBlocks: vi.fn(async () => ({ blocked: [] })) } as never);
  });
  afterEach(() => {
    cleanup();
    resetChannelsStore();
    vi.restoreAllMocks();
  });

  const ready = (over: Partial<ReadyPayload> = {}): ReadyPayload => ({
    capabilities: { sidebar_pins: true },
    channels: [],
    members: [],
    voice_states: [],
    roles: [],
    dm_channels: [],
    sidebar_pins: { channel_ids: [4, 2], rev: 7 },
    ...over,
  });

  it("ready fills the list, updates apply, a stale update is ignored", async () => {
    mock.simulateMessage("ready", ready());
    await flush();
    expect(pinnedIds()).toEqual([4, 2]);
    expect(sidebarPinsSupported()).toBe(true);
    mock.simulateMessage("sidebar_pins_update", { channel_ids: [4, 2, 9], rev: 8 });
    mock.simulateMessage("sidebar_pins_update", { channel_ids: [4], rev: 6 });
    await flush();
    expect(pinnedIds()).toEqual([4, 2, 9]);
  });

  it("sidebar_pin_ok applies its list through the same rev check", async () => {
    mock.simulateMessage("ready", ready());
    await flush();
    mock.simulateMessage("sidebar_pin_ok", {
      channel_id: 9,
      pinned: true,
      channel_ids: [4, 2, 9],
      rev: 8,
    });
    await flush();
    expect(pinnedIds()).toEqual([4, 2, 9]);
    mock.simulateMessage("sidebar_pin_ok", {
      channel_id: 4,
      pinned: false,
      channel_ids: [2, 9],
      rev: 5,
    });
    await flush();
    expect(pinnedIds()).toEqual([4, 2, 9]);
  });

  it("a ready from an older server (no capability) leaves pins off", async () => {
    const { sidebar_pins: _omit, ...older } = ready({ capabilities: {} });
    mock.simulateMessage("ready", older);
    await flush();
    expect(sidebarPinsSupported()).toBe(false);
    expect(pinnedIds()).toEqual([]);
  });
});
