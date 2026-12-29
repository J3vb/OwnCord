//! Windows per-app share audio: capture one application's sound with
//! WASAPI process loopback and stream it to the webview.
//!
//! WebView2 gives a shared *window* no sound (only a whole screen has system
//! loopback), so after the page learns which window the user picked it asks
//! this module to find the owning process, capture that process tree's audio
//! and serve it as 10 ms frames over a per-capture loopback WebSocket, the same
//! shape as the Linux frame socket (`native_voice/video.rs`): a random 256-bit
//! token in the path, one client, closed with the capture. Tauri IPC never
//! carries audio.
//!
//! The three commands exist on every target, so the TypeScript contract has one
//! shape: off Windows `app_audio_available` is `false` and `start_app_audio`
//! is `Err("unavailable")`. The pure parts (label parsing, picking the target
//! process, frame packing, the backlog policy, the socket server) build and are
//! tested everywhere; only the Win32/COM capture is `cfg(windows)`.
//!
//! Error codes of `start_app_audio`: `unavailable`, `not_window`,
//! `own_window`, `ancestor`, `not_found`, `ambiguous`, `activation_failed`,
//! `superseded` (a newer start or a stop overtook this one), `internal`.
//!
//! Music share adds `list_audio_apps`, `start_music_audio` and
//! `stop_music_audio` (see `music.rs`, with the same codes minus the window
//! ones): the same capture and socket, picked by app instead of by window, in
//! a second slot (`MusicAudioState`), so starting or stopping one never
//! touches the other. They exist on every target and answer "unavailable" off
//! Windows.
//!
//! Process loopback is measured on Windows 11 build 26200 only: a process and
//! its direct children count as the tree, also children started later, and
//! grandchildren do not. Other builds may count more, so every choice here has
//! to hold for the whole tree too. A shared window whose app plays from a
//! grandchild is followed there (`follow.rs`). Unverified on real hardware:
//! which label WebView2 gives a window, and that following.
#![cfg_attr(not(windows), allow(dead_code))]

mod follow;
mod icon_png;
pub mod music;
#[cfg(windows)]
mod windows_music;

pub use music::MusicAudioState;

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use tauri::{State, WebviewWindow};
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

/// Frames are 10 ms of 48 kHz stereo: 480 sample frames, 960 f32 values.
pub const FRAME_FRAMES: usize = 480;
pub const CHANNELS: usize = 2;
pub const SAMPLE_RATE: u32 = 48_000;
const FRAME_SAMPLES: usize = FRAME_FRAMES * CHANNELS;
/// One message on the socket: interleaved little-endian f32.
pub const FRAME_BYTES: usize = FRAME_SAMPLES * 4;
/// The backlog the socket may hold before the oldest frame is dropped: 200 ms.
pub const MAX_BACKLOG_FRAMES: usize = 20;
/// The first Windows build with `PROCESS_LOOPBACK` (Windows 10 2004).
const MIN_BUILD: u32 = 19041;
/// The capture thread looks at its stop flag at least this often.
const STOP_POLL: Duration = Duration::from_millis(100);
/// A capture whose page never connects is stopped after this long.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);

// ---------------------------------------------------------------------------
// Pure, cross-platform logic
// ---------------------------------------------------------------------------

/// Whether a Windows build number has process loopback capture.
pub fn build_supports_process_loopback(build: u32) -> bool {
    build >= MIN_BUILD
}

/// `window:<n>:<m>` (Chromium's window source id) -> `n`, the HWND.
pub fn parse_window_label(label: &str) -> Option<u64> {
    let mut parts = label.strip_prefix("window:")?.split(':');
    let (hwnd, id) = (parts.next()?, parts.next()?);
    if parts.next().is_some() || id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if hwnd.is_empty() || !hwnd.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    hwnd.parse().ok()
}

/// One top-level window as `EnumWindows` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowInfo {
    pub hwnd: u64,
    pub pid: u32,
    pub title: String,
    pub visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolveError {
    /// The window belongs to OwnCord's own process tree.
    OwnWindow,
    /// The window belongs to a process that OwnCord descends from (explorer,
    /// a terminal, a launcher). Its process tree contains OwnCord, so where
    /// Windows counts the whole tree a capture would echo the call to viewers.
    Ancestor,
    NotFound,
    /// Several windows share the title in different processes.
    Ambiguous,
}

impl ResolveError {
    pub fn code(self) -> &'static str {
        match self {
            Self::OwnWindow => "own_window",
            Self::Ancestor => "ancestor",
            Self::NotFound => "not_found",
            Self::Ambiguous => "ambiguous",
        }
    }
}

/// The process whose sound a shared window carries.
///
/// 1. A `window:<n>:<m>` label names HWND `n`: if `hwnd_pid(n)` finds a live
///    window, that is the answer, even when it turns out to be our own.
/// 2. Otherwise the label is a title: an exact match among visible windows
///    (a minimised window is still visible). One process wins even with
///    several windows; windows in different processes are ambiguous and we
///    give up rather than capture the wrong app.
///
/// The result is never in `own` (OwnCord's own process tree) nor in
/// `ancestors` (the processes OwnCord descends from): where process loopback
/// counts the target's whole tree, an ancestor's contains us.
pub fn pick_target_pid(
    label: &str,
    hwnd_pid: impl Fn(u64) -> Option<u32>,
    windows: &[WindowInfo],
    own: &HashSet<u32>,
    ancestors: &HashSet<u32>,
) -> Result<u32, ResolveError> {
    let checked = |pid: u32| {
        if own.contains(&pid) {
            Err(ResolveError::OwnWindow)
        } else if ancestors.contains(&pid) {
            Err(ResolveError::Ancestor)
        } else {
            Ok(pid)
        }
    };
    if let Some(pid) = parse_window_label(label).and_then(hwnd_pid) {
        return checked(pid);
    }
    if label.is_empty() {
        return Err(ResolveError::NotFound);
    }
    let mut pids = windows
        .iter()
        .filter(|w| w.visible && w.title == label)
        .map(|w| w.pid);
    let first = pids.next().ok_or(ResolveError::NotFound)?;
    if pids.any(|pid| pid != first) {
        return Err(ResolveError::Ambiguous);
    }
    checked(first)
}

