import { afterEach, describe, expect, it, vi } from "vitest";
import { expectConsole } from "../../../tests/helpers/console";
import { Track, type LocalTrackPublication } from "livekit-client";
import {
  keepStereo,
  readingOfFmtp,
  STEREO_CHECK_MS,
  STEREO_CHECKS,
  STEREO_RENEGOTIATIONS,
  STEREO_WAIT_CHECKS,
  watchStereo,
  type StereoReading,
  type StereoRoom,
} from "./stereoWatch";

/** Run the watch over scripted readings; a reading past the script is stereo.
 *  Returns the outcome, the time waited and, per reading taken, how many
 *  negotiations had been asked for before it. */
async function run(script: StereoReading[]) {
  const queue = [...script];
  let asked = 0;
  let elapsed = 0;
  const seen: number[] = [];
  const outcome = await keepStereo(
    () => {
      seen.push(asked);
      return Promise.resolve(queue.shift() ?? "stereo");
    },
    () => {
      asked++;
    },
    (ms) => {
      elapsed += ms;
      return Promise.resolve();
    },
  );
  return { outcome, seen, elapsed };
}

describe("readingOfFmtp", () => {
  it("reads stereo only with a whole stereo=1", () => {
    expect(readingOfFmtp("minptime=10;stereo=1;useinbandfec=1")).toBe("stereo");
    expect(readingOfFmtp("minptime=10; stereo=1")).toBe("stereo");
    expect(readingOfFmtp("minptime=10;useinbandfec=1")).toBe("mono");
    expect(readingOfFmtp("sprop-stereo=1")).toBe("mono");
    expect(readingOfFmtp("stereo=0")).toBe("mono");
  });
});

describe("keepStereo", () => {
  it("asks for nothing on a stereo publish", async () => {
    const { outcome, seen } = await run(["not-yet"]);
    expect(outcome).toEqual({ last: "stereo", renegotiations: 0 });
    // The reading before the codec showed does not count.
    expect(seen).toHaveLength(STEREO_CHECKS + 1);
  });

  it("renegotiates a mono answer and leaves it to settle", async () => {
    const { outcome, seen } = await run(["stereo", "mono"]);
    expect(outcome).toEqual({ last: "stereo", renegotiations: 1 });
    expect(seen.slice(0, 3)).toEqual([0, 0, 1]);
    expect(seen).toHaveLength(STEREO_CHECKS - 2);
  });

  it("gives a server that never sends stereo three tries and no loop", async () => {
    const { outcome, seen } = await run(Array<StereoReading>(20).fill("mono"));
    expect(outcome).toEqual({ last: "mono", renegotiations: STEREO_RENEGOTIATIONS });
    expect(seen.length).toBeLessThanOrEqual(STEREO_CHECKS);
  });

  it("ends at once when the track is unpublished", async () => {
    const { outcome, seen } = await run(["mono", "gone"]);
    expect(outcome).toEqual({ last: "gone", renegotiations: 1 });
    expect(seen).toHaveLength(2);
  });

  it("ends within its window", async () => {
    const { elapsed } = await run([]);
    expect(elapsed).toBe(STEREO_CHECK_MS * STEREO_CHECKS);
  });

  it("starts the window once the codec shows", async () => {
    const script = Array<StereoReading>(20).fill("not-yet");
    script.push("mono");
    const { outcome, seen } = await run(script);
    expect(outcome).toEqual({ last: "stereo", renegotiations: 1 });
    expect(seen).toHaveLength(20 + STEREO_CHECKS - 2);
  });

  it("ends when the codec never shows", async () => {
    const { outcome, seen, elapsed } = await run(Array<StereoReading>(100).fill("not-yet"));
    expect(outcome).toEqual({ last: "not-yet", renegotiations: 0 });
    expect(seen).toHaveLength(STEREO_WAIT_CHECKS);
    expect(elapsed).toBe(STEREO_CHECK_MS * STEREO_WAIT_CHECKS);
  });

  it("reads again after a renegotiation asked for at the last reading", async () => {
    const script = Array<StereoReading>(STEREO_CHECKS - 1).fill("stereo");
    script.push("mono");
    const { outcome, seen } = await run(script);
    expect(outcome).toEqual({ last: "stereo", renegotiations: 1 });
    expect(seen).toHaveLength(STEREO_CHECKS + 1);
    expect(seen.at(-1)).toBe(1);
  });
});

