import { describe, expect, it } from "vitest";
import {
  describeStall,
  installStallTrace,
  STALL_LINES_PER_MINUTE,
  STALL_MIN_MS,
  type StallFrame,
} from "./stallTrace";

type Callback = (list: { getEntries(): readonly unknown[] }) => void;

function fakeObserver(): {
  Observer: new (cb: Callback) => { observe(o: { type: string }): void; disconnect(): void };
  emit(entries: readonly unknown[]): void;
  observed: string[];
  disconnected: () => boolean;
} {
  let callback: Callback | null = null;
  const observed: string[] = [];
  let disconnected = false;
  class Observer {
    constructor(cb: Callback) {
      callback = cb;
    }
    observe(o: { type: string }): void {
      observed.push(o.type);
    }
    disconnect(): void {
      disconnected = true;
    }
  }
  return {
    Observer,
    emit: (entries) => callback?.({ getEntries: () => entries }),
    observed,
    disconnected: () => disconnected,
  };
}

const frame = (duration: number, extra: Partial<StallFrame> = {}): StallFrame => ({
  startTime: 100,
  duration,
  ...extra,
});

describe("describeStall", () => {
  it("splits a stall into script, render and other time and keeps the top scripts", () => {
    const fields = describeStall({
      startTime: 1000,
      duration: 15_000,
      blockingDuration: 14_950,
      renderStart: 15_000,
      scripts: [
        {
          duration: 200,
          invokerType: "event-listener",
          invoker: "BUTTON.onclick",
          sourceFunctionName: "a",
          sourceURL: "http://tauri.localhost/assets/index-1.js",
        },
        {
          duration: 9000,
          invokerType: "user-callback",
          invoker: "MessagePort.onmessage",
          sourceFunctionName: "paint",
          sourceURL: "http://tauri.localhost/assets/voice-2.js?v=3",
        },
        {
          duration: 50,
          invokerType: "user-callback",
          invoker: "setTimeout",
          sourceFunctionName: "c",
          sourceURL: "",
        },
        {
          duration: 700,
          invokerType: "classic-script",
          invoker: "https://host.example/a/b/boot.js",
          sourceFunctionName: "",
          sourceURL: "https://host.example/a/b/boot.js",
        },
      ],
    });
    expect(fields).toEqual({
      ms: 15_000,
      blockingMs: 14_950,
      scriptMs: 9950,
      renderMs: 1000,
      otherMs: 4050,
      scripts: [
        {
          ms: 9000,
          by: "user-callback",
          invoker: "MessagePort.onmessage",
          fn: "paint",
          file: "voice-2.js",
        },
        { ms: 700, by: "classic-script", invoker: "boot.js", fn: "", file: "boot.js" },
        { ms: 200, by: "event-listener", invoker: "BUTTON.onclick", fn: "a", file: "index-1.js" },
      ],
    });
  });

  it("reports a stall with no scripts and no render step as all other time", () => {
    expect(describeStall(frame(8000))).toEqual({
      ms: 8000,
      blockingMs: 8000,
      scriptMs: 0,
      renderMs: 0,
      otherMs: 8000,
      scripts: [],
    });
  });
});

describe("installStallTrace", () => {
  it("does nothing on a webview without long animation frame reports", () => {
    const fake = fakeObserver();
    const lines: unknown[] = [];
    const stop = installStallTrace({
      Observer: fake.Observer,
      supportedTypes: ["longtask"],
      warn: (_m, d) => lines.push(d),
    });
    expect(fake.observed).toEqual([]);
    stop();
    expect(fake.disconnected()).toBe(false);
  });

  it("never throws when the observer refuses to start", () => {
    class Broken {
      observe(): void {
        throw new Error("unsupported");
      }
      disconnect(): void {}
    }
    const stop = installStallTrace({ Observer: Broken, supportedTypes: ["long-animation-frame"] });
    expect(() => stop()).not.toThrow();
  });

  it("logs stalls of a second or more only, and stops on demand", () => {
    const fake = fakeObserver();
    const lines: unknown[] = [];
    const stop = installStallTrace({
      Observer: fake.Observer,
      supportedTypes: ["long-animation-frame"],
      now: () => 0,
      warn: (_m, d) => lines.push(d),
    });
    expect(fake.observed).toEqual(["long-animation-frame"]);
    fake.emit([frame(STALL_MIN_MS - 1), frame(STALL_MIN_MS), { duration: 5000 }, null]);
    expect(lines).toHaveLength(1);
    stop();
    expect(fake.disconnected()).toBe(true);
  });

  it("caps lines per minute and counts the stalls left out", () => {
    const fake = fakeObserver();
    const lines: Record<string, unknown>[] = [];
    let clock = 0;
    installStallTrace({
      Observer: fake.Observer,
      supportedTypes: ["long-animation-frame"],
      now: () => clock,
      warn: (_m, d) => lines.push(d as Record<string, unknown>),
    });
    fake.emit(Array.from({ length: STALL_LINES_PER_MINUTE + 3 }, () => frame(2000)));
    expect(lines).toHaveLength(STALL_LINES_PER_MINUTE);
    expect(lines.some((l) => "droppedBefore" in l)).toBe(false);

    clock = 60_000;
    fake.emit([frame(2000), frame(2000)]);
    expect(lines).toHaveLength(STALL_LINES_PER_MINUTE + 2);
    expect(lines[STALL_LINES_PER_MINUTE]?.["droppedBefore"]).toBe(3);
    expect(lines[STALL_LINES_PER_MINUTE + 1]).not.toHaveProperty("droppedBefore");
  });
});