/// The window class of a Store (UWP) app's top-level frame. The frame is
/// drawn by ApplicationFrameHost; the app runs in its own process, which owns
/// a [`UWP_APP_CLASS`] window inside the frame.
const UWP_FRAME_CLASS: &str = "ApplicationFrameWindow";
/// The window class of a Store app's own window, inside its frame.
const UWP_APP_CLASS: &str = "Windows.UI.Core.CoreWindow";

/// The process whose sound a window owned by `pid`, of window class `class`,
/// plays. For a Store app's frame it is the process of the app window inside
/// it (`children`: each window inside the frame as (class, owner pid), read
/// only for a frame); `None` when there is none, as for an app Windows
/// suspended, so the share reports the app as not found instead of capturing
/// the frame host's silence. Any other window plays from its owner.
pub fn window_sound_pid(
    class: &str,
    pid: u32,
    children: impl FnOnce() -> Vec<(String, u32)>,
) -> Option<u32> {
    if class != UWP_FRAME_CLASS {
        return Some(pid);
    }
    children()
        .into_iter()
        .find(|(child_class, owner)| child_class == UWP_APP_CLASS && *owner != pid && *owner != 0)
        .map(|(_, owner)| owner)
}

/// Whether `parent` really is `child`'s parent. Windows keeps a child's
/// parent id after that parent exits and later gives the id to a new process,
/// which was created after the child. `created` gives a process's creation
/// time. While either time is unknown (a process that cannot be opened) the
/// link stands as recorded: kept wrongly it only refuses a share, while
/// dropped wrongly it could let a capture include OwnCord's own sound.
fn parent_link_holds(child: u32, parent: u32, created: &impl Fn(u32) -> Option<u64>) -> bool {
    match (created(child), created(parent)) {
        (Some(child_at), Some(parent_at)) => parent_at <= child_at,
        _ => true,
    }
}

/// The processes `own_pid` descends from (parent, grandparent, ...), not
/// `own_pid` itself. Hop-capped and cycle-safe, and the climb stops at a
/// parent id that names a newer process ([`parent_link_holds`]).
pub fn own_process_ancestors(
    own_pid: u32,
    parent_of: &HashMap<u32, u32>,
    created: impl Fn(u32) -> Option<u64>,
) -> HashSet<u32> {
    let mut ancestors = HashSet::new();
    let mut current = own_pid;
    for _ in 0..64 {
        match parent_of.get(&current) {
            Some(&parent)
                if parent != 0
                    && parent != own_pid
                    && parent != current
                    && parent_link_holds(current, parent, &created)
                    && ancestors.insert(parent) =>
            {
                current = parent;
            }
            _ => break,
        }
    }
    ancestors
}

/// `own_pid` and every process descended from it, given a pid -> parent pid
/// map (a Toolhelp snapshot on Windows). The walk goes down from `own_pid`
/// and visits each process once, so a stale parent id that closes a cycle
/// cannot loop, and it does not follow a parent id that names a process newer
/// than the child ([`parent_link_holds`]).
pub fn own_process_tree(
    own_pid: u32,
    parent_of: &HashMap<u32, u32>,
    created: impl Fn(u32) -> Option<u64>,
) -> HashSet<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&child, &parent) in parent_of {
        if child != parent {
            children.entry(parent).or_default().push(child);
        }
    }
    let mut tree = HashSet::from([own_pid]);
    let mut pending = vec![own_pid];
    while let Some(parent) = pending.pop() {
        for &child in children.get(&parent).into_iter().flatten() {
            if !tree.contains(&child) && parent_link_holds(child, parent, &created) {
                tree.insert(child);
                pending.push(child);
            }
        }
    }
    tree
}

/// The process whose sound a shared screen leaves out: WebView2's browser
/// process, `browser_pid`.
///
/// OwnCord's sound is played by WebView2's audio service, a child of that
/// browser process, which is itself a child of OwnCord (`own_pid`). Windows
/// (measured on 11 build 26200) counts only a process and its direct children
/// as the tree of a process loopback, so leaving out OwnCord's own process
/// would keep the call in the share. Without a browser process to name there
/// is no safe capture: the share goes on without sound.
pub fn screen_exclude_pid(own_pid: u32, browser_pid: Option<u32>) -> Result<u32, String> {
    match browser_pid {
        Some(pid) if pid != 0 && pid != own_pid => Ok(pid),
        _ => Err("internal".into()),
    }
}

/// One 10 ms frame (480 stereo f32 frames, interleaved) as a socket message,
/// or `None` when `samples` is not exactly 960 values.
pub fn pack_frame(samples: &[f32]) -> Option<Vec<u8>> {
    if samples.len() != FRAME_SAMPLES {
        return None;
    }
    let mut out = Vec::with_capacity(FRAME_BYTES);
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    Some(out)
}

/// Cuts the capture client's arbitrarily sized packets into 10 ms frames.
#[derive(Default)]
pub struct Framer {
    pending: Vec<f32>,
}

impl Framer {
    /// Add interleaved stereo samples; `emit` gets each completed frame.
    pub fn push(&mut self, samples: &[f32], mut emit: impl FnMut(Vec<u8>)) {
        self.pending.extend_from_slice(samples);
        let mut done = 0;
        while self.pending.len() - done >= FRAME_SAMPLES {
            if let Some(frame) = pack_frame(&self.pending[done..done + FRAME_SAMPLES]) {
                emit(frame);
            }
            done += FRAME_SAMPLES;
        }
        self.pending.drain(..done);
    }

    /// `frames` sample frames of silence (a packet flagged SILENT).
    pub fn push_silence(&mut self, frames: usize, emit: impl FnMut(Vec<u8>)) {
        self.push(&vec![0.0; frames * CHANNELS], emit);
    }
}

/// Frames waiting for the socket. Past 200 ms the oldest are dropped, so a
/// slow page loses sound from the past instead of delaying all that follows.
#[derive(Default)]
pub struct Backlog {
    frames: VecDeque<Vec<u8>>,
}

