//! OwnCord's own screen share capture on Windows: the picker's source list
//! and the capture that sends the picked window or monitor to the page.
//!
//! WebView2 cannot be told what `getDisplayMedia` should capture, so a share
//! picked in OwnCord's dialog is captured here instead, with Windows Graphics
//! Capture (the API Chromium's own window capture and the Windows Game Bar
//! use). Nothing is ever loaded into, hooked into or read from another
//! process: the picture comes from Windows' compositor only.
//!
//! The path keeps the expensive work on the GPU: each frame is scaled to the
//! share's size and converted to NV12 by one D3D11 video processor pass, and
//! only that small frame is read back (asynchronously, so a GPU busy with a
//! game never blocks the capture thread). It lands in one of three WebView2
//! shared buffers that were handed to the page once per capture; per frame
//! only a 32-byte "slot k holds frame n" signal goes over a loopback
//! WebSocket, and the page answers with a release once it has copied the
//! frame into a `VideoFrame`. The host writes only into slots the page has
//! released and skips a frame when none is free, so nothing queues up. The
//! page feeds the frames to a `MediaStreamTrackGenerator` that livekit-client
//! publishes like any other share, so E2EE, the codec choice and WebView2's
//! GPU H.264 encoder are unchanged.
//!
//! The commands exist on every target so the TypeScript contract has one
//! shape: off Windows `host_capture_available` is false and the rest answer
//! "unavailable". The pure parts (`frames.rs`, `sources.rs`, the socket and
//! the session registry) build and are tested everywhere; only `win.rs` is
//! `cfg(windows)`.
#![cfg_attr(not(windows), allow(dead_code))]

pub mod frames;
pub mod sources;
#[cfg(windows)]
mod win;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

use frames::{FrameSignal, Ring, SourceId, MSG_ENDED, MSG_FAILED, MSG_FRAME, MSG_LEN};
use sources::CaptureSource;

use crate::windows_app_audio::{accept_client, random_token};

/// The frame socket's route: `ws://127.0.0.1:<port>/<token>/screen-capture`.
const ROUTE: &str = "screen-capture";
/// A capture whose page never connects is stopped after this long.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// The socket task looks at the stop flag at least this often.
const STOP_POLL: Duration = Duration::from_millis(100);
/// How long a start waits for the first frame before it answers with the
/// source's own size (a minimised window sends nothing until restored).
pub const FIRST_FRAME_WAIT: Duration = Duration::from_secs(3);
/// Captures alive at once: the live share, and the new one a Change source or
/// a quality change starts beside it before the swap. A start beyond this
/// stops the oldest.
const MAX_SESSIONS: usize = 3;

/// Live reconfiguration applied by the capture thread between frames without
/// restarting the WGC capture session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reconfigure {
    pub max_width: u32,
    pub max_height: u32,
    pub fps: u32,
    pub cursor: bool,
}

/// What a capture's thread and its socket task share.
pub struct Link {
    pub session: u32,
    pub bell: Arc<frames::Bell>,
    stop: AtomicBool,
    ring: Mutex<Ring>,
    reconfigure: Mutex<Option<Reconfigure>>,
    outbox: Mutex<VecDeque<[u8; MSG_LEN]>>,
    wake: Notify,
    seq: AtomicU32,
}

impl Link {
    fn new(session: u32) -> Arc<Self> {
        Arc::new(Self {
            session,
            bell: Arc::new(frames::Bell::default()),
            stop: AtomicBool::new(false),
            ring: Mutex::new(Ring::default()),
            reconfigure: Mutex::new(None),
            outbox: Mutex::new(VecDeque::new()),
            wake: Notify::new(),
            seq: AtomicU32::new(0),
        })
    }

    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    pub fn request_stop(&self) {
        self.stop.store(true, Ordering::Release);
        self.bell.ring();
        self.wake.notify_one();
    }

    /// Whether any ring buffer slot is available right now, without claiming it.
    pub fn has_free_slot(&self, now: Instant) -> bool {
        crate::sync::lock(&self.ring).has_free(now)
    }

