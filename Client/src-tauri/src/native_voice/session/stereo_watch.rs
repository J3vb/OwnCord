//! Keeps a stereo publish stereo. livekit-server decides whether a publisher
//! answer carries `stereo=1` by looking the track up first among the published
//! tracks and then, under a separate lock, among the pending ones. An answer
//! built while the track moves from pending to published (its first packets
//! arriving) finds it in neither, leaves `stereo=1` out, and libwebrtc rebuilds
//! the encoder as mono. Once the track is published every later answer finds
//! it, so one more negotiation brings stereo back. The watch below runs for a
//! few seconds after a stereo publish, long enough to cover that move.
use std::future::Future;
use std::time::Duration;

use super::*;

/// How often the watch reads the sender's negotiated codec.
pub(super) const STEREO_CHECK_EVERY: Duration = Duration::from_millis(500);
/// How many readings the watch takes once the codec shows (an answer was
/// applied), skipped ones included.
pub(super) const STEREO_CHECKS: u32 = 10;
/// The most readings the watch waits for the codec to show at all: the first
/// publish on a connection waits for ICE and DTLS, over TURN too.
pub(super) const STEREO_WAIT_CHECKS: u32 = 60;
/// The most extra negotiations one watch asks for.
pub(super) const STEREO_RENEGOTIATIONS: u32 = 3;
/// Readings skipped after a negotiation is asked for, so its answer can land
/// before the codec is judged again.
const STEREO_SETTLE_CHECKS: u32 = 2;
/// How long one stats read may take: a stuck signaling thread can hang it.
const STATS_READ_TIMEOUT: Duration = Duration::from_millis(500);

/// One reading of a published track's negotiated opus codec.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StereoReading {
    /// The publication is gone or replaced: the watch ends.
    Gone,
    /// No codec stats yet.
    NotYet,
    Stereo,
    Mono,
}

/// How a watch ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct StereoOutcome {
    pub last: StereoReading,
    pub renegotiations: u32,
}

/// The reading for one opus `sdp_fmtp_line`.
pub(super) fn reading_of_fmtp(fmtp: &str) -> StereoReading {
    if fmtp.split(';').any(|p| p.trim() == "stereo=1") {
        StereoReading::Stereo
    } else {
        StereoReading::Mono
    }
}

/// Take readings `every` apart: up to [`STEREO_WAIT_CHECKS`] until the codec
/// shows, then [`STEREO_CHECKS`] more, and ask for one more negotiation (at
/// most [`STEREO_RENEGOTIATIONS`]) whenever one reads mono. A stereo reading
/// does not end the watch: an answer built while the track's first packets
/// arrive can still land after it. A negotiation asked for at the last
/// reading gets one reading of its own after it settles. Ends at once when the
/// publication is gone.
pub(super) async fn keep_stereo<R, F, N>(
    mut read: R,
    mut renegotiate: N,
    every: Duration,
) -> StereoOutcome
where
    R: FnMut() -> F,
    F: Future<Output = StereoReading>,
    N: FnMut(),
{
    let mut outcome = StereoOutcome {
        last: StereoReading::NotYet,
        renegotiations: 0,
    };
    let (mut counted, mut waited, mut settle) = (0, 0, 0);
    while counted < STEREO_CHECKS && waited < STEREO_WAIT_CHECKS {
        tokio::time::sleep(every).await;
        if settle > 0 {
            settle -= 1;
            counted += 1;
            continue;
        }
        outcome.last = read().await;
        match outcome.last {
            StereoReading::Gone => return outcome,
            StereoReading::NotYet if counted == 0 => {
                waited += 1;
                continue;
            }
            StereoReading::Mono if outcome.renegotiations < STEREO_RENEGOTIATIONS => {
                outcome.renegotiations += 1;
                settle = STEREO_SETTLE_CHECKS;
                renegotiate();
            }
            _ => {}
        }
        counted += 1;
    }
    if settle > 0 {
        tokio::time::sleep(every * settle).await;
        outcome.last = read().await;
    }
    outcome
}

/// The negotiated opus codec of local audio publication `sid`, as a reading.
async fn stereo_reading(participant: &LocalParticipant, sid: &TrackSid) -> StereoReading {
    let Some(publication) = participant.track_publications().remove(sid) else {
        return StereoReading::Gone;
    };
    let Some(LocalTrack::Audio(track)) = publication.track() else {
        return StereoReading::Gone;
    };
    let Ok(Ok(stats)) = tokio::time::timeout(STATS_READ_TIMEOUT, track.get_stats()).await else {
        return StereoReading::NotYet;
    };
    stats
        .into_iter()
        .find_map(|s| match s {
            RtcStats::Codec(c) if c.codec.mime_type.to_ascii_lowercase().contains("opus") => {
                Some(reading_of_fmtp(&c.codec.sdp_fmtp_line))
            }
            _ => None,
        })
        .unwrap_or(StereoReading::NotYet)
}