impl Backlog {
    /// Queue a frame; returns how many old frames it displaced.
    pub fn push(&mut self, frame: Vec<u8>) -> usize {
        self.frames.push_back(frame);
        let mut dropped = 0;
        while self.frames.len() > MAX_BACKLOG_FRAMES {
            self.frames.pop_front();
            dropped += 1;
        }
        dropped
    }

    pub fn pop(&mut self) -> Option<Vec<u8>> {
        self.frames.pop_front()
    }

    pub fn clear(&mut self) {
        self.frames.clear();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.frames.len()
    }
}

// ---------------------------------------------------------------------------
// The capture session: shared state, loopback socket, Tauri state
// ---------------------------------------------------------------------------

/// What the capture thread and the socket task share.
pub struct Shared {
    stop: AtomicBool,
    backlog: Mutex<Backlog>,
    wake: Notify,
}

impl Shared {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            stop: AtomicBool::new(false),
            backlog: Mutex::new(Backlog::default()),
            wake: Notify::new(),
        })
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    fn request_stop(&self) {
        self.stop.store(true, Ordering::Release);
    }

    /// Called by the capture thread for each finished frame.
    fn push_frame(&self, frame: Vec<u8>) {
        let dropped = crate::sync::lock(&self.backlog).push(frame);
        if dropped > 0 {
            log::debug!("[app_audio] socket backed up, dropped {dropped} old frame(s)");
        }
        self.wake.notify_one();
    }

    fn pop_frame(&self) -> Option<Vec<u8>> {
        crate::sync::lock(&self.backlog).pop()
    }

    fn clear(&self) {
        crate::sync::lock(&self.backlog).clear();
    }
}

pub(crate) fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "no system randomness for the app audio token".to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether a request path is `/<token>/<route>`.
pub(crate) fn route_ok(path: &str, token: &str, route_name: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    let mut parts = rest.splitn(3, '/');
    let (Some(given), Some(route), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    constant_time_eq(given.as_bytes(), token.as_bytes()) && route == route_name
}

pub(crate) type Ws = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

// The handshake callback's error type is tungstenite's `ErrorResponse`, a
// full HTTP response; its size is not ours to choose.
#[allow(clippy::result_large_err)]
async fn handshake(stream: tokio::net::TcpStream, token: &str, route: &str) -> Option<Ws> {
    let authorize = |req: &Request, resp: Response| {
        if route_ok(req.uri().path(), token, route) {
            Ok(resp)
        } else {
            let mut refused = ErrorResponse::new(None);
            *refused.status_mut() = StatusCode::FORBIDDEN;
            Err(refused)
        }
    };
    // The path carries the token: never log it.
    match tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        tokio_tungstenite::accept_hdr_async(stream, authorize),
    )
    .await
    {
        Ok(Ok(ws)) => Some(ws),
        _ => {
            log::debug!("[{route}] socket handshake refused");
            None
        }
    }
}

/// Accept the one authorised client on `route` before `timeout` runs out.
/// None when accepting failed or nobody came in time (logged under `route`).
pub(crate) async fn accept_client(
    listener: &TcpListener,
    token: &str,
    route: &str,
    timeout: std::time::Duration,
) -> Option<Ws> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match tokio::time::timeout_at(deadline, listener.accept()).await {
            Ok(Ok((stream, _))) => {
                if let Some(ws) = handshake(stream, token, route).await {
                    return Some(ws);
                }
            }
            Ok(Err(e)) => {
                log::warn!("[{route}] socket accept: {e}");
                return None;
            }
            Err(_) => {
                log::info!("[{route}] no client connected, stopping");
                return None;
            }
        }
    }
}

/// Accept the one authorised client, then pump frames to it until it goes
/// away. Either way the capture is told to stop.
async fn serve(listener: TcpListener, token: String, shared: Arc<Shared>) {
    let Some(ws) = accept_client(&listener, &token, "app-audio", CONNECT_TIMEOUT).await else {
        shared.request_stop();
        return;
    };
    // One client only. Frames from before it connected are stale.
    drop(listener);
    shared.clear();
    pump(ws, &shared).await;
    shared.request_stop();
}

async fn pump(ws: Ws, shared: &Shared) {
    let (mut tx, mut rx) = ws.split();
    loop {
        tokio::select! {
            _ = shared.wake.notified() => {}
            msg = rx.next() => match msg {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => continue,
            },
            _ = tokio::time::sleep(STOP_POLL) => {}
        }
        if shared.stopped() {
            return;
        }
        while let Some(frame) = shared.pop_frame() {
            if tx.send(Message::Binary(frame.into())).await.is_err() {
                return;
            }
        }
    }
}

/// Bind the loopback listener and serve it. Returns the URL for the webview
/// and the server task.
async fn spawn_server(shared: Arc<Shared>) -> Result<(String, JoinHandle<()>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("app audio socket bind: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("app audio socket address: {e}"))?
        .port();
    let token = random_token()?;
    let url = format!("ws://127.0.0.1:{port}/{token}/app-audio");
    let task = tokio::spawn(serve(listener, token, shared));
    Ok((url, task))
}

/// A running capture: the thread, its shared state and the socket task.
/// Dropping it stops everything; the join waits at most one stop poll, or for
/// the activation of a process the capture is moving to.
pub struct Capture {
    shared: Arc<Shared>,
    thread: Option<std::thread::JoinHandle<()>>,
    server: JoinHandle<()>,
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.shared.request_stop();
        self.server.abort();
        if let Some(thread) = self.thread.take() {
            if thread.join().is_err() {
                log::warn!("[app_audio] capture thread panicked");
            }
        }
    }
}

/// The single capture slot with an epoch, so the last *call* wins, not the
/// last start to finish. `begin` and `cancel` bump the epoch; `install` only
/// succeeds for the epoch its start was given, so a slow start that a newer
/// start or a stop overtook is rejected instead of replacing the newer one.
pub struct Slot<T> {
    epoch: u64,
    current: Option<T>,
}

