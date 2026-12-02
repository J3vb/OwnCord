import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  automaticWorkHeldMs,
  configureGatewayProbe,
  GATEWAY_PROBE_GAPS_MS,
  holdAutomaticWork,
  isGatewayBlocked,
  isWebPageContentType,
  onGatewayBlockChange,
  reportGatewayPage,
  reportServerAnswered,
  whenGatewayClear,
} from "../../src/lib/net/gatewayBlock";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  runSessionResets("user");
  configureGatewayProbe(null);
  vi.useRealTimers();
});

describe("gateway block state", () => {
  it("starts once and tells listeners", () => {
    configureGatewayProbe(() => Promise.resolve(false));
    const listener = vi.fn();
    onGatewayBlockChange(listener);
    expect(isGatewayBlocked()).toBe(false);
    reportGatewayPage();
    reportGatewayPage();
    expect(isGatewayBlocked()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(true);
  });

  it("probes at growing gaps and caps at five minutes", async () => {
    const probe = vi.fn(() => Promise.resolve(false));
    configureGatewayProbe(probe);
    reportGatewayPage();
    const seen: number[] = [];
    for (const gap of [...GATEWAY_PROBE_GAPS_MS, 300_000]) {
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(probe).toHaveBeenCalledTimes(seen.length);
      await vi.advanceTimersByTimeAsync(1);
      seen.push(gap);
      expect(probe).toHaveBeenCalledTimes(seen.length);
    }
    expect(GATEWAY_PROBE_GAPS_MS).toEqual([15_000, 30_000, 60_000, 120_000, 300_000]);
    expect(isGatewayBlocked()).toBe(true);
  });

  it("clears on a JSON answer, notifies and releases waiting work", async () => {
    let reached = false;
    configureGatewayProbe(() => Promise.resolve(reached));
    reportGatewayPage();
    const listener = vi.fn();
    onGatewayBlockChange(listener);
    const waiting = vi.fn();
    void whenGatewayClear().then(waiting);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(isGatewayBlocked()).toBe(true);
    expect(waiting).not.toHaveBeenCalled();
    reached = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(isGatewayBlocked()).toBe(false);
    expect(listener).toHaveBeenLastCalledWith(false);
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it("treats a probe that throws as a failed probe", async () => {
    const probe = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(true);
    configureGatewayProbe(probe);
    reportGatewayPage();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(isGatewayBlocked()).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(isGatewayBlocked()).toBe(false);
  });

  it("a session end clears the state and cancels the probe", async () => {
    const probe = vi.fn(() => Promise.resolve(false));
    configureGatewayProbe(probe);
    reportGatewayPage();
    const listener = vi.fn();
    onGatewayBlockChange(listener);
    const waiting = vi.fn();
    void whenGatewayClear().then(waiting);
    runSessionResets("server_switch");
    expect(isGatewayBlocked()).toBe(false);
    expect(listener).toHaveBeenCalledWith(false);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(probe).not.toHaveBeenCalled();
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it("a wait rejects with AbortError when its signal aborts first", async () => {
    configureGatewayProbe(() => Promise.resolve(false));
    reportGatewayPage();
    const ctl = new AbortController();
    const waiting = whenGatewayClear(ctl.signal);
    ctl.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(whenGatewayClear(ctl.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("stops telling a listener whose signal aborted", () => {
    configureGatewayProbe(() => Promise.resolve(false));
    const ctl = new AbortController();
    const listener = vi.fn();
    onGatewayBlockChange(listener, ctl.signal);
    ctl.abort();
    reportGatewayPage();
    expect(listener).not.toHaveBeenCalled();
  });

  it("holds automatic work for a Retry-After and forgets it on a session end", () => {
    holdAutomaticWork(7000);
    expect(automaticWorkHeldMs()).toBe(7000);
    vi.advanceTimersByTime(3000);
    expect(automaticWorkHeldMs()).toBe(4000);
    runSessionResets("user");
    expect(automaticWorkHeldMs()).toBe(0);
  });

  it("holds automatic work at most five minutes, whatever Retry-After says", () => {
    holdAutomaticWork(3_600_000);
    expect(automaticWorkHeldMs()).toBe(300_000);
  });

  it("a JSON answer from the server clears the block at once", () => {
    configureGatewayProbe(() => Promise.resolve(false));
    reportGatewayPage();
    reportServerAnswered();
    expect(isGatewayBlocked()).toBe(false);
  });

  it("recognises a web page by its Content-Type", () => {
    expect(isWebPageContentType("text/html; charset=utf-8")).toBe(true);
    expect(isWebPageContentType("TEXT/HTML")).toBe(true);
    expect(isWebPageContentType("application/json")).toBe(false);
    expect(isWebPageContentType(null)).toBe(false);
  });
});