/// Start the watch for stereo audio publication `sid`. It holds only the
/// participant handle, ends within [`STEREO_WAIT_CHECKS`] plus
/// [`STEREO_CHECKS`] readings, and at once when the publication is unpublished
/// or replaced.
pub(super) fn watch_stereo(participant: LocalParticipant, sid: TrackSid, what: &'static str) {
    tokio::spawn(async move {
        let (p, s) = (&participant, &sid);
        let outcome = keep_stereo(
            move || stereo_reading(p, s),
            move || p.renegotiate_publisher(),
            STEREO_CHECK_EVERY,
        )
        .await;
        if outcome.renegotiations > 0 {
            log::info!(
                "[native_voice] {what}: the SFU answered without stereo; renegotiated {} time(s), now {:?}",
                outcome.renegotiations,
                outcome.last
            );
        }
        if outcome.last == StereoReading::Mono {
            log::warn!(
                "[native_voice] {what}: still mono after {} renegotiation(s)",
                outcome.renegotiations
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;

    /// Run the watch over scripted readings; a reading past the script is
    /// stereo. Returns the outcome and, per reading taken, whether a
    /// negotiation had been asked for before it.
    async fn run(script: &[StereoReading]) -> (StereoOutcome, Vec<u32>) {
        let script = RefCell::new(script.iter().copied().collect::<VecDeque<_>>());
        let asked = Cell::new(0u32);
        let seen = RefCell::new(Vec::new());
        let outcome = keep_stereo(
            || {
                seen.borrow_mut().push(asked.get());
                let next = script
                    .borrow_mut()
                    .pop_front()
                    .unwrap_or(StereoReading::Stereo);
                async move { next }
            },
            || asked.set(asked.get() + 1),
            STEREO_CHECK_EVERY,
        )
        .await;
        (outcome, seen.into_inner())
    }

    #[test]
    fn fmtp_reads_stereo_only_with_stereo_1() {
        assert_eq!(
            reading_of_fmtp("minptime=10;stereo=1;useinbandfec=1"),
            StereoReading::Stereo
        );
        assert_eq!(
            reading_of_fmtp("minptime=10; stereo=1"),
            StereoReading::Stereo
        );
        // The fmtp line of the failing CI run: the answer left stereo out.
        assert_eq!(
            reading_of_fmtp("minptime=10;useinbandfec=1"),
            StereoReading::Mono
        );
        assert_eq!(reading_of_fmtp("sprop-stereo=1"), StereoReading::Mono);
        assert_eq!(reading_of_fmtp("stereo=0"), StereoReading::Mono);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stereo_publish_asks_for_nothing() {
        let (outcome, seen) = run(&[StereoReading::NotYet]).await;
        assert_eq!(outcome.renegotiations, 0);
        assert_eq!(outcome.last, StereoReading::Stereo);
        // The reading before the codec showed does not count.
        assert_eq!(seen.len(), STEREO_CHECKS as usize + 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_mono_answer_is_renegotiated_and_left_to_settle() {
        let (outcome, seen) = run(&[StereoReading::Stereo, StereoReading::Mono]).await;
        assert_eq!(outcome.renegotiations, 1);
        assert_eq!(outcome.last, StereoReading::Stereo);
        // Two readings, the renegotiation, then two skipped while its
        // answer lands: one reading fewer for each skipped one.
        assert_eq!(seen[..3], [0, 0, 1]);
        assert_eq!(seen.len(), STEREO_CHECKS as usize - 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_never_sends_stereo_gets_three_tries_and_no_loop() {
        let (outcome, seen) = run(&[StereoReading::Mono; 20]).await;
        assert_eq!(outcome.renegotiations, STEREO_RENEGOTIATIONS);
        assert_eq!(outcome.last, StereoReading::Mono);
        assert!(seen.len() <= STEREO_CHECKS as usize);
    }

    #[tokio::test(start_paused = true)]
    async fn an_unpublished_track_ends_the_watch_at_once() {
        let (outcome, seen) = run(&[StereoReading::Mono, StereoReading::Gone]).await;
        assert_eq!(outcome.last, StereoReading::Gone);
        assert_eq!(outcome.renegotiations, 1);
        assert_eq!(seen.len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn the_watch_ends_within_its_window() {
        let start = tokio::time::Instant::now();
        run(&[]).await;
        assert_eq!(start.elapsed(), STEREO_CHECK_EVERY * STEREO_CHECKS);
    }

    #[tokio::test(start_paused = true)]
    async fn the_window_starts_once_the_codec_shows() {
        // A slow first connection: no codec for 20 readings, then a mono
        // answer that the window must still see.
        let mut script = vec![StereoReading::NotYet; 20];
        script.push(StereoReading::Mono);
        let (outcome, seen) = run(&script).await;
        assert_eq!(outcome.renegotiations, 1);
        assert_eq!(outcome.last, StereoReading::Stereo);
        assert_eq!(seen.len(), 20 + STEREO_CHECKS as usize - 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_codec_that_never_shows_ends_the_watch() {
        let start = tokio::time::Instant::now();
        let (outcome, seen) = run(&[StereoReading::NotYet; 100]).await;
        assert_eq!(outcome.last, StereoReading::NotYet);
        assert_eq!(outcome.renegotiations, 0);
        assert_eq!(seen.len(), STEREO_WAIT_CHECKS as usize);
        assert_eq!(start.elapsed(), STEREO_CHECK_EVERY * STEREO_WAIT_CHECKS);
    }

    #[tokio::test(start_paused = true)]
    async fn a_renegotiation_at_the_last_reading_is_read_again() {
        let mut script = vec![StereoReading::Stereo; STEREO_CHECKS as usize - 1];
        script.push(StereoReading::Mono);
        let (outcome, seen) = run(&script).await;
        assert_eq!(outcome.renegotiations, 1);
        assert_eq!(
            outcome.last,
            StereoReading::Stereo,
            "the answer it asked for"
        );
        assert_eq!(seen.len(), STEREO_CHECKS as usize + 1);
        assert_eq!(seen.last(), Some(&1));
    }
}