    pub fn set_reconfigure(&self, next: Reconfigure) {
        *crate::sync::lock(&self.reconfigure) = Some(next);
        self.bell.ring();
    }

    pub fn take_reconfigure(&self) -> Option<Reconfigure> {
        crate::sync::lock(&self.reconfigure).take()
    }

    /// A free slot to write the next frame into, or None (skip the frame).
    pub fn take_slot(&self) -> Option<usize> {
        crate::sync::lock(&self.ring).take(Instant::now())
    }

    /// A write into `slot` did not finish.
    pub fn abandon_slot(&self, slot: usize) {
        crate::sync::lock(&self.ring).abandon(slot);
    }

    /// `slot` now holds a `width` x `height` frame: hand it to the page.
    pub fn post_frame(&self, slot: usize, width: u32, height: u32, timestamp_us: u64) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        crate::sync::lock(&self.ring).post(slot, seq, Instant::now());
        let signal = FrameSignal {
            session: self.session,
            slot: u8::try_from(slot).unwrap_or(0),
            seq,
            width,
            height,
            timestamp_us,
        };
        self.send(frames::pack_signal(MSG_FRAME, &signal));
    }

    /// The source is gone (`MSG_ENDED`) or the capture failed (`MSG_FAILED`):
    /// the page ends the track.
    pub fn post_end(&self, kind: u8) {
        let signal = FrameSignal {
            session: self.session,
            slot: 0,
            seq: 0,
            width: 0,
            height: 0,
            timestamp_us: 0,
        };
        self.send(frames::pack_signal(kind, &signal));
    }

    fn send(&self, message: [u8; MSG_LEN]) {
        let mut outbox = crate::sync::lock(&self.outbox);
        // Only the newest frames matter; the ring already bounds this.
        while outbox.len() >= frames::SLOTS + 2 {
            outbox.pop_front();
        }
        outbox.push_back(message);
        drop(outbox);
        self.wake.notify_one();
    }

    fn on_page_message(&self, bytes: &[u8]) {
        match frames::parse_ack(bytes) {
            Some((frames::ACK_READY, _, _)) => crate::sync::lock(&self.ring).set_ready(),
            Some((_, slot, seq)) => {
                crate::sync::lock(&self.ring).release(slot, seq);
            }
            None => log::debug!("[host_capture] ignored a malformed page message"),
        }
    }
}

/// Why `pump` returned.
enum PumpEnd {
    /// The page closed the socket or went away.
    PageGone,
    /// The host asked the capture to stop.
    Stopped,
    /// The source went away or the capture failed, and the page was told.
    SourceEnded,
}

async fn pump(ws: crate::windows_app_audio::Ws, link: &Link) -> PumpEnd {
    let (mut tx, mut rx) = ws.split();
    loop {
        tokio::select! {
            _ = link.wake.notified() => {}
            msg = rx.next() => match msg {
                Some(Ok(Message::Binary(bytes))) => link.on_page_message(&bytes),
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return PumpEnd::PageGone,
                Some(Ok(_)) => {}
            },
            _ = tokio::time::sleep(STOP_POLL) => {}
        }
        let pending: Vec<_> = crate::sync::lock(&link.outbox).drain(..).collect();
        for message in pending {
            let last = message[0] != MSG_FRAME;
            if tx
                .send(Message::Binary(message.to_vec().into()))
                .await
                .is_err()
            {
                return PumpEnd::PageGone;
            }
            if last {
                let _ = tx.close().await;
                return PumpEnd::SourceEnded;
            }
        }
        if link.stopped() {
            let _ = tx.close().await;
            return PumpEnd::Stopped;
        }
    }
}