impl<T> Default for Slot<T> {
    fn default() -> Self {
        Self {
            epoch: 0,
            current: None,
        }
    }
}

impl<T> Slot<T> {
    /// A start begins: supersede everything earlier and take the running
    /// capture, which the caller stops. Returns this start's epoch.
    pub fn begin(&mut self) -> (u64, Option<T>) {
        self.epoch += 1;
        (self.epoch, self.current.take())
    }

    /// A stop: supersede in-flight starts and take the running capture.
    pub fn cancel(&mut self) -> Option<T> {
        self.epoch += 1;
        self.current.take()
    }

    pub fn is_current(&self, epoch: u64) -> bool {
        self.epoch == epoch
    }

    /// Install a finished start. A superseded one gets its item back.
    pub fn install(&mut self, epoch: u64, item: T) -> Result<Option<T>, T> {
        if self.epoch == epoch {
            Ok(self.current.replace(item))
        } else {
            Err(item)
        }
    }
}

/// Tauri state: at most one screen-share capture at a time.
#[derive(Default)]
pub struct AppAudioState(Mutex<Slot<Capture>>);

impl AppAudioState {
    pub fn new() -> Self {
        Self::default()
    }

    fn slot(&self) -> &Mutex<Slot<Capture>> {
        &self.0
    }
}

/// Stop a capture off the async runtime: its thread join blocks.
async fn stop_capture(capture: Option<Capture>) {
    if let Some(capture) = capture {
        if tauri::async_runtime::spawn_blocking(move || drop(capture))
            .await
            .is_err()
        {
            log::warn!("[app_audio] stopping a capture failed");
        }
    }
}

#[derive(Debug, Serialize)]
pub struct StartedAppAudio {
    pub url: String,
}

/// Whether this machine can capture one app's sound.
#[tauri::command]
pub fn app_audio_available() -> bool {
    platform::available()
}

/// Start capturing the sound of the app that owns the shared window `label`.
/// A running capture is stopped first. `surface` is the share's
/// `displaySurface`: a `"window"` shares its app's sound, and a `"monitor"`
/// (only OwnCord's own capture asks for one; Chromium brings its own screen
/// sound) shares every sound except OwnCord's own ([`screen_exclude_pid`]).
#[tauri::command]
pub async fn start_app_audio(
    window: WebviewWindow,
    state: State<'_, AppAudioState>,
    label: String,
    surface: String,
) -> Result<StartedAppAudio, String> {
    if surface != "window" && surface != "monitor" {
        return Err("not_window".into());
    }
    if !platform::available() {
        return Err("unavailable".into());
    }
    let url = if surface == "monitor" {
        start_in_slot(
            state.slot(),
            move || screen_exclude_pid(std::process::id(), platform::browser_pid(&window)),
            platform::spawn_capture_excluding,
        )
        .await?
    } else {
        start_in_slot(
            state.slot(),
            move || platform::resolve_pid(&label),
            platform::spawn_capture_window,
        )
        .await?
    };
    Ok(StartedAppAudio { url })
}

/// Stop the running capture, if any.
#[tauri::command]
pub async fn stop_app_audio(state: State<'_, AppAudioState>) -> Result<(), String> {
    stop_in_slot(state.slot()).await;
    Ok(())
}

/// Stop the capture in `slot`, if any, and supersede a start in flight on it.
async fn stop_in_slot(slot: &Mutex<Slot<Capture>>) {
    let old = crate::sync::lock(slot).cancel();
    stop_capture(old).await;
}

/// Start a capture in `slot` for the pid `resolve` finds, and return the
/// loopback socket URL. The slot's running capture is stopped first, and any
/// start still in flight on the same slot is superseded. Other slots are not
/// touched.
async fn start_in_slot(
    slot: &Mutex<Slot<Capture>>,
    resolve: impl FnOnce() -> Result<u32, String> + Send + 'static,
    spawn: impl FnOnce(u32, Arc<Shared>) -> Result<std::thread::JoinHandle<()>, String> + Send + 'static,
) -> Result<String, String> {
    // A fast change of source: the old capture and its socket go first.
    let (epoch, old) = crate::sync::lock(slot).begin();
    stop_capture(old).await;
    let pid = tauri::async_runtime::spawn_blocking(resolve)
        .await
        .map_err(|_| "internal".to_string())??;
    if !crate::sync::lock(slot).is_current(epoch) {
        return Err("superseded".into());
    }
    let shared = Shared::new();
    let (url, server) = spawn_server(shared.clone()).await.map_err(|e| {
        log::warn!("[app_audio] {e}");
        "internal".to_string()
    })?;
    let thread = {
        let shared = shared.clone();
        tauri::async_runtime::spawn_blocking(move || spawn(pid, shared))
            .await
            .map_err(|_| "internal".to_string())
            .and_then(|started| started)
    };
    let thread = match thread {
        Ok(thread) => thread,
        Err(code) => {
            shared.request_stop();
            server.abort();
            return Err(code);
        }
    };
    let capture = Capture {
        shared,
        thread: Some(thread),
        server,
    };
    // Install only if no newer start or stop overtook this one; either way the
    // capture that loses is dropped outside the lock.
    let installed = crate::sync::lock(slot).install(epoch, capture);
    match installed {
        Ok(previous) => {
            stop_capture(previous).await;
            Ok(url)
        }
        Err(superseded) => {
            stop_capture(Some(superseded)).await;
            Err("superseded".into())
        }
    }
}

// ---------------------------------------------------------------------------
// Platform seam
// ---------------------------------------------------------------------------

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn available() -> bool {
        false
    }

    pub fn resolve_pid(_label: &str) -> Result<u32, String> {
        Err("unavailable".into())
    }

    pub fn browser_pid(_window: &WebviewWindow) -> Option<u32> {
        None
    }

    pub fn resolve_music_pid(_pid: u32, _listed: Option<String>) -> Result<u32, String> {
        Err("unavailable".into())
    }

    pub fn list_apps() -> Result<super::music::Listing, String> {
        Err("unavailable".into())
    }

    pub fn spawn_capture(
        _pid: u32,
        _shared: Arc<Shared>,
    ) -> Result<std::thread::JoinHandle<()>, String> {
        Err("unavailable".into())
    }

    pub fn spawn_capture_window(
        _pid: u32,
        _shared: Arc<Shared>,
    ) -> Result<std::thread::JoinHandle<()>, String> {
        Err("unavailable".into())
    }

    pub fn spawn_capture_excluding(
        _pid: u32,
        _shared: Arc<Shared>,
    ) -> Result<std::thread::JoinHandle<()>, String> {
        Err("unavailable".into())
    }
}

