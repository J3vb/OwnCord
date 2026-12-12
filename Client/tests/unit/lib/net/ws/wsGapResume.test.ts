import { describe, it, expect, vi } from "vitest";

import type { SocketConnection } from "../../../../../src/platform/contracts/socket";
import type { WsClientConfig } from "../../../../../src/lib/wsConfig";
import { armGapResume } from "../../../../../src/lib/net/ws/wsGapResume";
import { createWsState, type WsState } from "../../../../../src/lib/net/ws/wsState";

// The resume timer is driven by hand here, so these cases look at the timer's
// own checks when it fires, apart from the callers that also cancel it.
interface ManualClock {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
  fireAll(): void;
  pending(): number;
}

function manualClock(): ManualClock {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    setTimeout(callback) {
      const id = next++;
      timers.set(id, callback);
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(timer) {
      timers.delete(timer as unknown as number);
    },
    fireAll() {
      const due = [...timers.values()];
      timers.clear();
      for (const fn of due) fn();
    },
    pending: () => timers.size,
  };
}

function fakeTransport(): SocketConnection & { disconnect: ReturnType<typeof vi.fn> } {
  return {
    connect: vi.fn(() => Promise.resolve()),
    disconnect: vi.fn(() => Promise.resolve()),
    send: vi.fn(() => Promise.resolve()),
    acceptCertificate: vi.fn(() => Promise.resolve()),
    onStateChange: vi.fn(() => () => {}),
    onMessage: vi.fn(() => () => {}),
    onCertFirstUse: vi.fn(() => () => {}),
    onCertMismatch: vi.fn(() => () => {}),
    startCertListener: vi.fn(() => Promise.resolve()),
  };
}

const CONFIG: WsClientConfig = { host: "localhost:8443", token: "t" };

function liveSocket() {
  const clock = manualClock();
  const transport = fakeTransport();
  const dial = vi.fn((_cfg: WsClientConfig) => Promise.resolve());
  const s: WsState = createWsState(transport, () => 0, clock, dial);
  s.config = CONFIG;
  s.state = "connected";
  s.proxyOpen = true;
  s.socketId = 7;
  return { s, clock, transport, dial };
}

function expectUntouched(
  s: WsState,
  transport: ReturnType<typeof fakeTransport>,
  dial: ReturnType<typeof vi.fn>,
): void {
  expect(dial).not.toHaveBeenCalled();
  expect(transport.disconnect).not.toHaveBeenCalled();
  expect(s.state).toBe("connected");
  expect(s.proxyOpen).toBe(true);
  expect(s.gapStreak).toBe(0);
}

describe("gap resume timer", () => {
  it("tears down and redials the socket that armed it", () => {
    const { s, clock, transport, dial } = liveSocket();
    armGapResume(s, {});
    expect(clock.pending()).toBe(1);

    clock.fireAll();

    expect(s.gapResumeTimer).toBeNull();
    expect(transport.disconnect).toHaveBeenCalledWith({ redial: true });
    expect(dial).toHaveBeenCalledWith(CONFIG);
    expect(s.state).toBe("reconnecting");
    expect(s.proxyOpen).toBe(false);
    expect(s.gapStreak).toBe(1);
  });

  it("arms one timer per socket however many gaps arrive", () => {
    const { s, clock } = liveSocket();
    armGapResume(s, {});
    armGapResume(s, {});
    expect(clock.pending()).toBe(1);
  });

  it("does nothing when a newer socket opened before it fired", () => {
    const { s, clock, transport, dial } = liveSocket();
    armGapResume(s, {});
    s.socketId = 8;

    clock.fireAll();

    expect(s.gapResumeTimer).toBeNull();
    expectUntouched(s, transport, dial);
  });

  it.each([
    ["the close was intentional", (s: WsState) => (s.intentionalClose = true)],
    ["a certificate block is up", (s: WsState) => (s.certMismatchBlock = true)],
    ["the config is gone", (s: WsState) => (s.config = null)],
  ])("does nothing when %s", (_label, change) => {
    const { s, clock, transport, dial } = liveSocket();
    armGapResume(s, {});
    change(s);

    clock.fireAll();

    expectUntouched(s, transport, dial);
  });

  it.each([
    ["the socket is no longer connected", (s: WsState) => (s.state = "authenticating")],
    ["the proxy already closed", (s: WsState) => (s.proxyOpen = false)],
  ])("does nothing when %s", (_label, change) => {
    const { s, clock, transport, dial } = liveSocket();
    armGapResume(s, {});
    change(s);

    clock.fireAll();

    expect(dial).not.toHaveBeenCalled();
    expect(transport.disconnect).not.toHaveBeenCalled();
    expect(s.gapStreak).toBe(0);
  });
});