/// Serve the capture's one client; when the page goes away or never comes,
/// the capture is torn down (its buffers released on the UI thread).
async fn serve(listener: TcpListener, token: String, link: Arc<Link>, app: AppHandle) {
    let ws = accept_client(&listener, &token, ROUTE, CONNECT_TIMEOUT).await;
    drop(listener);
    let end = match ws {
        Some(ws) => pump(ws, &link).await,
        None => PumpEnd::PageGone,
    };
    // Torn down here too, so a capture that ended never waits on the page.
    if matches!(end, PumpEnd::PageGone | PumpEnd::SourceEnded) && !link.stopped() {
        link.request_stop();
        let session = link.session;
        // A separate task: tearing down aborts this one.
        tauri::async_runtime::spawn(async move {
            let state = app.state::<HostCaptureState>();
            stop_session(&state, session).await;
        });
    }
}

/// A running capture.
struct Session {
    link: Arc<Link>,
    thread: Option<std::thread::JoinHandle<()>>,
    server: JoinHandle<()>,
    window: WebviewWindow,
    started: Instant,
    capacity: usize,
}

/// Tauri state: the running captures by session id.
pub struct HostCaptureState {
    sessions: Mutex<HashMap<u32, Session>>,
    next: AtomicU32,
}

impl Default for HostCaptureState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            next: AtomicU32::new(1),
        }
    }
}

impl HostCaptureState {
    pub fn new() -> Self {
        Self::default()
    }
}

/// Stop session `id`: the capture thread first (it writes into the shared
/// buffers), then the socket, then the buffers on the UI thread. A stale id
/// is a no-op.
async fn stop_session(state: &HostCaptureState, id: u32) {
    let session = crate::sync::lock(&state.sessions).remove(&id);
    let Some(mut session) = session else {
        return;
    };
    session.link.request_stop();
    if let Some(thread) = session.thread.take() {
        let joined = tauri::async_runtime::spawn_blocking(move || thread.join()).await;
        if !matches!(joined, Ok(Ok(()))) {
            log::warn!("[host_capture] capture thread of session {id} did not end cleanly");
        }
    }
    session.server.abort();
    platform::close_buffers(&session.window, id);
    log::info!(
        "[host_capture] session {id} stopped after {} s",
        session.started.elapsed().as_secs()
    );
}

/// The oldest sessions past the cap, to stop before a new one starts.
fn sessions_over_cap(state: &HostCaptureState) -> Vec<u32> {
    let sessions = crate::sync::lock(&state.sessions);
    let mut ids: Vec<(Instant, u32)> = sessions.iter().map(|(id, s)| (s.started, *id)).collect();
    ids.sort();
    let excess = (ids.len() + 1).saturating_sub(MAX_SESSIONS);
    ids.into_iter().take(excess).map(|(_, id)| id).collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedHostCapture {
    pub session: u32,
    /// The frame socket.
    pub url: String,
    /// The size the frames go out at (the first frame's, or the source's
    /// fitted size when no frame came yet).
    pub width: u32,
    pub height: u32,
    /// Each shared buffer's size in bytes.
    pub capacity: usize,
}

/// What a capture is asked to deliver.
#[derive(Debug, Clone, Copy)]
pub struct CaptureParams {
    pub source: SourceId,
    pub fps: u32,
    pub max_width: u32,
    pub max_height: u32,
    pub cursor: bool,
}

/// Whether this PC can share through OwnCord's own picker (Windows 10 2004 or
/// later with Windows Graphics Capture).
#[tauri::command]
pub fn host_capture_available() -> bool {
    platform::available()
}

/// The screens and windows the picker lists, with thumbnails when asked.
/// Enumerating with thumbnails takes a few hundred milliseconds.
#[tauri::command]
pub async fn list_capture_sources(thumbnails: bool) -> Result<Vec<CaptureSource>, String> {
    if !platform::available() {
        return Err("unavailable".into());
    }
    tauri::async_runtime::spawn_blocking(move || platform::list_sources(thumbnails))
        .await
        .map_err(|_| "internal".to_string())?
}

/// Start capturing `source` at most `max_width` x `max_height` (0: the
/// encoder's limit) and `fps`, hand the page its shared buffers and return
/// the frame socket. Other captures keep running until stopped, so a Change
/// source can swap without a gap.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_host_capture(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, HostCaptureState>,
    source: String,
    fps: u32,
    max_width: u32,
    max_height: u32,
    cursor: Option<bool>,
) -> Result<StartedHostCapture, String> {
    if !platform::available() {
        return Err("unavailable".into());
    }
    let id = SourceId::parse(&source).ok_or_else(|| "not_found".to_string())?;
    let params = CaptureParams {
        source: id,
        fps: fps.clamp(1, 240),
        max_width,
        max_height,
        cursor: cursor.unwrap_or(true),
    };
    let src = tauri::async_runtime::spawn_blocking(move || platform::source_size(id))
        .await
        .map_err(|_| "internal".to_string())??;
    for old in sessions_over_cap(&state) {
        stop_session(&state, old).await;
    }
    let session = state.next.fetch_add(1, Ordering::Relaxed);
    let capacity = frames::slot_capacity(max_width, max_height);
    let buffers = platform::post_buffers(&window, session, capacity).await?;
    let link = Link::new(session);
    let started = start_server_and_thread(&app, &link, params, buffers).await;
    let (url, server, thread, first) = match started {
        Ok(parts) => parts,
        Err(e) => {
            link.request_stop();
            platform::close_buffers(&window, session);
            return Err(e);
        }
    };
    crate::sync::lock(&state.sessions).insert(
        session,
        Session {
            link,
            thread: Some(thread),
            server,
            window,
            started: Instant::now(),
            capacity,
        },
    );
    let (width, height) = match first {
        Some(size) => size,
        None => frames::fit_size(src.0, src.1, max_width, max_height),
    };
    log::info!(
        "[host_capture] session {session}: {} {}x{} -> {width}x{height} at {} fps",
        if matches!(id, SourceId::Screen { .. }) {
            "screen"
        } else {
            "window"
        },
        src.0,
        src.1,
        params.fps
    );
    Ok(StartedHostCapture {
        session,
        url,
        width,
        height,
        capacity,
    })
}