#[cfg(windows)]
pub(crate) use icon_png::base64 as base64_encode;
#[cfg(windows)]
use windows_impl as platform;
#[cfg(windows)]
pub(crate) use windows_impl::own_tree;
#[cfg(windows)]
pub(crate) use windows_music::exe_icon_url;

// COM method names keep their Win32 spelling (the interface macro takes no
// attributes of its own).
#[cfg(windows)]
#[allow(non_snake_case)]
mod windows_impl;

#[cfg(test)]
mod tests {
    use super::*;

    fn win(hwnd: u64, pid: u32, title: &str, visible: bool) -> WindowInfo {
        WindowInfo {
            hwnd,
            pid,
            title: title.into(),
            visible,
        }
    }

    fn none(_: u64) -> Option<u32> {
        None
    }

    #[test]
    fn parses_window_labels() {
        assert_eq!(parse_window_label("window:263538:0"), Some(263538));
        assert_eq!(parse_window_label("window:1:12"), Some(1));
        for bad in [
            "",
            "window:",
            "window:12",
            "window::0",
            "window:12:",
            "window:x:0",
            "window:12:y",
            "window:12:0:1",
            "screen:1:0",
            "Notepad",
            "window:99999999999999999999999:0",
        ] {
            assert_eq!(parse_window_label(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn hwnd_label_wins_over_title() {
        let windows = [win(10, 100, "window:10:0", true), win(11, 200, "x", true)];
        let own = HashSet::new();
        let pid = pick_target_pid(
            "window:11:0",
            |h| (h == 11).then_some(300),
            &windows,
            &own,
            &HashSet::new(),
        );
        assert_eq!(pid, Ok(300));
    }

    #[test]
    fn dead_hwnd_falls_back_to_title() {
        let windows = [win(10, 100, "window:10:0", true)];
        let pid = pick_target_pid(
            "window:10:0",
            none,
            &windows,
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(pid, Ok(100));
    }

    #[test]
    fn unresolved_label_is_not_found() {
        let windows = [win(10, 100, "Notepad", true)];
        let own = HashSet::new();
        assert_eq!(
            pick_target_pid("window:5:0", none, &windows, &own, &HashSet::new()),
            Err(ResolveError::NotFound)
        );
        assert_eq!(
            pick_target_pid("", none, &windows, &own, &HashSet::new()),
            Err(ResolveError::NotFound)
        );
    }

    #[test]
    fn title_must_match_exactly_and_be_visible() {
        let windows = [
            win(1, 100, "Notepad", false),
            win(2, 101, "Notepad - Untitled", true),
            win(3, 102, "notepad", true),
        ];
        assert_eq!(
            pick_target_pid("Notepad", none, &windows, &HashSet::new(), &HashSet::new()),
            Err(ResolveError::NotFound)
        );
    }

    #[test]
    fn same_pid_windows_are_not_ambiguous() {
        let windows = [
            win(1, 100, "Doc", true),
            win(2, 100, "Doc", true),
            win(3, 100, "Doc", false),
        ];
        assert_eq!(
            pick_target_pid("Doc", none, &windows, &HashSet::new(), &HashSet::new()),
            Ok(100)
        );
    }

    #[test]
    fn different_pids_give_up() {
        let windows = [win(1, 100, "Doc", true), win(2, 200, "Doc", true)];
        assert_eq!(
            pick_target_pid("Doc", none, &windows, &HashSet::new(), &HashSet::new()),
            Err(ResolveError::Ambiguous)
        );
    }

    #[test]
    fn a_hidden_twin_does_not_cause_ambiguity() {
        let windows = [win(1, 100, "Doc", true), win(2, 200, "Doc", false)];
        assert_eq!(
            pick_target_pid("Doc", none, &windows, &HashSet::new(), &HashSet::new()),
            Ok(100)
        );
    }

    #[test]
    fn never_the_own_process_tree() {
        let own = HashSet::from([7, 8]);
        let windows = [win(1, 8, "OwnCord", true)];
        assert_eq!(
            pick_target_pid("OwnCord", none, &windows, &own, &HashSet::new()),
            Err(ResolveError::OwnWindow)
        );
        assert_eq!(
            pick_target_pid("window:1:0", |_| Some(7), &windows, &own, &HashSet::new()),
            Err(ResolveError::OwnWindow)
        );
        // An own twin among other processes is ambiguous, never picked.
        let twins = [win(1, 8, "Doc", true), win(2, 200, "Doc", true)];
        assert_eq!(
            pick_target_pid("Doc", none, &twins, &own, &HashSet::new()),
            Err(ResolveError::Ambiguous)
        );
    }

    #[test]
    fn never_an_ancestor_of_ours() {
        // own 7 was launched by explorer 3, itself under 1.
        let parents = HashMap::from([(7, 3), (3, 1), (1, 0), (50, 3)]);
        let ancestors = own_process_ancestors(7, &parents, unknown);
        assert_eq!(ancestors, HashSet::from([3, 1]));
        let own = own_process_tree(7, &parents, unknown);
        let windows = [win(1, 3, "Explorer", true), win(2, 50, "Sibling", true)];
        assert_eq!(
            pick_target_pid("Explorer", none, &windows, &own, &ancestors),
            Err(ResolveError::Ancestor)
        );
        assert_eq!(
            pick_target_pid("window:1:0", |_| Some(3), &windows, &own, &ancestors),
            Err(ResolveError::Ancestor)
        );
        // A sibling is neither ours nor an ancestor.
        assert_eq!(
            pick_target_pid("Sibling", none, &windows, &own, &ancestors),
            Ok(50)
        );
    }

    /// No process's creation time can be read.
    fn unknown(_: u32) -> Option<u64> {
        None
    }

    /// Creation times by pid; a pid not listed cannot be opened.
    fn born(times: &[(u32, u64)]) -> impl Fn(u32) -> Option<u64> + '_ {
        move |pid| times.iter().find(|(p, _)| *p == pid).map(|&(_, at)| at)
    }

    #[test]
    fn a_parent_created_after_its_child_is_a_reused_id() {
        // OwnCord 7 (created at 10) was started by explorer 3 (at 5). 3's
        // recorded parent 9 is long gone and its id now names a browser
        // created at 50, which descends from 1.
        let parents = HashMap::from([(7, 3), (3, 9), (9, 1), (1, 0)]);
        let times = [(1, 1), (3, 5), (7, 10), (9, 50)];
        let ancestors = own_process_ancestors(7, &parents, born(&times));
        assert_eq!(ancestors, HashSet::from([3]));
        let own = own_process_tree(7, &parents, born(&times));
        let browser = [win(1, 9, "Video", true)];
        assert_eq!(
            pick_target_pid("window:1:0", |_| Some(9), &browser, &own, &ancestors),
            Ok(9)
        );
        // A link whose times cannot both be read stays as recorded.
        let partly = born(&[(3, 5), (7, 10)]);
        assert_eq!(
            own_process_ancestors(7, &parents, partly),
            HashSet::from([3, 9, 1])
        );
        // A parent created in the same tick as its child is its parent.
        assert_eq!(
            own_process_ancestors(7, &parents, born(&[(3, 10), (7, 10)])),
            HashSet::from([3, 9, 1])
        );
    }

    #[test]
    fn an_app_whose_parent_id_was_reused_by_owncord_is_not_its_child() {
        // App 20 (created at 4) and its child 21 outlived their parent, whose
        // id 8 now names one of OwnCord's processes (created at 12).
        let parents = HashMap::from([(8, 7), (20, 8), (21, 20), (7, 3)]);
        let times = [(3, 1), (7, 10), (8, 12), (20, 4), (21, 6)];
        assert_eq!(
            own_process_tree(7, &parents, born(&times)),
            HashSet::from([7, 8])
        );
        // Without the times the links stand.
        assert_eq!(
            own_process_tree(7, &parents, unknown),
            HashSet::from([7, 8, 20, 21])
        );
    }

    #[test]
    fn a_store_app_window_plays_from_its_app_process() {
        let frame = "ApplicationFrameWindow";
        let title_bar = || ("ApplicationFrameTitleBarWindow".to_string(), 100);
        let core = |pid: u32| ("Windows.UI.Core.CoreWindow".to_string(), pid);
        // The frame belongs to ApplicationFrameHost (100); the app (300) owns
        // the CoreWindow inside it.
        assert_eq!(
            window_sound_pid(frame, 100, || vec![title_bar(), core(300)]),
            Some(300)
        );
        // No CoreWindow of another process (the app is suspended or not yet
        // drawn): nothing to capture, so the share reports it.
        assert_eq!(
            window_sound_pid(frame, 100, || vec![title_bar(), core(100)]),
            None
        );
        assert_eq!(window_sound_pid(frame, 100, Vec::new), None);
        assert_eq!(
            window_sound_pid(frame, 100, || vec![("Other".to_string(), 300)]),
            None
        );
        // Any other window plays from its owner; its children are not read.
        assert_eq!(
            window_sound_pid("Chrome_WidgetWin_1", 200, || panic!("children read")),
            Some(200)
        );
        // A frame the app cannot be found in gives not_found.
        assert_eq!(
            pick_target_pid(
                "window:1:0",
                |_| window_sound_pid(frame, 100, Vec::new),
                &[],
                &HashSet::new(),
                &HashSet::new()
            ),
            Err(ResolveError::NotFound)
        );
    }

    #[test]
    fn ancestors_survive_cycles_and_roots() {
        let cyc = HashMap::from([(7, 3), (3, 7)]);
        assert_eq!(own_process_ancestors(7, &cyc, unknown), HashSet::from([3]));
        let cyc2 = HashMap::from([(7, 3), (3, 4), (4, 3)]);
        assert_eq!(
            own_process_ancestors(7, &cyc2, unknown),
            HashSet::from([3, 4])
        );
        assert!(own_process_ancestors(7, &HashMap::new(), unknown).is_empty());
        assert!(own_process_ancestors(7, &HashMap::from([(7, 0)]), unknown).is_empty());
    }

    #[test]
    fn a_late_start_does_not_replace_a_newer_one() {
        let mut slot = Slot::<&str>::default();
        let (a, old) = slot.begin();
        assert_eq!(old, None);
        let (b, _) = slot.begin();
        assert!(!slot.is_current(a));
        assert_eq!(slot.install(b, "B"), Ok(None));
        // A finishes late: rejected, B stays.
        assert_eq!(slot.install(a, "A"), Err("A"));
        assert_eq!(slot.begin().1, Some("B"));
    }

    #[test]
    fn a_start_overtaken_by_a_stop_is_superseded() {
        let mut slot = Slot::<&str>::default();
        let (a, _) = slot.begin();
        assert_eq!(slot.cancel(), None);
        assert_eq!(slot.install(a, "A"), Err("A"));
        assert_eq!(slot.cancel(), None);
    }

    #[test]
    fn a_new_start_takes_the_running_capture_to_stop_it() {
        let mut slot = Slot::<&str>::default();
        let (a, _) = slot.begin();
        assert_eq!(slot.install(a, "A"), Ok(None));
        let (b, old) = slot.begin();
        assert_eq!(old, Some("A"));
        assert_eq!(slot.install(b, "B"), Ok(None));
        assert_eq!(slot.cancel(), Some("B"));
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(ResolveError::Ancestor.code(), "ancestor");
        assert_eq!(ResolveError::OwnWindow.code(), "own_window");
        assert_eq!(ResolveError::NotFound.code(), "not_found");
        assert_eq!(ResolveError::Ambiguous.code(), "ambiguous");
    }

    #[test]
    fn a_shared_screen_leaves_out_the_process_that_plays_owncords_sound() {
        // OwnCord 7 -> WebView2 browser 8 -> audio service 9; player 20.
        let parents = HashMap::from([(7, 3), (8, 7), (9, 8), (20, 3)]);
        let excluded = screen_exclude_pid(7, Some(8)).unwrap();
        // What Windows leaves out: the process and its direct children.
        let left_out = |pid: u32| pid == excluded || parents.get(&pid) == Some(&excluded);
        assert!(left_out(9), "OwnCord's sound would be in the share");
        assert!(!left_out(20));
    }

    #[test]
    fn a_shared_screen_has_no_sound_without_a_browser_process() {
        for unknown in [None, Some(0), Some(7)] {
            assert_eq!(screen_exclude_pid(7, unknown), Err("internal".to_string()));
        }
    }

    #[test]
    fn process_tree_follows_parent_chains() {
        // 1 -> 2 -> 3 -> 4 descend from 1; 10 -> 11 and 20 do not.
        let parents = HashMap::from([(2, 1), (3, 2), (4, 3), (11, 10), (10, 0), (20, 1000)]);
        let tree = own_process_tree(1, &parents, unknown);
        assert_eq!(tree, HashSet::from([1, 2, 3, 4]));
    }

    #[test]
    fn process_tree_survives_cycles_and_self_parents() {
        let parents = HashMap::from([(5, 6), (6, 5), (0, 0), (9, 9), (2, 1)]);
        assert_eq!(
            own_process_tree(1, &parents, unknown),
            HashSet::from([1, 2])
        );
    }

    #[test]
    fn packs_a_frame_little_endian() {
        let mut samples = vec![0.0f32; FRAME_SAMPLES];
        samples[0] = 1.0;
        samples[1] = -0.5;
        samples[FRAME_SAMPLES - 1] = 0.25;
        let frame = pack_frame(&samples).unwrap();
        assert_eq!(frame.len(), 3_840);
        assert_eq!(&frame[0..4], &1.0f32.to_le_bytes());
        assert_eq!(&frame[4..8], &(-0.5f32).to_le_bytes());
        assert_eq!(&frame[3_836..], &0.25f32.to_le_bytes());
    }

    #[test]
    fn rejects_frames_of_the_wrong_length() {
        assert!(pack_frame(&[0.0; 959]).is_none());
        assert!(pack_frame(&[0.0; 961]).is_none());
        assert!(pack_frame(&[]).is_none());
    }

    #[test]
    fn framer_cuts_uneven_packets_into_frames() {
        let mut framer = Framer::default();
        let mut frames = Vec::new();
        // 441 sample frames (a 44.1 kHz-style packet) x 3 = 1323: two frames
        // of 480 and 363 left over.
        for _ in 0..3 {
            framer.push(&vec![0.5; 441 * CHANNELS], |f| frames.push(f));
        }
        assert_eq!(frames.len(), 2);
        assert!(frames.iter().all(|f| f.len() == FRAME_BYTES));
        framer.push_silence(117, |f| frames.push(f));
        assert_eq!(frames.len(), 3);
        // The third frame is 363 audible frames then 117 silent ones.
        let last = &frames[2];
        assert_eq!(&last[..4], &0.5f32.to_le_bytes());
        assert_eq!(&last[FRAME_BYTES - 4..], &0.0f32.to_le_bytes());
    }

    #[test]
    fn backlog_drops_the_oldest_beyond_200_ms() {
        let mut backlog = Backlog::default();
        for i in 0..MAX_BACKLOG_FRAMES {
            assert_eq!(backlog.push(vec![i as u8]), 0);
        }
        assert_eq!(backlog.len(), 20);
        assert_eq!(backlog.push(vec![20]), 1);
        assert_eq!(backlog.push(vec![21]), 1);
        assert_eq!(backlog.len(), 20);
        assert_eq!(backlog.pop(), Some(vec![2]));
    }

    #[test]
    fn availability_needs_build_19041() {
        assert!(!build_supports_process_loopback(19040));
        assert!(build_supports_process_loopback(19041));
        assert!(build_supports_process_loopback(26100));
    }

    #[test]
    fn route_requires_the_token_and_the_route() {
        assert!(route_ok("/abc/app-audio", "abc", "app-audio"));
        assert!(!route_ok("/abd/app-audio", "abc", "app-audio"));
        assert!(!route_ok("/abc/other", "abc", "app-audio"));
        assert!(!route_ok("/abc/app-audio/x", "abc", "app-audio"));
        assert!(!route_ok("/abc", "abc", "app-audio"));
        assert!(!route_ok("abc/app-audio", "abc", "app-audio"));
        assert!(!route_ok("/ab/app-audio", "abc", "app-audio"));
    }

    #[test]
    fn tokens_are_256_bit_and_distinct() {
        let (a, b) = (random_token().unwrap(), random_token().unwrap());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }

    async fn connect(url: &str) -> Option<Ws> {
        let addr = url.strip_prefix("ws://")?.split('/').next()?;
        let stream = tokio::net::TcpStream::connect(addr).await.ok()?;
        tokio_tungstenite::client_async(url, stream)
            .await
            .ok()
            .map(|(ws, _)| ws)
    }

    #[tokio::test]
    async fn socket_refuses_a_wrong_token_and_serves_frames_in_order() {
        let shared = Shared::new();
        let (url, task) = spawn_server(shared.clone()).await.unwrap();
        let mut wrong = url.clone();
        wrong.insert(url.len() - "/app-audio".len(), '0');
        assert!(connect(&wrong).await.is_none());
        assert!(!shared.stopped());

        // Stale frames from before the client connected are discarded.
        shared.push_frame(vec![0; 4]);
        let mut ws = connect(&url).await.expect("authorised client");
        tokio::time::sleep(Duration::from_millis(100)).await;
        for i in 1..=3u8 {
            shared.push_frame(vec![i; FRAME_BYTES]);
        }
        let mut seen = Vec::new();
        while seen.len() < 3 {
            let msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
                .await
                .expect("frame in time")
                .unwrap()
                .unwrap();
            if let Message::Binary(bytes) = msg {
                assert_eq!(bytes.len(), FRAME_BYTES);
                seen.push(bytes[0]);
            }
        }
        assert_eq!(seen, [1, 2, 3]);
        task.abort();
    }

    #[tokio::test]
    async fn client_disconnect_stops_the_capture() {
        let shared = Shared::new();
        let (url, task) = spawn_server(shared.clone()).await.unwrap();
        let mut ws = connect(&url).await.expect("authorised client");
        ws.close(None).await.unwrap();
        drop(ws);
        let stopped = tokio::time::timeout(Duration::from_secs(2), async {
            while !shared.stopped() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert!(stopped.is_ok(), "the stop flag was not raised");
        let _ = task.await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_that_never_connects_stops_the_capture() {
        let shared = Shared::new();
        let (_url, task) = spawn_server(shared.clone()).await.unwrap();
        tokio::time::sleep(CONNECT_TIMEOUT + Duration::from_secs(1)).await;
        let _ = task.await;
        assert!(shared.stopped());
    }

    // The two slots are independent: a stop or start of one never touches
    // the other's running capture or its in-flight starts.
    #[test]
    fn music_and_screen_slots_interleave_independently() {
        let mut screen: Slot<&str> = Slot::default();
        let mut music: Slot<&str> = Slot::default();
        let (s1, _) = screen.begin();
        assert!(screen.install(s1, "screen-1").is_ok());
        let (m1, _) = music.begin();
        assert!(music.install(m1, "music-1").is_ok());

        // a screen stop takes the screen capture only
        assert_eq!(screen.cancel(), Some("screen-1"));
        assert!(music.is_current(m1));

        // a music restart replaces music; screen is not involved
        let (m2, old) = music.begin();
        assert_eq!(old, Some("music-1"));
        let (s2, _) = screen.begin();
        // a music stop while a screen start is in flight leaves that start valid
        assert_eq!(music.cancel(), None);
        assert!(screen.is_current(s2));
        // the music start the stop overtook is rejected, the screen one lands
        assert_eq!(music.install(m2, "music-2"), Err("music-2"));
        assert_eq!(screen.install(s2, "screen-2"), Ok(None));
        assert_eq!(screen.cancel(), Some("screen-2"));
    }

    #[test]
    fn a_new_music_start_supersedes_the_one_in_flight() {
        let mut music: Slot<&str> = Slot::default();
        let (first, _) = music.begin();
        let (second, _) = music.begin();
        assert_eq!(music.install(first, "a"), Err("a"));
        assert_eq!(music.install(second, "b"), Ok(None));
    }

    /// A capture that runs until its stop flag is raised, standing in for the
    /// WASAPI thread.
    fn fake_spawn(_pid: u32, shared: Arc<Shared>) -> Result<std::thread::JoinHandle<()>, String> {
        Ok(std::thread::spawn(move || {
            while !shared.stopped() {
                std::thread::sleep(Duration::from_millis(5));
            }
        }))
    }

    /// The shared state of the capture running in `slot`.
    fn running(slot: &Mutex<Slot<Capture>>) -> Arc<Shared> {
        let guard = crate::sync::lock(slot);
        let capture = guard.current.as_ref().expect("a running capture");
        capture.shared.clone()
    }

    #[tokio::test]
    async fn stopping_one_slot_leaves_the_other_capture_running() {
        let screen = AppAudioState::new();
        let music = MusicAudioState::new();
        let screen_url = start_in_slot(screen.slot(), || Ok(10), fake_spawn)
            .await
            .unwrap();
        let music_url = start_in_slot(music.slot(), || Ok(20), fake_spawn)
            .await
            .unwrap();
        assert!(screen_url.starts_with("ws://127.0.0.1:") && screen_url != music_url);
        let (screen_shared, music_shared) = (running(screen.slot()), running(music.slot()));

        // stopping music does not stop the screen-share capture
        stop_in_slot(music.slot()).await;
        assert!(music_shared.stopped());
        assert!(!screen_shared.stopped());

        // and the other way round
        start_in_slot(music.slot(), || Ok(21), fake_spawn)
            .await
            .unwrap();
        let music_again = running(music.slot());
        stop_in_slot(screen.slot()).await;
        assert!(screen_shared.stopped());
        assert!(!music_again.stopped());

        // a new music start replaces the running music capture, not the screen slot
        start_in_slot(screen.slot(), || Ok(11), fake_spawn)
            .await
            .unwrap();
        let screen_again = running(screen.slot());
        start_in_slot(music.slot(), || Ok(22), fake_spawn)
            .await
            .unwrap();
        assert!(music_again.stopped());
        assert!(!screen_again.stopped());

        stop_in_slot(screen.slot()).await;
        stop_in_slot(music.slot()).await;
        assert!(screen_again.stopped() && running_is_none(music.slot()));
    }

    fn running_is_none(slot: &Mutex<Slot<Capture>>) -> bool {
        crate::sync::lock(slot).current.is_none()
    }

    #[tokio::test]
    async fn a_failed_resolve_or_spawn_leaves_the_other_slot_alone() {
        let screen = AppAudioState::new();
        let music = MusicAudioState::new();
        start_in_slot(screen.slot(), || Ok(10), fake_spawn)
            .await
            .unwrap();
        let screen_shared = running(screen.slot());
        let gone = start_in_slot(music.slot(), || Err("not_found".into()), fake_spawn).await;
        assert_eq!(gone, Err("not_found".to_string()));
        let refused = start_in_slot(
            music.slot(),
            || Ok(20),
            |_, _| Err("activation_failed".to_string()),
        )
        .await;
        assert_eq!(refused, Err("activation_failed".to_string()));
        assert!(!screen_shared.stopped());
        stop_in_slot(screen.slot()).await;
    }

    #[cfg(not(windows))]
    #[test]
    fn off_windows_the_host_is_unavailable() {
        assert!(!app_audio_available());
        assert_eq!(platform::resolve_pid("x"), Err("unavailable".to_string()));
    }
}
