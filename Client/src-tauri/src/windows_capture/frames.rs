//! The pure parts of the capture path: source ids, output size, pacing, the
//! slot ring the page and the host share, and the small messages on the frame
//! socket. Everything here builds and is tested on every target.

use std::time::{Duration, Instant};

/// The GPU H.264 encoder's size limit, which the host scales every share to
/// fit (the same limit `lib/voice/h264Profile.ts` holds a browser capture to).
pub const MAX_WIDTH: u32 = 3840;
pub const MAX_HEIGHT: u32 = 2160;

/// Shared buffers per capture: one being read by the page, one being written,
/// one ready. The host never queues more than this.
pub const SLOTS: usize = 3;

/// A slot the page has not released after this long is taken back: the page
/// copies a frame out synchronously, so it is not reading it any more.
pub const RECLAIM_AFTER: Duration = Duration::from_secs(2);

/// What the user picked, as `list_capture_sources` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceId {
    /// `window:<hwnd>:<pid>`. The pid is checked again at start, so a window
    /// handle that was closed and handed to another app is refused. The shape
    /// is also what `windows_app_audio::parse_window_label` reads, so the
    /// window's app sound follows the same id.
    Window { hwnd: u64, pid: u32 },
    /// `screen:<hmonitor>`, checked against the live monitor list at start.
    Screen { monitor: u64 },
}

fn digits(s: &str) -> Option<u64> {
    if s.is_empty() || s.len() > 20 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

impl SourceId {
    pub fn parse(id: &str) -> Option<Self> {
        if let Some(rest) = id.strip_prefix("window:") {
            let (hwnd, pid) = rest.split_once(':')?;
            let hwnd = digits(hwnd)?;
            let pid = u32::try_from(digits(pid)?).ok()?;
            return (hwnd != 0 && pid != 0).then_some(Self::Window { hwnd, pid });
        }
        let monitor = digits(id.strip_prefix("screen:")?)?;
        (monitor != 0).then_some(Self::Screen { monitor })
    }

    pub fn format(self) -> String {
        match self {
            Self::Window { hwnd, pid } => format!("window:{hwnd}:{pid}"),
            Self::Screen { monitor } => format!("screen:{monitor}"),
        }
    }
}

/// The size a `width` x `height` source is sent at: shrunk to fit inside the
/// `max_width` x `max_height` box (0 means no box beyond the encoder's limit),
/// never grown, aspect kept, both sides even (NV12 needs even sizes) and at
/// least 2.
pub fn fit_size(width: u32, height: u32, max_width: u32, max_height: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (2, 2);
    }
    let box_w = if max_width == 0 {
        MAX_WIDTH
    } else {
        max_width.min(MAX_WIDTH)
    };
    let box_h = if max_height == 0 {
        MAX_HEIGHT
    } else {
        max_height.min(MAX_HEIGHT)
    };
    let (w, h) = (u64::from(width), u64::from(height));
    let (bw, bh) = (u64::from(box_w), u64::from(box_h));
    // Scale by the tighter side: w/bw vs h/bh, compared without floats.
    let (out_w, out_h) = if w <= bw && h <= bh {
        (w, h)
    } else if w * bh >= h * bw {
        (bw, (h * bw / w).max(1))
    } else {
        ((w * bh / h).max(1), bh)
    };
    let even = |v: u64| -> u32 { u32::try_from((v & !1).max(2)).unwrap_or(2) };
    (even(out_w), even(out_h))
}

/// The bytes of one NV12 frame of `width` x `height` (both even).
pub fn nv12_bytes(width: u32, height: u32) -> usize {
    (width as usize) * (height as usize) * 3 / 2
}

/// The shared buffer size a capture needs: room for the biggest frame it can
/// send. A window can be resized and a monitor's mode can change mid-share (a
/// game switching resolution, a rotation), so every capture gets the whole
/// box: any fitted frame is at most the box on each side.
pub fn slot_capacity(max_width: u32, max_height: u32) -> usize {
    let side = |max: u32, limit: u32| {
        let v = if max == 0 { limit } else { max.min(limit) };
        (v & !1).max(2)
    };
    nv12_bytes(side(max_width, MAX_WIDTH), side(max_height, MAX_HEIGHT))
}

/// Drops frames that come faster than the share's frame rate, before any GPU
/// work is spent on them (a 240 Hz monitor delivers four times what a 60 fps
/// share sends). Times are in 100 ns units, as Windows Graphics Capture stamps
/// its frames.
#[derive(Debug, Clone)]
pub struct Pacer {
    interval: i64,
    next: Option<i64>,
}