fn apply_update(state: &HostCaptureState, session: Option<u32>, next: Reconfigure) -> bool {
    let sessions = crate::sync::lock(&state.sessions);
    let target = match session {
        Some(id) => sessions.get(&id),
        None => sessions.values().max_by_key(|s| s.started),
    };
    let Some(active) = target else {
        return false;
    };
    if !update_fits(active.capacity, &next) {
        // A bigger box than the shared buffers were made for: the caller
        // restarts the capture with buffers for the new box.
        return false;
    }
    active.link.set_reconfigure(next);
    true
}

/// Whether `next`'s box fits buffers made for `capacity` bytes. Buffers are
/// sized for the whole box, not the source, so a window that grows within
/// the box never outgrows them.
fn update_fits(capacity: usize, next: &Reconfigure) -> bool {
    frames::slot_capacity(next.max_width, next.max_height) <= capacity
}

/// Update max dimensions, frame rate, and cursor visibility on the active host
/// capture session in-place without recreating WGC or shared buffers.
#[tauri::command]
pub fn update_host_capture(
    state: State<'_, HostCaptureState>,
    session: Option<u32>,
    fps: u32,
    max_width: u32,
    max_height: u32,
    cursor: Option<bool>,
) -> Result<bool, String> {
    if !platform::available() {
        return Ok(false);
    }
    let next = Reconfigure {
        max_width,
        max_height,
        fps: fps.clamp(1, 240),
        cursor: cursor.unwrap_or(true),
    };
    Ok(apply_update(&state, session, next))
}

type Started = (
    String,
    JoinHandle<()>,
    std::thread::JoinHandle<()>,
    Option<(u32, u32)>,
);