/** A room with one published audio track whose sender reads `fmtp`. */
function setup(source: Track.Source, fmtp: { line: string }) {
  const stats = new Map<string, unknown>([
    ["out", { type: "outbound-rtp", kind: "audio", codecId: "c1" }],
    [
      "c1",
      {
        type: "codec",
        mimeType: "audio/opus",
        get sdpFmtpLine() {
          return fmtp.line;
        },
      },
    ],
  ]);
  const getRTCStatsReport = vi.fn(() => Promise.resolve(stats as unknown as RTCStatsReport));
  const publication = {
    source,
    trackSid: "TR_1",
    track: { getRTCStatsReport },
  } as unknown as LocalTrackPublication;
  const negotiate = vi.fn(() => {
    fmtp.line = "minptime=10;stereo=1";
    return Promise.resolve();
  });
  const trackPublications = new Map<string, unknown>([["TR_1", publication]]);
  const room = {
    state: "connected" as string,
    localParticipant: { trackPublications, engine: { negotiate } },
  } satisfies StereoRoom & { localParticipant: { engine: unknown } };
  return { room, publication, negotiate, getRTCStatsReport, trackPublications };
}

describe("watchStereo", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renegotiates a share's mono answer back to stereo", async () => {
    vi.useFakeTimers();
    const fmtp = { line: "minptime=10;useinbandfec=1" };
    const { room, publication, negotiate } = setup(Track.Source.ScreenShareAudio, fmtp);
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * (STEREO_CHECKS + 2));
    expect(negotiate).toHaveBeenCalledTimes(1);
    expect(fmtp.line).toContain("stereo=1");
  });

  it("leaves a microphone track alone", async () => {
    vi.useFakeTimers();
    const { room, publication, getRTCStatsReport } = setup(Track.Source.Microphone, {
      line: "minptime=10",
    });
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * STEREO_WAIT_CHECKS);
    expect(getRTCStatsReport).not.toHaveBeenCalled();
  });

  it("leaves a room without a publisher engine to its own watch", async () => {
    vi.useFakeTimers();
    const { publication, getRTCStatsReport, trackPublications } = setup(
      Track.Source.ScreenShareAudio,
      { line: "minptime=10" },
    );
    watchStereo({ state: "connected", localParticipant: { trackPublications } }, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * STEREO_WAIT_CHECKS);
    expect(getRTCStatsReport).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops reading once the share is unpublished", async () => {
    vi.useFakeTimers();
    const { room, publication, getRTCStatsReport, negotiate, trackPublications } = setup(
      Track.Source.ScreenShareAudio,
      { line: "minptime=10;stereo=1" },
    );
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * 2);
    trackPublications.delete("TR_1");
    const reads = getRTCStatsReport.mock.calls.length;
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * STEREO_WAIT_CHECKS);
    expect(getRTCStatsReport.mock.calls.length).toBe(reads);
    expect(negotiate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends when the room disconnects", async () => {
    vi.useFakeTimers();
    const { room, publication, getRTCStatsReport, negotiate } = setup(
      Track.Source.ScreenShareAudio,
      { line: "minptime=10;stereo=1" },
    );
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * 2);
    room.state = "disconnected";
    const reads = getRTCStatsReport.mock.calls.length;
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * STEREO_WAIT_CHECKS);
    expect(getRTCStatsReport.mock.calls.length).toBe(reads);
    expect(negotiate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not renegotiate while the connection resumes", async () => {
    vi.useFakeTimers();
    const { room, publication, getRTCStatsReport, negotiate } = setup(
      Track.Source.ScreenShareAudio,
      { line: "minptime=10" },
    );
    room.state = "reconnecting";
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * 4);
    expect(getRTCStatsReport).not.toHaveBeenCalled();
    expect(negotiate).not.toHaveBeenCalled();
    room.state = "connected";
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS);
    expect(negotiate).toHaveBeenCalledTimes(1);
  });

  it("keeps watching when a renegotiation fails", async () => {
    vi.useFakeTimers();
    const { room, publication, negotiate } = setup(Track.Source.ScreenShareAudio, {
      line: "minptime=10",
    });
    negotiate.mockImplementation(() => Promise.reject(new Error("signal closed")));
    watchStereo(room, publication);
    await vi.advanceTimersByTimeAsync(STEREO_CHECK_MS * (STEREO_WAIT_CHECKS + STEREO_CHECKS));
    expect(negotiate).toHaveBeenCalledTimes(STEREO_RENEGOTIATIONS);
    for (let i = 0; i < STEREO_RENEGOTIATIONS; i++) {
      expectConsole("warn", "Renegotiation for stereo failed");
    }
    expectConsole("warn", "Share audio still mono");
    expect(vi.getTimerCount()).toBe(0);
  });
});