impl Pacer {
    pub fn new(fps: u32) -> Self {
        Self {
            interval: 10_000_000 / i64::from(fps.clamp(1, 240)),
            next: None,
        }
    }

    /// Update the target pacing rate in-place for live stream mode/FPS changes.
    pub fn set_fps(&mut self, fps: u32) {
        let interval = 10_000_000 / i64::from(fps.clamp(1, 240));
        if self.interval != interval {
            self.interval = interval;
            self.next = None;
        }
    }

    /// Whether a frame stamped `t` goes out. A frame up to a quarter interval
    /// early still counts, so a 60 Hz source is not halved by jitter on a
    /// 60 fps share.
    pub fn accept(&mut self, t: i64) -> bool {
        let slack = self.interval / 4;
        match self.next {
            Some(next) if t + slack < next => false,
            Some(next) => {
                let mut following = next + self.interval;
                if following <= t {
                    following = t + self.interval;
                }
                self.next = Some(following);
                true
            }
            None => {
                self.next = Some(t + self.interval);
                true
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SlotState {
    Free,
    Writing,
    /// Signalled to the page under `seq` at `since`; the page owns it until it
    /// releases it.
    Posted {
        seq: u32,
        since: Instant,
    },
}

/// The three shared buffers' ownership. The host writes only into a free slot
/// and skips a frame when none is free (no queue, no tearing); the page
/// releases a slot once it has copied the frame out.
#[derive(Debug)]
pub struct Ring {
    slots: [SlotState; SLOTS],
    next: usize,
    /// The page has all the buffers and said so: frames before that are not
    /// sent.
    ready: bool,
}

impl Default for Ring {
    fn default() -> Self {
        Self {
            slots: [SlotState::Free; SLOTS],
            next: 0,
            ready: false,
        }
    }
}

/// Wakes the capture thread immediately when a frame arrives, the source
/// closes, or the host sends a live reconfigure or stop request.
#[derive(Default)]
pub struct Bell {
    rung: std::sync::Mutex<bool>,
    cv: std::sync::Condvar,
}

impl Bell {
    pub fn ring(&self) {
        *crate::sync::lock(&self.rung) = true;
        self.cv.notify_one();
    }

    pub fn wait(&self, timeout: Duration) {
        let guard = crate::sync::lock(&self.rung);
        let (mut rung, _) = self
            .cv
            .wait_timeout_while(guard, timeout, |rung| !*rung)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *rung = false;
    }
}

impl Ring {
    pub fn set_ready(&mut self) {
        self.ready = true;
    }

    pub fn is_ready(&self) -> bool {
        self.ready
    }

    fn reclaim_expired(&mut self, now: Instant) {
        for slot in &mut self.slots {
            if let SlotState::Posted { since, .. } = *slot {
                if now.saturating_duration_since(since) >= RECLAIM_AFTER {
                    *slot = SlotState::Free;
                }
            }
        }
    }

    /// Whether a free slot is currently available (without consuming it), so
    /// the capture thread can skip GPU work when all slots are backlogged.
    pub fn has_free(&mut self, now: Instant) -> bool {
        if !self.ready {
            return false;
        }
        self.reclaim_expired(now);
        self.slots.contains(&SlotState::Free)
    }

    /// A free slot to write the next frame into, oldest first. Slots the page
    /// has held longer than `RECLAIM_AFTER` are taken back first.
    pub fn take(&mut self, now: Instant) -> Option<usize> {
        if !self.ready {
            return None;
        }
        self.reclaim_expired(now);
        for i in 0..SLOTS {
            let k = (self.next + i) % SLOTS;
            if self.slots[k] == SlotState::Free {
                self.slots[k] = SlotState::Writing;
                self.next = (k + 1) % SLOTS;
                return Some(k);
            }
        }
        None
    }

    /// The frame in `slot` is written: the page owns it under `seq`.
    pub fn post(&mut self, slot: usize, seq: u32, now: Instant) {
        if let Some(s) = self.slots.get_mut(slot) {
            if *s == SlotState::Writing {
                *s = SlotState::Posted { seq, since: now };
            }
        }
    }

    /// A write into `slot` did not finish: it is free again.
    pub fn abandon(&mut self, slot: usize) {
        if let Some(s) = self.slots.get_mut(slot) {
            if *s == SlotState::Writing {
                *s = SlotState::Free;
            }
        }
    }

    /// The page released `slot` after reading frame `seq`. A release that
    /// does not match what was posted there (late, or for an older frame in a
    /// reclaimed slot) is ignored.
    pub fn release(&mut self, slot: usize, seq: u32) -> bool {
        match self.slots.get_mut(slot) {
            Some(s @ SlotState::Posted { .. }) if matches!(*s, SlotState::Posted { seq: q, .. } if q == seq) =>
            {
                *s = SlotState::Free;
                true
            }
            _ => false,
        }
    }
}

/// Host to page message kinds.
pub const MSG_FRAME: u8 = 1;
/// The source went away (window closed, monitor unplugged): the share ends.
pub const MSG_ENDED: u8 = 2;
/// The capture failed for good (GPU reset, device lost): the share ends with
/// a message, never a retry loop.
pub const MSG_FAILED: u8 = 3;
/// Bytes in a host to page message.
pub const MSG_LEN: usize = 32;

/// Page to host message kinds.
pub const ACK_READY: u8 = 1;
pub const ACK_RELEASE: u8 = 2;
pub const ACK_LEN: usize = 8;

/// One frame-ready signal: which slot holds frame `seq` of `width` x
/// `height` NV12 (Y plane then the interleaved UV plane, both `width` bytes a
/// row), captured at `timestamp_us`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameSignal {
    pub session: u32,
    pub slot: u8,
    pub seq: u32,
    pub width: u32,
    pub height: u32,
    pub timestamp_us: u64,
}

/// Little-endian: kind, slot, 2 zero bytes, session, seq, width, height,
/// 4 zero bytes, timestamp.
pub fn pack_signal(kind: u8, s: &FrameSignal) -> [u8; MSG_LEN] {
    let mut out = [0u8; MSG_LEN];
    out[0] = kind;
    out[1] = s.slot;
    out[4..8].copy_from_slice(&s.session.to_le_bytes());
    out[8..12].copy_from_slice(&s.seq.to_le_bytes());
    out[12..16].copy_from_slice(&s.width.to_le_bytes());
    out[16..20].copy_from_slice(&s.height.to_le_bytes());
    out[24..32].copy_from_slice(&s.timestamp_us.to_le_bytes());
    out
}

/// A page message: `(kind, slot, seq)`. Anything malformed is None.
pub fn parse_ack(bytes: &[u8]) -> Option<(u8, usize, u32)> {
    if bytes.len() != ACK_LEN || !(bytes[0] == ACK_READY || bytes[0] == ACK_RELEASE) {
        return None;
    }
    let slot = usize::from(bytes[1]);
    if bytes[0] == ACK_RELEASE && slot >= SLOTS {
        return None;
    }
    let seq = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    Some((bytes[0], slot, seq))
}

/// Copy a `width` x `height` NV12 frame whose rows are `pitch` bytes apart
/// (the GPU's mapped layout: the UV plane starts `pitch * height` in) into
/// `out` packed tightly. False when either side is too small.
pub fn pack_nv12(src: &[u8], pitch: usize, width: u32, height: u32, out: &mut [u8]) -> bool {
    let (w, h) = (width as usize, height as usize);
    if pitch < w || out.len() < nv12_bytes(width, height) {
        return false;
    }
    let rows = h + h / 2;
    if rows == 0 {
        return true;
    }
    if src.len() < pitch * (rows - 1) + w {
        return false;
    }
    if pitch == w {
        let total = w * rows;
        out[..total].copy_from_slice(&src[..total]);
        return true;
    }
    for row in 0..rows {
        let from = row * pitch;
        out[row * w..row * w + w].copy_from_slice(&src[from..from + w]);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_ids_round_trip_and_reject_junk() {
        let w = SourceId::Window {
            hwnd: 132_456,
            pid: 4_242,
        };
        assert_eq!(SourceId::parse(&w.format()), Some(w));
        let s = SourceId::Screen { monitor: 65_537 };
        assert_eq!(SourceId::parse(&s.format()), Some(s));
        for bad in [
            "",
            "window:",
            "window:1",
            "window:1:",
            "window::5",
            "window:0:5",
            "window:5:0",
            "window:-1:5",
            "window:1:2:3",
            "window:1:99999999999",
            "screen:",
            "screen:0",
            "screen:abc",
            "portal",
            "os",
        ] {
            assert_eq!(SourceId::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn window_ids_are_what_app_audio_reads() {
        let id = SourceId::Window { hwnd: 77, pid: 9 }.format();
        assert_eq!(crate::windows_app_audio::parse_window_label(&id), Some(77));
    }

    #[test]
    fn fit_never_grows_and_keeps_even_sides() {
        assert_eq!(fit_size(1920, 1080, 0, 0), (1920, 1080));
        assert_eq!(fit_size(1921, 1081, 0, 0), (1920, 1080));
        assert_eq!(fit_size(1280, 720, 1920, 1080), (1280, 720));
        assert_eq!(fit_size(0, 100, 0, 0), (2, 2));
        assert_eq!(fit_size(1, 1, 0, 0), (2, 2));
    }

    #[test]
    fn fit_shrinks_to_the_box_and_the_encoder_limit() {
        // A 5120x1440 monitor at Source goes out at the encoder's width.
        assert_eq!(fit_size(5120, 1440, 0, 0), (3840, 1080));
        assert_eq!(fit_size(2560, 1440, 1920, 1080), (1920, 1080));
        assert_eq!(fit_size(1080, 1920, 1920, 1080), (606, 1080));
        // A box larger than the encoder's limit is held to it.
        assert_eq!(fit_size(7680, 4320, 7680, 4320), (3840, 2160));
    }

    #[test]
    fn capacity_holds_any_frame_a_capture_can_send() {
        assert_eq!(slot_capacity(0, 0), nv12_bytes(MAX_WIDTH, MAX_HEIGHT));
        let cap = slot_capacity(1920, 1080);
        // A resized window or a monitor whose mode grew still fits.
        for (w, h) in [
            (800, 600),
            (5000, 5000),
            (100, 4000),
            (4000, 100),
            (2560, 1440),
        ] {
            let (fw, fh) = fit_size(w, h, 1920, 1080);
            assert!(nv12_bytes(fw, fh) <= cap, "{w}x{h}");
        }
    }

    #[test]
    fn pacer_halves_a_120_hz_source_on_a_60_fps_share() {
        let mut pacer = Pacer::new(60);
        let step = 10_000_000 / 120;
        let sent = (0..240).filter(|i| pacer.accept(i * step)).count();
        assert!((119..=121).contains(&sent), "{sent}");
    }

    #[test]
    fn pacer_keeps_a_jittery_60_hz_source_whole() {
        let mut pacer = Pacer::new(60);
        let step = 10_000_000 / 60;
        let sent = (0..120)
            .filter(|i| pacer.accept(i * step + if i % 2 == 0 { 20_000 } else { -20_000 }))
            .count();
        assert_eq!(sent, 120);
    }

    #[test]
    fn pacer_restarts_after_a_pause() {
        let mut pacer = Pacer::new(30);
        assert!(pacer.accept(0));
        assert!(pacer.accept(10_000_000 * 60));
        assert!(!pacer.accept(10_000_000 * 60 + 1));
    }

    #[test]
    fn ring_writes_only_free_slots_and_never_queues() {
        let now = Instant::now();
        let mut ring = Ring::default();
        assert_eq!(ring.take(now), None, "nothing before the page is ready");
        ring.set_ready();
        let a = ring.take(now).unwrap();
        ring.post(a, 1, now);
        let b = ring.take(now).unwrap();
        ring.post(b, 2, now);
        let c = ring.take(now).unwrap();
        assert_ne!(a, b);
        assert_ne!(b, c);
        // All three busy: the frame is skipped.
        assert_eq!(ring.take(now), None);
        ring.abandon(c);
        assert_eq!(ring.take(now), Some(c));
        ring.post(c, 3, now);
        assert!(ring.release(a, 1));
        assert_eq!(ring.take(now), Some(a));
    }

    #[test]
    fn a_release_for_another_frame_is_ignored() {
        let now = Instant::now();
        let mut ring = Ring::default();
        ring.set_ready();
        let a = ring.take(now).unwrap();
        ring.post(a, 7, now);
        assert!(!ring.release(a, 6));
        assert!(!ring.release(SLOTS + 1, 7));
        assert!(ring.release(a, 7));
        assert!(!ring.release(a, 7), "a second release changes nothing");
    }

    #[test]
    fn a_slot_the_page_never_releases_is_taken_back() {
        let now = Instant::now();
        let mut ring = Ring::default();
        ring.set_ready();
        for seq in 0..3 {
            let k = ring.take(now).unwrap();
            ring.post(k, seq, now);
        }
        assert_eq!(ring.take(now + Duration::from_millis(500)), None);
        assert!(ring.take(now + RECLAIM_AFTER).is_some());
    }

    #[test]
    fn signals_pack_little_endian() {
        let s = FrameSignal {
            session: 0x0102_0304,
            slot: 2,
            seq: 9,
            width: 1920,
            height: 1080,
            timestamp_us: 0x1122_3344_5566_7788,
        };
        let b = pack_signal(MSG_FRAME, &s);
        assert_eq!(b[0], MSG_FRAME);
        assert_eq!(b[1], 2);
        assert_eq!(&b[4..8], &[4, 3, 2, 1]);
        assert_eq!(u32::from_le_bytes(b[12..16].try_into().unwrap()), 1920);
        assert_eq!(
            u64::from_le_bytes(b[24..32].try_into().unwrap()),
            s.timestamp_us
        );
    }

    #[test]
    fn acks_parse_and_junk_is_refused() {
        assert_eq!(
            parse_ack(&[ACK_READY, 0, 0, 0, 0, 0, 0, 0]),
            Some((ACK_READY, 0, 0))
        );
        assert_eq!(
            parse_ack(&[ACK_RELEASE, 2, 0, 0, 5, 0, 0, 0]),
            Some((ACK_RELEASE, 2, 5))
        );
        assert_eq!(parse_ack(&[ACK_RELEASE, 3, 0, 0, 5, 0, 0, 0]), None);
        assert_eq!(parse_ack(&[9, 0, 0, 0, 0, 0, 0, 0]), None);
        assert_eq!(parse_ack(&[ACK_READY, 0, 0]), None);
    }

    #[test]
    fn nv12_packs_rows_out_of_a_padded_layout() {
        let (w, h, pitch) = (4u32, 2u32, 8usize);
        // Y rows 0..2, then one UV row, each `pitch` long with junk padding.
        let mut src = vec![0xEEu8; pitch * 3];
        for row in 0..3 {
            for col in 0..4 {
                src[row * pitch + col] = (row * 10 + col) as u8;
            }
        }
        let mut out = vec![0u8; nv12_bytes(w, h)];
        assert!(pack_nv12(&src, pitch, w, h, &mut out));
        assert_eq!(out, vec![0, 1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23]);
        assert!(
            !pack_nv12(&src, 2, w, h, &mut out),
            "pitch shorter than a row"
        );
        let mut small = vec![0u8; 4];
        assert!(!pack_nv12(&src, pitch, w, h, &mut small));
        assert!(!pack_nv12(&src[..10], pitch, w, h, &mut out));
    }

    #[test]
    fn nv12_packs_tight_pitch_with_single_copy() {
        let (w, h) = (4u32, 2u32);
        let src: Vec<u8> = (0..12u8).collect();
        let mut out = vec![0u8; nv12_bytes(w, h)];
        assert!(pack_nv12(&src, w as usize, w, h, &mut out));
        assert_eq!(out, src);
    }

    #[test]
    fn pacer_set_fps_changes_rate_and_resets_phase() {
        let mut p = Pacer::new(30);
        assert!(p.accept(0));
        // Next expected tick at ~333_333; 166_667 is too early for 30 fps.
        assert!(!p.accept(166_667));
        p.set_fps(60);
        // Phase reset allows immediate frame at new 60 fps interval.
        assert!(p.accept(166_667));
        assert!(!p.accept(200_000));
        assert!(p.accept(333_333));
    }

    #[test]
    fn ring_has_free_checks_without_consuming_and_reclaims_expired() {
        let mut r = Ring::default();
        let t0 = Instant::now();
        assert!(!r.has_free(t0));
        r.set_ready();
        assert!(r.has_free(t0));
        // Calling has_free twice does not claim a slot.
        let s0 = r.take(t0).unwrap();
        let s1 = r.take(t0).unwrap();
        let s2 = r.take(t0).unwrap();
        r.post(s0, 1, t0);
        r.post(s1, 2, t0);
        r.post(s2, 3, t0);
        assert!(!r.has_free(t0));
        // After RECLAIM_AFTER elapses, has_free reclaims expired posted slots.
        let t_later = t0 + RECLAIM_AFTER;
        assert!(r.has_free(t_later));
        assert!(r.take(t_later).is_some());
    }
}