async fn start_server_and_thread(
    app: &AppHandle,
    link: &Arc<Link>,
    params: CaptureParams,
    buffers: Vec<platform::SharedSlot>,
) -> Result<Started, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("frame socket bind: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("frame socket address: {e}"))?
        .port();
    let token = random_token()?;
    let url = format!("ws://127.0.0.1:{port}/{token}/{ROUTE}");
    let (first_tx, first_rx) = std::sync::mpsc::channel::<Result<(u32, u32), String>>();
    let thread = {
        let link = link.clone();
        tauri::async_runtime::spawn_blocking(move || {
            platform::spawn_capture(params, link, buffers, first_tx)
        })
        .await
        .map_err(|_| "internal".to_string())??
    };
    let first =
        tauri::async_runtime::spawn_blocking(move || first_rx.recv_timeout(FIRST_FRAME_WAIT)).await;
    let first = match first {
        Ok(Ok(Ok(size))) => Some(size),
        Ok(Err(_)) => None,
        // The capture failed, or the wait itself could not run: the thread is
        // joined before the caller closes the buffers it writes into.
        failed => {
            link.request_stop();
            let _ = tauri::async_runtime::spawn_blocking(move || thread.join()).await;
            return Err(match failed {
                Ok(Ok(Err(e))) => e,
                _ => "internal".to_string(),
            });
        }
    };
    let server = tokio::spawn(serve(listener, token, link.clone(), app.clone()));
    Ok((url, server, thread, first))
}

/// Stop capture `session`; a stale id is a no-op.
#[tauri::command]
pub async fn stop_host_capture(
    state: State<'_, HostCaptureState>,
    session: u32,
) -> Result<(), String> {
    stop_session(&state, session).await;
    Ok(())
}

/// The app is quitting: stop every capture thread before the process tears
/// down, and leave the buffers to the exit (WebView2 may already be gone).
/// Runs on the UI thread.
pub fn shutdown(state: &HostCaptureState) {
    let sessions: Vec<Session> = crate::sync::lock(&state.sessions)
        .drain()
        .map(|(_, s)| s)
        .collect();
    for mut session in sessions {
        session.link.request_stop();
        if let Some(thread) = session.thread.take() {
            let _ = thread.join();
        }
        session.server.abort();
    }
    platform::forget_buffers();
}

/// Tell the page a capture ended on its own.
pub fn end_kind(failed: bool) -> u8 {
    if failed {
        MSG_FAILED
    } else {
        MSG_ENDED
    }
}

#[cfg(windows)]
use win as platform;

#[cfg(not(windows))]
mod platform {
    use super::{CaptureParams, CaptureSource, Link, SourceId};
    use std::sync::Arc;
    use tauri::WebviewWindow;

    pub struct SharedSlot;

    pub fn available() -> bool {
        false
    }

    pub fn list_sources(_thumbnails: bool) -> Result<Vec<CaptureSource>, String> {
        Err("unavailable".into())
    }

    pub fn source_size(_source: SourceId) -> Result<(u32, u32), String> {
        Err("unavailable".into())
    }

    pub async fn post_buffers(
        _window: &WebviewWindow,
        _session: u32,
        _capacity: usize,
    ) -> Result<Vec<SharedSlot>, String> {
        Err("unavailable".into())
    }

    pub fn close_buffers(_window: &WebviewWindow, _session: u32) {}

    pub fn forget_buffers() {}

