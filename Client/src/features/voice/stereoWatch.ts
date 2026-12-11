// Keeps a stereo screen-share or music publish stereo. livekit-server decides
// whether a publisher answer carries `stereo=1` by looking the track up among
// the published tracks and then, under a separate lock, among the pending
// ones. An answer built while the track moves from pending to published (its
// first packets arriving) finds neither and leaves `stereo=1` out, and the
// browser then encodes the share's sound in mono. Once the track is published
// every later answer finds it, so one more negotiation brings stereo back.
// The native Linux path runs the same watch in `session/stereo_watch.rs`.

import { Track, type LocalTrackPublication } from "livekit-client";
import { Disposable } from "../../lib/disposable";
import { setOwnedTimeout } from "../../lib/dom";
import { createLogger } from "../../lib/logger";

/** The slice of a room the watch reads and renegotiates through. */
export interface StereoRoom {
  readonly state: string;
  readonly localParticipant: {
    readonly trackPublications: ReadonlyMap<string, unknown>;
  };
}

/** The room's publisher negotiation, where the SDK exposes it. */
interface Negotiates {
  readonly engine?: { negotiate?: () => Promise<void> };
}

const log = createLogger("stereo-watch");

/** How often the watch reads the sender's negotiated codec, in ms. */
export const STEREO_CHECK_MS = 500;
/** Readings once the codec shows (an answer was applied), skipped ones included. */
export const STEREO_CHECKS = 10;
/** The most readings spent waiting for the codec to show at all. */
export const STEREO_WAIT_CHECKS = 60;
/** The most extra negotiations one watch asks for. */
export const STEREO_RENEGOTIATIONS = 3;
/** Readings skipped after a negotiation is asked for, so its answer can land. */
const STEREO_SETTLE_CHECKS = 2;

export type StereoReading = "gone" | "not-yet" | "stereo" | "mono";

export interface StereoOutcome {
  last: StereoReading;
  renegotiations: number;
}

/** The reading for one opus `sdpFmtpLine`. */
export function readingOfFmtp(fmtp: string): StereoReading {
  return fmtp.split(";").some((part) => part.trim() === "stereo=1") ? "stereo" : "mono";
}

/** Take readings `wait` apart: up to STEREO_WAIT_CHECKS until the codec shows,
 *  then STEREO_CHECKS more, asking for one more negotiation (at most
 *  STEREO_RENEGOTIATIONS) whenever one reads mono. A stereo reading does not
 *  end the watch: an answer built while the first packets arrive can still
 *  land after it. A negotiation asked for at the last reading gets one reading
 *  of its own after it settles. Ends at once when the publication is gone. */
export async function keepStereo(
  read: () => Promise<StereoReading>,
  renegotiate: () => void,
  wait: (ms: number) => Promise<void>,
): Promise<StereoOutcome> {
  const outcome: StereoOutcome = { last: "not-yet", renegotiations: 0 };
  let counted = 0;
  let waited = 0;
  let settle = 0;
  while (counted < STEREO_CHECKS && waited < STEREO_WAIT_CHECKS) {
    // oxlint-disable-next-line no-await-in-loop -- readings are spaced in time on purpose
    await wait(STEREO_CHECK_MS);
    if (settle > 0) {
      settle--;
      counted++;
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one reading per tick, in order
    outcome.last = await read();
    if (outcome.last === "gone") return outcome;
    if (outcome.last === "not-yet" && counted === 0) {
      waited++;
      continue;
    }
    if (outcome.last === "mono" && outcome.renegotiations < STEREO_RENEGOTIATIONS) {
      outcome.renegotiations++;
      settle = STEREO_SETTLE_CHECKS;
      renegotiate();
    }
    counted++;
  }
  if (settle > 0) {
    await wait(STEREO_CHECK_MS * settle);
    outcome.last = await read();
  }
  return outcome;
}

/** The negotiated opus codec of `publication`'s sender, as a reading. */
async function readPublication(
  room: StereoRoom,
  publication: LocalTrackPublication,
): Promise<StereoReading> {
  const track = publication.track;
  if (
    track === undefined ||
    room.state === "disconnected" ||
    room.localParticipant.trackPublications.get(publication.trackSid) !== publication
  ) {
    return "gone";
  }
  // While the SDK resumes a connection, an extra negotiation would race its
  // ICE restart and could turn the resume into a full reconnect. Wait it out.
  if (room.state !== "connected") return "not-yet";
  const report = await track.getRTCStatsReport().catch(() => undefined);
  if (report === undefined) return "not-yet";
  let reading: StereoReading = "not-yet";
  report.forEach((stat: { type: string; kind?: string; codecId?: string }) => {
    if (stat.type !== "outbound-rtp" || stat.kind !== "audio" || stat.codecId === undefined) {
      return;
    }
    const codec = report.get(stat.codecId) as
      { mimeType?: string; sdpFmtpLine?: string } | undefined;
    if (codec?.mimeType?.toLowerCase().includes("opus") === true) {
      reading = readingOfFmtp(codec.sdpFmtpLine ?? "");
    }
  });
  return reading;
}

/** Watch a freshly published (or republished) screen-share or music audio
 *  track until its answer reads stereo. Other tracks are left alone. The
 *  watch owns its timers and ends within about 36 s, at once when the track is
 *  unpublished or the room disconnects. */
export function watchStereo(room: StereoRoom, publication: LocalTrackPublication): void {
  if (publication.source !== Track.Source.ScreenShareAudio) return;
  // A room without a publisher engine here (the native Linux room) runs the
  // same watch on its own side.
  const engine = (room.localParticipant as Negotiates).engine;
  const negotiate = engine?.negotiate;
  if (negotiate === undefined) return;
  const owner = new Disposable();
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => setOwnedTimeout(owner.signal, resolve, ms));
  void keepStereo(
    () => readPublication(room, publication),
    () => {
      if (room.state !== "connected") return;
      negotiate.call(engine).catch((err: unknown) => {
        log.warn("Renegotiation for stereo failed", err);
      });
    },
    wait,
  )
    .then((outcome) => {
      if (outcome.renegotiations > 0) {
        log.info("The SFU answered without stereo; renegotiated", outcome);
      }
      if (outcome.last === "mono") log.warn("Share audio still mono", outcome);
    })
    .finally(() => owner.destroy());
}