    pub fn spawn_capture(
        _params: CaptureParams,
        _link: Arc<Link>,
        _buffers: Vec<SharedSlot>,
        _first: std::sync::mpsc::Sender<Result<(u32, u32), String>>,
    ) -> Result<std::thread::JoinHandle<()>, String> {
        Err("unavailable".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_posts_frames_only_into_slots_the_page_released() {
        let link = Link::new(4);
        assert_eq!(link.take_slot(), None, "the page has not said it is ready");
        link.on_page_message(&[frames::ACK_READY, 0, 0, 0, 0, 0, 0, 0]);
        let a = link.take_slot().unwrap();
        link.post_frame(a, 640, 360, 1);
        let sent = crate::sync::lock(&link.outbox).pop_back().unwrap();
        assert_eq!(sent[0], MSG_FRAME);
        assert_eq!(usize::from(sent[1]), a);
        let seq = u32::from_le_bytes(sent[8..12].try_into().unwrap());
        assert_eq!(u32::from_le_bytes(sent[4..8].try_into().unwrap()), 4);
        let b = link.take_slot().unwrap();
        link.abandon_slot(b);
        let c = link.take_slot().unwrap();
        link.post_frame(c, 640, 360, 2);
        let d = link.take_slot().unwrap();
        link.post_frame(d, 640, 360, 3);
        assert_eq!(link.take_slot(), None, "every slot is with the page");
        let mut release = [frames::ACK_RELEASE, a as u8, 0, 0, 0, 0, 0, 0];
        release[4..8].copy_from_slice(&seq.to_le_bytes());
        link.on_page_message(&release);
        assert_eq!(link.take_slot(), Some(a));
    }

    #[test]
    fn the_outbox_never_grows_past_the_ring() {
        let link = Link::new(1);
        for _ in 0..50 {
            link.post_end(MSG_ENDED);
        }
        assert!(crate::sync::lock(&link.outbox).len() <= frames::SLOTS + 2);
    }

    #[test]
    fn end_kinds() {
        assert_eq!(end_kind(true), MSG_FAILED);
        assert_eq!(end_kind(false), MSG_ENDED);
    }

    #[test]
    fn link_reconfigure_replaces_and_consumes_and_reports_free_slots() {
        let link = Link::new(7);
        let now = Instant::now();
        assert!(!link.has_free_slot(now));
        link.on_page_message(&[frames::ACK_READY, 0, 0, 0, 0, 0, 0, 0]);
        assert!(link.has_free_slot(now));

        let a = link.take_slot().unwrap();
        let b = link.take_slot().unwrap();
        let c = link.take_slot().unwrap();
        assert!(!link.has_free_slot(now));
        link.abandon_slot(a);
        assert!(link.has_free_slot(now));
        assert_eq!(link.take_slot(), Some(a));
        link.abandon_slot(a);
        link.abandon_slot(b);
        link.abandon_slot(c);

        assert_eq!(link.take_reconfigure(), None);
        link.set_reconfigure(Reconfigure {
            max_width: 1280,
            max_height: 720,
            fps: 15,
            cursor: true,
        });
        link.set_reconfigure(Reconfigure {
            max_width: 1920,
            max_height: 1080,
            fps: 60,
            cursor: false,
        });
        assert_eq!(
            link.take_reconfigure(),
            Some(Reconfigure {
                max_width: 1920,
                max_height: 1080,
                fps: 60,
                cursor: false,
            })
        );
        assert_eq!(link.take_reconfigure(), None);
    }

    #[test]
    fn apply_update_returns_false_without_sessions() {
        let state = HostCaptureState::new();
        assert!(!apply_update(
            &state,
            None,
            Reconfigure {
                max_width: 1920,
                max_height: 1080,
                fps: 30,
                cursor: true,
            }
        ));
    }

    fn box_update(max_width: u32, max_height: u32) -> Reconfigure {
        Reconfigure {
            max_width,
            max_height,
            fps: 30,
            cursor: true,
        }
    }

    #[test]
    fn update_fits_only_boxes_within_the_buffers() {
        let capacity = frames::slot_capacity(1920, 1080);
        assert!(update_fits(capacity, &box_update(1920, 1080)));
        assert!(update_fits(capacity, &box_update(1280, 720)));
        assert!(!update_fits(capacity, &box_update(2560, 1440)));
        assert!(
            !update_fits(capacity, &box_update(0, 0)),
            "0 means the 4K ceiling"
        );
    }

    #[test]
    fn buffers_for_a_box_hold_any_source_size_fitted_into_it() {
        // A shared window or screen can grow mid-share; every frame it can
        // produce under the box must still fit the start-time buffers.
        for (bw, bh) in [(1280, 720), (1920, 1080), (0, 0)] {
            let capacity = frames::slot_capacity(bw, bh);
            for (sw, sh) in [
                (800, 600),
                (1280, 700),
                (1920, 1080),
                (2560, 1440),
                (5120, 2880),
                (3440, 1440),
                (1080, 1920),
            ] {
                let (w, h) = frames::fit_size(sw, sh, bw, bh);
                assert!(
                    frames::nv12_bytes(w, h) <= capacity,
                    "{sw}x{sh} in box {bw}x{bh} -> {w}x{h} overflows {capacity}"
                );
            }
        }
    }
}
