// WebSocket proxy — routes WSS through Rust to bypass self-signed cert rejection.
// JS sends/receives messages via Tauri events instead of native WebSocket.
//
// Implements TOFU (Trust On First Use) certificate pinning via the shared
// `tofu` module:
// - The cert SHA-256 fingerprint is captured during the handshake.
// - On a known host it must match the stored pin, or the connection is rejected.
// - On first use (no pin yet) the connection is rejected and a `cert-tofu`
//   "first_use" event is emitted so the user can confirm the fingerprint. F4/F8:
//   the proxy never silently pins or forwards to an unconfirmed host — the only
//   user-confirmed writer of a pin is the explicit `accept_cert_fingerprint` command.

use futures_util::{SinkExt, StreamExt};
use log::{debug, error, info, warn};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::{mpsc, Mutex};
use tokio::task::{AbortHandle, JoinError, JoinSet};
use tokio_tungstenite::tungstenite::Message;

/// Maximum time to wait for the WebSocket handshake to complete.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// How often the proxy sends a protocol Ping. Every server version answers it
/// with a Pong from its read loop, so the proxy hears the server at least this
/// often without relying on the webview's JS heartbeat timer, which the OS may
/// throttle while the window is minimised.
const PING_INTERVAL: Duration = Duration::from_secs(25);

/// Close the socket when no frame at all (text, ping, pong, ...) has arrived
/// for this long: 2.5 ping intervals, so one lost Pong never closes a live
/// connection. A half-open socket would otherwise stay "connected" forever.
const LIVENESS_TIMEOUT: Duration = Duration::from_millis(62_500);

use crate::constants::CERTS_STORE;
use crate::tofu::{self, TofuOutcome};
pub(crate) use owncord_parse::pins::{is_valid_cert_fingerprint, pin_needs_confirmation};

/// Sender half kept in Tauri state so `ws_send` can push messages.
/// `tx` is wrapped in `Arc` so the monitoring task can clone a reference
/// into its closure and clear the sender even after a worker task panic.
pub struct WsState {
    tx: Arc<Mutex<Option<mpsc::Sender<String>>>>,
    /// Bumped once per `ws_connect` attempt. The handshake can pend for up to
    /// CONNECT_TIMEOUT, and callers (profile switch) start a second connect
    /// without awaiting the first, so an attempt must prove it is still the
    /// current generation before it may touch the shared sender slot.
    generation: Arc<AtomicU64>,
    /// Abort handle of the live connection's task (which owns its reader and
    /// writer). A newer attempt or a disconnect aborts it directly: a writer
    /// blocked in a send to a peer that stopped reading would never see its
    /// channel close, and the reader beside it would keep running.
    task: std::sync::Mutex<Option<AbortHandle>>,
}

impl WsState {
    pub fn new() -> Self {
        Self {
            tx: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
            task: std::sync::Mutex::new(None),
        }
    }

    /// Claim a generation for a new connection attempt, dropping any existing
    /// sender. Every later step of that attempt is conditional on this value
    /// still being current.
    async fn begin_connection(&self) -> u64 {
        self.begin_connection_with(|| {}).await
    }

    /// `begin_connection`, running `on_claimed` while the slot lock is held.
    /// `ws_connect` clears the active session there: done after the claim, a
    /// descheduled older attempt could wipe the host a newer attempt has
    /// already authenticated and set.
    async fn begin_connection_with(&self, on_claimed: impl FnOnce()) -> u64 {
        let mut tx_lock = self.tx.lock().await;
        if tx_lock.is_some() {
            debug!("[ws_proxy] dropping existing connection");
        }
        *tx_lock = None;
        // Stop the previous connection's reader and writer now, whatever they
        // are waiting on. Dropping its task drops its JoinSet, which aborts
        // both workers and closes the socket.
        if let Some(previous) = crate::sync::lock(&self.task).take() {
            previous.abort();
        }
        // Bump first: the read task's auth_ok activation checks the generation
        // under the session lock, so once on_claimed's clear has run, a
        // superseded attempt's set_if already sees the newer generation.
        let claimed = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        on_claimed();
        claimed
    }

    /// Whether `generation` is still the newest attempt. A lock-free read for
    /// steps that only need to stop early, such as raising a certificate
    /// prompt; taking the slot still goes through `install_sender`.
    fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
    }

    /// Install `tx` as the live sender if `generation` is still current.
    /// Returns false when a newer `ws_connect` superseded this attempt.
    async fn install_sender(&self, generation: u64, tx: mpsc::Sender<String>) -> bool {
        // Checked under the slot lock so the decision and the write cannot be
        // split by a concurrent attempt.
        let mut tx_lock = self.tx.lock().await;
        if self.generation.load(Ordering::SeqCst) != generation {
            return false;
        }
        *tx_lock = Some(tx);
        true
    }

    /// Record `task` as the live connection's task if `generation` is still
    /// current; otherwise abort it at once. Checked under the slot lock, like
    /// `install_sender`, so a `begin_connection` cannot slip between the check
    /// and the store and leave a superseded task running.
    async fn install_task(&self, generation: u64, task: AbortHandle) -> bool {
        let _tx_lock = self.tx.lock().await;
        if self.generation.load(Ordering::SeqCst) != generation {
            task.abort();
            return false;
        }
        *crate::sync::lock(&self.task) = Some(task);
        true
    }
}

/// Clear the live sender slot, but only if `my_generation` is still the
/// current connection generation. Returns false when a newer `ws_connect`
/// superseded this connection — that teardown must not clear the slot or
/// announce a close. Ownership is proven by generation, NOT by holding a
/// Sender clone: a clone kept alive in the monitor task would keep the
/// outbound channel open, so the write task could never observe closure
/// after `ws_disconnect` (circular wait — task, socket, and TLS session
/// would all leak). `generation` only advances inside `begin_connection`
/// while the slot lock is held, so checking it under the same lock makes
/// the check-and-clear atomic with respect to new attempts.
async fn clear_sender_if_current(
    slot: &Mutex<Option<mpsc::Sender<String>>>,
    generation: &AtomicU64,
    my_generation: u64,
) -> bool {
    let mut tx_lock = slot.lock().await;
    if generation.load(Ordering::SeqCst) != my_generation {
        return false;
    }
    *tx_lock = None;
    true
}

/// Single call site for ws-state events — keeps tauri-typegen from generating duplicates.
fn emit_ws_state<R: Runtime>(app: &AppHandle<R>, state: &str) {
    let _ = app.emit("ws-state", state);
}

/// The one and only call site for cert-tofu events, crate-wide: tauri-typegen
/// emits an `onCertTofu` binding per `emit("cert-tofu", ..)` it finds, and more
/// than one makes the generated events.ts redeclare it (TS2323/TS2393), which
/// breaks `tauri build`. http_proxy routes its three TOFU outcomes through here
/// for that reason — do not call `emit("cert-tofu", ..)` anywhere else.
pub(crate) fn emit_cert_tofu<R: Runtime>(app: &AppHandle<R>, payload: serde_json::Value) {
    let _ = app.emit("cert-tofu", payload);
}

/// Connect to a WSS server. Spawns a background task that:
/// - Emits `ws-message` events for incoming server messages
/// - Emits `ws-state` events for connection state changes
/// - Emits `cert-tofu` events for TOFU fingerprint status
/// - Reads from an mpsc channel for outgoing messages
#[tauri::command]
pub async fn ws_connect<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, WsState>,
    url: String,
) -> Result<(), String> {
    info!("[ws_proxy] connecting to {}", url);

    // Drop any existing connection and claim this attempt's generation.
    // The superseded connection's teardown sees a stale generation and skips
    // clearing the active host, so clear it here: if this attempt fails, no
    // host may stay active without a live socket. A reconnect to the same host
    // keeps its session (clearing it would fail-close voice E2EE's identity-pin
    // commands mid-redial). The clear runs inside the claim (under the slot
    // lock) so it is ordered against newer attempts.
    let my_generation = state
        .begin_connection_with(|| {
            if let Some(session) = app.try_state::<crate::active_session::ActiveSession>() {
                session.clear_active_unless(&tofu::extract_host(&url));
            }
        })
        .await;

    // Only allow secure WebSocket connections
    if !url.starts_with("wss://") {
        warn!("[ws_proxy] rejected non-wss URL: {}", url);
        return Err("Only wss:// connections are permitted".into());
    }

    // Capture the cert fingerprint during the handshake; the TOFU decision runs
    // afterward, before the socket is used.
    let (verifier, captured_fp) = tofu::CaptureVerifier::new();
    let tls_config = tofu::client_config_with_verifier(Arc::new(verifier))
        .map_err(|e| format!("failed to build TLS config: {e}"))?;

    emit_ws_state(&app, "connecting");

    let connector = tokio_tungstenite::Connector::Rustls(Arc::new(tls_config));

    let connect_future = connect_ws(&url, connector);

    let (ws_stream, _response) = tokio::time::timeout(CONNECT_TIMEOUT, connect_future)
        .await
        .map_err(|_| {
            error!(
                "[ws_proxy] connect timed out after {}s to {}",
                CONNECT_TIMEOUT.as_secs(),
                url
            );
            format!("ws connect timed out after {}s", CONNECT_TIMEOUT.as_secs())
        })?
        .map_err(|e| {
            error!("[ws_proxy] connect failed to {}: {}", url, e);
            // A TLS handshake failure (as opposed to an unreachable host) is
            // reported with the distinct certificate code so the webview can
            // show the certificate copy instead of the generic unreachable one.
            // The TOFU decision flow itself is unchanged.
            if is_tls_failure(&e) {
                return tofu::cert_connect_error(&format!("ws connect failed: {e}"));
            }
            format!("ws connect failed: {e}")
        })?;

    debug!("[ws_proxy] WebSocket handshake complete");

    // A profile switch during the handshake already started a newer attempt:
    // stop before the certificate check, so the old host's prompt never
    // appears over the new server.
    if !state.is_current(my_generation) {
        info!("[ws_proxy] handshake superseded by a newer connect; skipping the certificate check");
        return Err("superseded by a newer connection".into());
    }

    // ── TOFU check ───────────────────────────────────────────────────────
    let host = tofu::extract_host(&url);
    let observed = crate::sync::lock_checked(&captured_fp)
        .map_err(|e| format!("failed to read captured fingerprint: {e}"))?
        .clone()
        .filter(|o| !o.fingerprint.is_empty())
        .ok_or("TLS handshake completed but no certificate fingerprint was captured")?;
    let fingerprint = observed.fingerprint.clone();

    match tofu::evaluate(&app, &host, &observed)? {
        // A routine public-CA renewal was re-pinned by evaluate: as trusted.
        TofuOutcome::Trusted | TofuOutcome::Renewed { .. } => {
            info!("[ws_proxy] TOFU check passed for {}", host);
            emit_cert_tofu(
                &app,
                serde_json::json!({
                    "host": host,
                    "fingerprint": fingerprint,
                    "status": "trusted",
                }),
            );
        }
        TofuOutcome::FirstUse => {
            info!(
                "[ws_proxy] first-use cert for {} — awaiting user confirmation",
                host
            );
            emit_cert_tofu(
                &app,
                serde_json::json!({
                    "host": host,
                    "fingerprint": fingerprint,
                    "status": "first_use",
                }),
            );
            // Do not open the socket: the user must confirm the fingerprint
            // (accept_cert_fingerprint) before anything is sent over it. The
            // refusal carries the distinct certificate code so the webview can
            // tell it apart from an unreachable server.
            return Err(tofu::cert_connect_error(&crate::text::cert_not_trusted(
                &host,
            )));
        }
        TofuOutcome::Mismatch { stored } => {
            let msg = tofu::mismatch_message(&host, &stored, &fingerprint);
            warn!(
                "[ws_proxy] TOFU check FAILED for {} — certificate fingerprint mismatch",
                host
            );
            debug!("[ws_proxy] TOFU detail: {}", msg);
            emit_cert_tofu(
                &app,
                serde_json::json!({
                    "host": host,
                    "fingerprint": fingerprint,
                    "status": "mismatch",
                    "message": msg,
                    "storedFingerprint": stored,
                }),
            );
            // Reject the connection — do not proceed. The refusal carries the
            // distinct certificate code so the webview can tell it apart from
            // an unreachable server.
            return Err(tofu::cert_connect_error(&msg));
        }
    }
    // ── End TOFU check ───────────────────────────────────────────────────

    let (sink, stream) = ws_stream.split();

    // Channel for JS → server messages (bounded for backpressure). The slot
    // gets the ONLY Sender: teardown ownership is proven by generation, so no
    // clone may outlive the slot — one would keep rx.recv() pending forever.
    let (tx, rx) = mpsc::channel::<String>(256);
    if !state.install_sender(my_generation, tx).await {
        info!("[ws_proxy] handshake superseded by a newer connect; dropping stale socket");
        return Err("superseded by a newer connection".into());
    }

    info!("[ws_proxy] connected to {}", host);
    emit_ws_state(&app, "open");
    // The socket being open proves nothing: the active session host is set
    // only when the server answers with `auth_ok` (see the read task below).

    let app_read = app.clone();
    let app_error = app.clone();
    let app_state = app.clone();
    // Clone the Arcs so the monitoring closure can clear tx on any exit path,
    // including worker task panics, without needing tauri::State.
    let tx_arc = Arc::clone(&state.tx);
    let generation_arc = Arc::clone(&state.generation);
    let host_read = host.clone();
    let generation_read = Arc::clone(&state.generation);
    let generation_current = Arc::clone(&state.generation);

    // Single outer task owns a JoinSet containing read and write workers
    // (`run_workers`). A newer attempt or a disconnect aborts this task through
    // its recorded handle (`begin_connection_with`), which drops the JoinSet
    // and so aborts both workers, whatever they are waiting on.
    let task = tokio::spawn(async move {
        let first = run_workers(
            stream,
            sink,
            rx,
            move || generation_current.load(Ordering::SeqCst) == my_generation,
            move |text| {
                // Native-side authenticated event: the server answered the
                // auth message over this pinned socket. Set the host before
                // relaying so it is active by the time the page sees it.
                if is_auth_ok(&text) {
                    app_read
                        .state::<crate::active_session::ActiveSession>()
                        .set_if(&host_read, || {
                            generation_read.load(Ordering::SeqCst) == my_generation
                        });
                }
                let _ = app_read.emit("ws-message", text);
            },
            move |err| {
                let _ = app_error.emit("ws-error", err);
            },
        )
        .await;

        match first {
            Some(Err(ref e)) if e.is_panic() => {
                error!("[ws_proxy] worker task panicked: {:?}", e);
            }
            _ => {
                info!("[ws_proxy] connection closed");
            }
        }

        // Clear the sender so ws_send returns "not connected". This runs on
        // every exit path — normal close, graceful disconnect, and panic — but
        // only when this connection still owns the slot. Clearing
        // unconditionally would kill a newer connection's sender and tell JS
        // that the live connection had closed.
        if clear_sender_if_current(&tx_arc, &generation_arc, my_generation).await {
            // The authenticated session ended on the wire: no host is active.
            deactivate_if_current(
                &app_state.state::<crate::active_session::ActiveSession>(),
                &generation_arc,
                my_generation,
            );
            // Always emit closed, even after a panic.
            emit_ws_state(&app_state, "closed");
        } else {
            debug!("[ws_proxy] superseded connection torn down; leaving live sender in place");
        }
    });
    if !state.install_task(my_generation, task.abort_handle()).await {
        debug!("[ws_proxy] connection superseded before its task was recorded; stopped it");
    }

    Ok(())
}

/// Whether a relayed server frame is the `auth_ok` envelope that completes the
/// WebSocket login. Only the top-level `type` counts; a chat message whose
/// content says "auth_ok" does not.
fn is_auth_ok(text: &str) -> bool {
    // Most frames never mention it; skip parsing them (the `ready` payload is
    // large).
    if !text.contains("auth_ok") {
        return false;
    }
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| {
            v.get("type")
                .and_then(Value::as_str)
                .map(|t| t == "auth_ok")
        })
        .unwrap_or(false)
}

/// Clear the active session host when the connection that authenticated it
/// ends, but only while `my_generation` is still current: a superseded
/// connection's teardown must not drop a newer session's host.
fn deactivate_if_current(
    session: &crate::active_session::ActiveSession,
    generation: &AtomicU64,
    my_generation: u64,
) {
    if generation.load(Ordering::SeqCst) == my_generation {
        session.clear_active();
    }
}

/// Whether a tungstenite connect error is a TLS/certificate rejection rather
/// than an unreachable host. Drives the distinct `TLS_CERT_UNVERIFIED` code the
/// webview maps to its certificate copy. `Error::Tls` is the
/// direct case; when tokio-rustls rejects the handshake it wraps the rustls
/// error in an `Error::Io` of kind `InvalidData` (a clean EOF is
/// `UnexpectedEof`, and a dead socket keeps its own kind), so that kind is the
/// precise signal — a plain network error is never mistaken for a certificate
/// one.
pub(crate) fn is_tls_failure(error: &tokio_tungstenite::tungstenite::Error) -> bool {
    use tokio_tungstenite::tungstenite::Error;
    match error {
        Error::Tls(_) => true,
        Error::Io(e) => e.kind() == std::io::ErrorKind::InvalidData,
        _ => false,
    }
}

/// The chat socket's stream once its TLS and WebSocket handshakes are done.
type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Open the chat socket to `url`: dial the server with the dialer the REST and
/// LiveKit tunnels share (both address families raced), then run the TLS and
/// WebSocket handshakes over that stream with `connector`, whose verifier
/// captures the certificate for the TOFU check. TLS names the server by the
/// URL's host. Errors keep tungstenite's shape: a failed dial is
/// `Error::Io`, as when tungstenite dialed itself.
async fn connect_ws(
    url: &str,
    connector: tokio_tungstenite::Connector,
) -> Result<
    (
        WsStream,
        tokio_tungstenite::tungstenite::handshake::client::Response,
    ),
    tokio_tungstenite::tungstenite::Error,
> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let request = url.into_client_request()?;
    let dial_target = ws_dial_target(request.uri())?;
    let socket = crate::proxy_common::dial_any(&dial_target)
        .await
        .map_err(tokio_tungstenite::tungstenite::Error::Io)?;
    tokio_tungstenite::client_async_tls_with_config(request, socket, None, Some(connector)).await
}

/// The `host:port` to dial for a WebSocket URI, an IPv6 host in brackets, with
/// the scheme's default port when the URI names none.
fn ws_dial_target(
    uri: &tokio_tungstenite::tungstenite::http::Uri,
) -> Result<String, tokio_tungstenite::tungstenite::Error> {
    use tokio_tungstenite::tungstenite::error::{Error, UrlError};
    let host = uri.host().ok_or(Error::Url(UrlError::NoHostName))?;
    let port = uri
        .port_u16()
        .or_else(|| match uri.scheme_str() {
            Some("wss") => Some(443),
            Some("ws") => Some(80),
            _ => None,
        })
        .ok_or(Error::Url(UrlError::UnsupportedUrlScheme))?;
    Ok(format!("{host}:{port}"))
}

/// Run one connection's reader and writer until either ends, then stop the
/// other and wait for it. Returns how the first one ended. `is_current` gates
/// every frame: once a newer attempt (or a disconnect) has claimed the
/// generation, nothing more reaches `on_text`, even before the abort lands.
async fn run_workers<St, Si>(
    stream: St,
    sink: Si,
    rx: mpsc::Receiver<String>,
    is_current: impl Fn() -> bool + Send + 'static,
    mut on_text: impl FnMut(String) + Send + 'static,
    on_error: impl Fn(String) + Send + 'static,
) -> Option<Result<(), JoinError>>
where
    St: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + Unpin
        + Send
        + 'static,
    Si: futures_util::Sink<Message> + Unpin + Send + 'static,
{
    let mut set = JoinSet::new();

    // Task: forward server → JS, only while this connection is current.
    set.spawn(async move {
        read_frames(
            stream,
            LIVENESS_TIMEOUT,
            move |text| {
                if is_current() {
                    on_text(text);
                }
            },
            on_error,
        )
        .await;
    });

    // Task: forward JS → server, plus the liveness pings
    set.spawn(write_frames(sink, rx, PING_INTERVAL));

    // Block until the first worker finishes (normal exit or panic).
    let first = set.join_next().await;

    // Cancel the sibling and drain it so sockets close cleanly before the
    // caller emits state. abort_all() is a no-op if only one task remains.
    set.abort_all();
    while set.join_next().await.is_some() {}
    first
}

/// Why [`read_frames`] stopped.
#[derive(Debug, PartialEq, Eq)]
enum ReadEnd {
    /// The server closed the socket (Close frame or end of stream).
    Closed,
    /// The socket failed with a read error.
    Failed,
    /// Nothing arrived for the liveness timeout: the connection is presumed
    /// half-open (a firewall or NAT dropped it without a FIN or RST).
    Silent,
}

/// Forward server text frames to `on_text` until the server closes, the read
/// fails, or nothing arrives for `silence`. Every inbound frame, including a
/// Pong answering [`write_frames`]'s pings, proves the server is alive and
/// restarts the deadline.
async fn read_frames<S>(
    mut stream: S,
    silence: Duration,
    mut on_text: impl FnMut(String),
    on_error: impl Fn(String),
) -> ReadEnd
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let msg = match tokio::time::timeout(silence, stream.next()).await {
            Ok(Some(msg)) => msg,
            Ok(None) => return ReadEnd::Closed,
            Err(_) => {
                warn!(
                    "[ws_proxy] no frame from the server for {}s; closing the half-open socket",
                    silence.as_secs_f32()
                );
                on_error("liveness timeout: the server stopped answering".into());
                return ReadEnd::Silent;
            }
        };
        match msg {
            Ok(Message::Text(text)) => on_text(text.to_string()),
            Ok(Message::Close(frame)) => {
                debug!("[ws_proxy] server sent Close frame: {:?}", frame);
                return ReadEnd::Closed;
            }
            Err(e) => {
                warn!("[ws_proxy] read error: {}", e);
                on_error(format!("{e}"));
                return ReadEnd::Failed;
            }
            _ => {} // binary/ping/pong: liveness only
        }
    }
}

/// Forward JS messages from `rx` to the server, and send a protocol Ping every
/// `ping_every` so [`read_frames`] hears a Pong even while JS is quiet. Ends
/// when `rx` closes (disconnect) or a send fails.
async fn write_frames<S>(mut sink: S, mut rx: mpsc::Receiver<String>, ping_every: Duration)
where
    S: futures_util::Sink<Message> + Unpin,
{
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + ping_every, ping_every);
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let frame = tokio::select! {
            msg = rx.recv() => match msg {
                Some(text) => Message::Text(text.into()),
                None => break,
            },
            _ = ping.tick() => Message::Ping(Vec::new().into()),
        };
        if sink.send(frame).await.is_err() {
            break;
        }
    }
}

/// Send a text message through the proxy WebSocket.
#[tauri::command]
pub async fn ws_send(state: tauri::State<'_, WsState>, message: String) -> Result<(), String> {
    let tx_lock = state.tx.lock().await;
    if let Some(tx) = tx_lock.as_ref() {
        match tx.try_send(message) {
            Ok(()) => Ok(()),
            Err(tokio::sync::mpsc::error::TrySendError::Full(_)) => {
                warn!("[ws_proxy] ws_send: outbound channel full, message dropped");
                Err("ws_send: channel full, message dropped".into())
            }
            Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => {
                Err("ws_send: channel closed".into())
            }
        }
    } else {
        Err("WebSocket not connected".into())
    }
}

/// Disconnect the proxy WebSocket.
#[tauri::command]
pub async fn ws_disconnect(
    state: tauri::State<'_, WsState>,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
) -> Result<(), String> {
    // begin_connection() clears the sender slot, aborts the live connection's
    // reader and writer, AND bumps the generation counter, so a
    // handshake still pending from before this disconnect fails install_sender
    // instead of installing itself afterward — reusing the same invalidation
    // path a superseding connect() already has. The returned generation is
    // unused: nothing will ever install under it.
    state.begin_connection().await;
    // Logout / server switch: no session is live, so the saved-login commands
    // fall back to their pre-session rules (see `active_session`): a stored
    // token is handed over as it is only for a host whose login was verified
    // this app run. That set is kept.
    session.clear_active();
    Ok(())
}

/// The page process ended: close the proxied connection it owned, as its
/// `ws_disconnect` would have, so the server stops seeing it online. Runs
/// before the page reloads, so it never touches the reloaded page's socket.
#[cfg(target_os = "linux")]
pub(crate) async fn drop_for_dead_page<R: Runtime>(app: &AppHandle<R>) {
    app.state::<WsState>().begin_connection().await;
    app.state::<crate::active_session::ActiveSession>()
        .clear_active();
}

/// Ask the user, in a native dialog, to confirm pinning `fingerprint` for
/// `host`. Runs from an async command, off Tauri's main thread, so
/// `blocking_show` (which dispatches onto the main thread) cannot deadlock.
#[cfg(not(feature = "e2e-auto-confirm"))]
fn confirm_pin_natively<R: Runtime>(
    app: &AppHandle<R>,
    host: &str,
    fingerprint: &str,
    scanned: bool,
) -> bool {
    use tauri_plugin_dialog::DialogExt;
    let question = if scanned {
        crate::text::cert_accept_scanned_prompt(host, fingerprint)
    } else {
        crate::text::cert_accept_prompt(host, fingerprint)
    };
    app.dialog()
        .message(question)
        .title(crate::text::CERT_ACCEPT_TITLE)
        .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
        .buttons(tauri_plugin_dialog::MessageDialogButtons::YesNo)
        .blocking_show()
}

/// The Playwright-driven native E2E builds (identity `com.owncord.e2e`, never a
/// release artifact) cannot see an OS dialog, so they answer yes. Shipped
/// builds never enable this feature; the artifact smoke drives those with a
/// pre-seeded pin instead (`tests/e2e/support/artifact-app.ts`).
#[cfg(feature = "e2e-auto-confirm")]
fn confirm_pin_natively<R: Runtime>(_: &AppHandle<R>, _: &str, _: &str, _: bool) -> bool {
    true
}

/// Whether the dialog may say that the scanned "Add a phone" code names this
/// certificate for `host` (a cert-store key): the host has no pin, a handshake
/// of ours met this certificate there (`presented`), and the code names it. It
/// only picks the wording; the user still answers.
fn scan_names_cert(
    stored: Option<&Value>,
    presented: bool,
    scanned: Option<&str>,
    host: &str,
    fingerprint: &str,
) -> bool {
    stored.is_none()
        && presented
        && scanned
            .and_then(owncord_parse::invite::parse_scanned_vouch)
            .is_some_and(|v| v.host_key == host && v.fingerprint.eq_ignore_ascii_case(fingerprint))
}

/// Accept a certificate fingerprint for a host — the only path that writes a pin
/// on the user's word (`tofu::evaluate` otherwise re-pins only a publicly valid
/// renewal, and pins a first use only when a clicked invite link vouched for it).
/// Called after the user acknowledges a first-use or cert-mismatch prompt.
///
/// A pin that changes what is trusted is written only after a native dialog the
/// user answers: the renderer already showed its own prompt, but a compromised
/// renderer must not be able to pin an arbitrary host/fingerprint silently.
#[tauri::command(async)]
pub fn accept_cert_fingerprint<R: Runtime>(
    app: AppHandle<R>,
    host: String,
    fingerprint: String,
    scanned: Option<String>,
) -> Result<(), String> {
    if host.is_empty() || fingerprint.is_empty() {
        return Err("host and fingerprint must not be empty".into());
    }

    if !is_valid_cert_fingerprint(&fingerprint) {
        return Err("fingerprint must be SHA-256 colon-hex format (e.g. aa:bb:cc:...)".into());
    }
    // Pins are read under the normalized key (tofu::cert_store_key) by
    // evaluate, the HTTP proxy and the LiveKit proxy; write them the same way.
    let host = crate::tofu::cert_store_key(&host);

    let store = crate::json_store::open(&app, CERTS_STORE).map_err(|e| {
        log::warn!("[ws_proxy] accept_cert_fingerprint: failed to open certs store: {e}");
        format!("failed to open certs store: {e}")
    })?;

    let stored = store.get(&host);
    let writers = crate::invite_vouch::pin_writers(&app);
    let presented = writers
        .as_ref()
        .is_some_and(|w| w.presented(&host, &fingerprint, std::time::Instant::now()));
    // Only the phone app scans codes.
    let scanned = cfg!(mobile)
        && scan_names_cert(
            stored.as_ref(),
            presented,
            scanned.as_deref(),
            &host,
            &fingerprint,
        );
    if pin_needs_confirmation(stored.as_ref(), &fingerprint)
        && !confirm_pin_natively(&app, &host, &fingerprint, scanned)
    {
        return Err("certificate not accepted".into());
    }
    // Pin writes are ordered with the first-use settling in `invite_vouch`;
    // the gate is taken after the dialog, never across it.
    let _gate = writers.as_ref().map(|w| w.lock_pins());
    // Read after the dialog, so the restore below puts back what is stored
    // now, not what was stored before the user answered.
    let old_value = store.get(&host);
    // A pin that replaces a *different* existing fingerprint is security-
    // significant (cert rotation — or a MITM the user just accepted).
    let changed = matches!(&old_value, Some(Value::String(s)) if *s != fingerprint);
    store.set(&host, Value::String(fingerprint.clone()));
    if let Err(e) = store.save() {
        // Restore previous in-memory state: put back old fingerprint if one
        // existed, or delete if there was none. Without this, the new
        // fingerprint would be trusted in-process even though it was never
        // persisted to certs.json.
        match old_value {
            Some(v) => {
                store.set(&host, v);
            }
            None => {
                let _ = store.delete(&host);
            }
        }
        log::warn!("[ws_proxy] accept_cert_fingerprint: failed to persist pin for {host}: {e}");
        return Err(format!("failed to persist cert fingerprint: {e}"));
    }
    // The REST tunnel's idle connections were verified against the old pin (or
    // none): drop them so the next request re-runs the TOFU check.
    if let Some(http) = app.try_state::<crate::http_proxy::HttpProxyState>() {
        http.pool.invalidate(&crate::tofu::cert_store_key(&host));
    }
    // Fingerprints are public cert hashes — safe to log; this is the TOFU audit trail.
    if changed {
        log::warn!("[ws_proxy] cert pin CHANGED for {host} -> {fingerprint}");
    } else {
        log::info!("[ws_proxy] cert pin accepted for {host} -> {fingerprint}");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests (pure logic only — no Tauri runtime required)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// A well-formed SHA-256 colon-hex fingerprint (32 pairs, 95 chars).
    const VALID: &str = "e3:b0:c4:42:98:fc:1c:14:9a:fb:f4:c8:99:6f:b9:24:\
27:ae:41:e4:64:9b:93:4c:a4:95:99:1b:78:52:b8:55";

    // The native confirmation guards every pin write that changes what is
    // trusted; re-accepting the pin already stored asks nothing.
    #[test]
    fn a_pin_write_needs_confirmation_unless_it_restates_the_stored_pin() {
        assert!(pin_needs_confirmation(None, VALID));
        assert!(pin_needs_confirmation(
            Some(&Value::String("aa:bb".into())),
            VALID
        ));
        assert!(pin_needs_confirmation(Some(&Value::Null), VALID));
        assert!(!pin_needs_confirmation(
            Some(&Value::String(VALID.into())),
            VALID
        ));
    }

    #[test]
    fn a_scanned_code_counts_only_for_its_own_host_and_certificate() {
        let code = |host: &str, fp: &str| {
            format!(
                "owncord-signin:add?v=1&h={host}&c=abc&fp={}",
                fp.replace(':', "")
            )
        };
        let other = VALID.replace("e3:", "00:");
        let names = |text: Option<&str>| scan_names_cert(None, true, text, "h.example", VALID);
        assert!(names(Some(&code("H.example", VALID))));
        assert!(!names(Some(&code("other.example", VALID))));
        assert!(!names(Some(&code("h.example", &other))));
        assert!(!names(Some("not a code")));
        assert!(!names(None));
    }

    #[test]
    fn a_scanned_code_counts_only_for_a_first_certificate_a_handshake_met() {
        let code = format!(
            "owncord-signin:add?v=1&h=h.example&c=abc&fp={}",
            VALID.replace(':', "")
        );
        let names = |stored: Option<&Value>, presented: bool| {
            scan_names_cert(stored, presented, Some(&code), "h.example", VALID)
        };
        assert!(names(None, true));
        assert!(!names(None, false));
        assert!(!names(Some(&Value::String("aa:bb".into())), true));
        assert!(!names(Some(&Value::Null), true));
    }

    // The active session host is set only from a server frame the proxy itself
    // relays, never from a renderer command.
    #[test]
    fn only_an_auth_ok_frame_activates_the_session() {
        assert!(is_auth_ok(
            r#"{"type":"auth_ok","payload":{"user":{"id":1}}}"#
        ));
        assert!(!is_auth_ok(r#"{"type":"auth_fail","payload":{}}"#));
        assert!(!is_auth_ok(
            r#"{"type":"chat_message","payload":{"content":"auth_ok"}}"#
        ));
        assert!(!is_auth_ok(r#"{"payload":{"type":"auth_ok"}}"#));
        assert!(!is_auth_ok("not json"));
        assert!(!is_auth_ok(""));
    }

    #[test]
    fn auth_ok_check_skips_frames_that_do_not_mention_it() {
        // A large frame without the marker is rejected, and a well-formed
        // auth_ok frame with extra whitespace or fields is still accepted.
        let big = format!(
            r#"{{"type":"ready","payload":{{"data":"{}"}}}}"#,
            "x".repeat(100_000)
        );
        assert!(!is_auth_ok(&big));
        assert!(is_auth_ok(r#"{ "payload": {"n": 1}, "type" : "auth_ok" }"#));
        // Mentioning the marker inside a nested field never counts.
        assert!(!is_auth_ok(
            r#"{"type":"ready","payload":{"note":"auth_ok"}}"#
        ));
    }

    #[test]
    fn a_connection_that_ends_deactivates_only_its_own_session() {
        let session = crate::active_session::ActiveSession::new();
        session.set("chat.example.com");
        // Stale generation: a superseded connection must not clear the host.
        let generation = AtomicU64::new(2);
        deactivate_if_current(&session, &generation, 1);
        assert!(session.ensure("other.example", false).is_err());
        assert!(session.ensure("chat.example.com", false).is_ok());
        deactivate_if_current(&session, &generation, 2);
        assert!(session.ensure("chat.example.com", false).is_err());
    }

    // A failed TLS handshake or a refused certificate must be
    // distinguishable from an unreachable host by the webview. The connect
    // error and the refused-cert command error both carry the distinct code.
    #[test]
    fn a_certificate_connect_error_carries_the_distinct_code() {
        let raw = tofu::cert_connect_error("certificate for example.com is not yet trusted");
        let parsed: serde_json::Value = serde_json::from_str(&raw).expect("JSON error body");
        assert_eq!(
            parsed.get("error").and_then(serde_json::Value::as_str),
            Some(tofu::TLS_CERT_ERROR_CODE),
        );
        assert!(parsed
            .get("message")
            .and_then(serde_json::Value::as_str)
            .is_some());
    }

    #[test]
    fn a_tls_handshake_error_is_classified_but_a_plain_io_error_is_not() {
        use tokio_tungstenite::tungstenite::{error::TlsError, Error};
        assert!(is_tls_failure(&Error::Tls(TlsError::InvalidDnsName)));
        // tokio-rustls wraps a rustls rejection inside Error::Io/InvalidData.
        assert!(is_tls_failure(&Error::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "invalid peer certificate: UnknownIssuer",
        ))));
        // A dropped or dead host is not a certificate failure.
        assert!(!is_tls_failure(&Error::Io(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "tls handshake eof",
        ))));
        assert!(!is_tls_failure(&Error::Io(std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "Connection refused",
        ))));
    }

    #[test]
    fn the_dial_target_is_the_url_host_and_port() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        for (url, expected) in [
            ("wss://chat.example.com/api/v1/ws", "chat.example.com:443"),
            (
                "wss://chat.example.com:8443/api/v1/ws",
                "chat.example.com:8443",
            ),
            ("wss://127.0.0.1/api/v1/ws", "127.0.0.1:443"),
            ("wss://[2001:db8::7]:8443/api/v1/ws", "[2001:db8::7]:8443"),
            ("ws://chat.example.com/api/v1/ws", "chat.example.com:80"),
        ] {
            let request = url.into_client_request().expect("request");
            assert_eq!(
                ws_dial_target(request.uri()).expect("dial target"),
                expected,
                "{url}"
            );
        }
    }

    // The chat socket dials a host name through the shared dialer and starts
    // TLS on the stream it gets back.
    #[tokio::test]
    async fn the_chat_socket_dials_by_name_and_starts_tls_on_that_stream() {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (mut conn, _) = listener.accept().await.expect("accept");
            let mut record = [0u8; 2];
            conn.read_exact(&mut record).await.expect("read");
            record
        });
        let (verifier, _captured) = tofu::CaptureVerifier::new();
        let config = tofu::client_config_with_verifier(Arc::new(verifier)).expect("tls config");

        let outcome = tokio::time::timeout(
            Duration::from_secs(5),
            connect_ws(
                &format!("wss://localhost:{port}/api/v1/ws"),
                tokio_tungstenite::Connector::Rustls(Arc::new(config)),
            ),
        )
        .await
        .expect("the connect ends once the server hangs up");
        assert!(outcome.is_err(), "the server hung up without a handshake");
        assert_eq!(
            server.await.expect("server"),
            [0x16, 0x03],
            "the first bytes on the dialed stream are a TLS handshake record"
        );
    }

    #[test]
    fn valid_fingerprint_is_accepted() {
        assert_eq!(VALID.len(), 95, "test constant must be 95 chars");
        assert!(is_valid_cert_fingerprint(VALID));
    }

    #[test]
    fn uppercase_hex_is_accepted() {
        assert!(is_valid_cert_fingerprint(&VALID.to_uppercase()));
    }

    #[test]
    fn empty_fingerprint_is_rejected() {
        assert!(!is_valid_cert_fingerprint(""));
    }

    #[test]
    fn wrong_length_is_rejected() {
        // One pair short, and one pair too many.
        assert!(!is_valid_cert_fingerprint(&VALID[..92]));
        assert!(!is_valid_cert_fingerprint(&format!("{VALID}:00")));
    }

    #[test]
    fn non_hex_characters_are_rejected() {
        // 'z' is not a hex digit; length still 95.
        let bad = VALID.replacen('e', "z", 1);
        assert_eq!(bad.len(), 95);
        assert!(!is_valid_cert_fingerprint(&bad));
    }

    #[test]
    fn wrong_separator_is_rejected() {
        // Dashes instead of colons — same length, same hex digits.
        let bad = VALID.replace(':', "-");
        assert_eq!(bad.len(), 95);
        assert!(!is_valid_cert_fingerprint(&bad));
    }

    #[test]
    fn misplaced_separator_is_rejected() {
        // Swap a colon with an adjacent hex digit so the colons land off-grid
        // while the length and character set stay legal.
        let mut bytes = VALID.as_bytes().to_vec();
        bytes.swap(2, 3);
        let bad = String::from_utf8(bytes).unwrap();
        assert_eq!(bad.len(), 95);
        assert!(!is_valid_cert_fingerprint(&bad));
    }

    #[test]
    fn whitespace_padding_is_rejected() {
        // A pasted fingerprint with surrounding whitespace must not slip
        // through — it would be stored verbatim and never match a real cert.
        assert!(!is_valid_cert_fingerprint(&format!(" {VALID}")));
        assert!(!is_valid_cert_fingerprint(&format!("{VALID} ")));
    }

    #[test]
    fn non_ascii_of_correct_byte_length_is_rejected() {
        // Guards the byte-indexed validator against multi-byte input.
        let bad = format!("é{}", &VALID[..93]);
        assert!(!is_valid_cert_fingerprint(&bad));
    }

    // ── Connection-generation ownership of the shared sender slot ───────────
    //
    // A handshake pends up to CONNECT_TIMEOUT, and a profile switch starts a
    // second ws_connect without awaiting or cancelling the first, so two
    // attempts can be in flight over one slot. Mirrors the ptt.rs
    // ATOMICRACE-001 guard.

    #[tokio::test]
    async fn the_generation_is_already_bumped_when_the_session_clear_runs() {
        // set_if's currency check relies on this order: a clear that ran
        // before the bump would let a superseded attempt set its host after it.
        let state = WsState::new();
        let before = state.generation.load(Ordering::SeqCst);
        let mut seen = before;
        let claimed = state
            .begin_connection_with(|| seen = state.generation.load(Ordering::SeqCst))
            .await;
        assert_eq!(seen, claimed);
        assert_ne!(seen, before);
    }

    #[tokio::test]
    async fn the_session_clear_runs_under_the_slot_lock() {
        // A clear done after the claim could land after a newer attempt set its
        // host; inside the claim it is ordered against every other attempt.
        let state = WsState::new();
        let mut held = false;
        state
            .begin_connection_with(|| held = state.tx.try_lock().is_err())
            .await;
        assert!(held, "on_claimed must run while the slot lock is held");
    }

    #[tokio::test]
    async fn superseded_connect_does_not_take_the_sender_slot() {
        let state = WsState::new();

        // Connection A starts its handshake, then a profile switch starts B
        // while A is still pending.
        let gen_a = state.begin_connection().await;
        let gen_b = state.begin_connection().await;
        assert_ne!(gen_a, gen_b);

        let (tx_b, _rx_b) = mpsc::channel::<String>(4);
        assert!(
            state.install_sender(gen_b, tx_b.clone()).await,
            "the current generation must be able to install"
        );

        // A's handshake finally completes. Installing now would route the next
        // auth send to the stale host and drop B's sender, ending B's write task.
        let (tx_a, _rx_a) = mpsc::channel::<String>(4);
        assert!(
            !state.install_sender(gen_a, tx_a).await,
            "a superseded attempt must not take the slot"
        );

        let slot = state.tx.lock().await;
        assert!(
            slot.as_ref().is_some_and(|t| t.same_channel(&tx_b)),
            "the live connection's sender must still be installed"
        );
    }

    #[tokio::test]
    async fn a_superseded_attempt_is_no_longer_current() {
        let state = WsState::new();
        let gen_a = state.begin_connection().await;
        assert!(state.is_current(gen_a));
        let gen_b = state.begin_connection().await;
        assert!(
            !state.is_current(gen_a),
            "an attempt replaced during its handshake must not reach the certificate prompt"
        );
        assert!(state.is_current(gen_b));
    }

    // ── Generation-owned teardown ───────────────────────────────────────────
    //
    // Teardown ownership must be provable WITHOUT holding a Sender clone: any
    // clone kept alive by the monitor task keeps the outbound channel open, so
    // after ws_disconnect drops the slot's sender the write task never sees
    // rx.recv() == None — writer, reader, and TLS socket all leak in a
    // circular wait (monitor waits on writer, writer waits on the monitor's
    // clone dropping).

    #[tokio::test]
    async fn owning_teardown_clears_the_slot_by_generation() {
        let state = WsState::new();
        let my_generation = state.begin_connection().await;
        let (tx, _rx) = mpsc::channel::<String>(4);
        state.install_sender(my_generation, tx).await;

        assert!(
            clear_sender_if_current(&state.tx, &state.generation, my_generation).await,
            "the owning connection must clear its slot without a Sender clone"
        );
        assert!(
            state.tx.lock().await.is_none(),
            "ws_send must report not-connected after a real close"
        );
    }

    #[tokio::test]
    async fn superseded_teardown_by_generation_leaves_the_live_sender() {
        let state = WsState::new();
        let gen_a = state.begin_connection().await;
        let (tx_a, _rx_a) = mpsc::channel::<String>(4);
        state.install_sender(gen_a, tx_a).await;

        let gen_b = state.begin_connection().await;
        let (tx_b, _rx_b) = mpsc::channel::<String>(4);
        assert!(state.install_sender(gen_b, tx_b.clone()).await);

        // A's monitor task tears down after B is live. Clearing here would
        // kill B's sender and emit "closed" while JS believes B is connected.
        assert!(
            !clear_sender_if_current(&state.tx, &state.generation, gen_a).await,
            "a superseded teardown must not clear the slot or announce a close"
        );
        let slot = state.tx.lock().await;
        assert!(
            slot.as_ref().is_some_and(|t| t.same_channel(&tx_b)),
            "the live connection's sender must survive a superseded teardown"
        );
    }

    #[tokio::test]
    async fn disconnect_closes_the_outbound_channel() {
        // ws_disconnect's contract (the comment at its *tx_lock = None):
        // dropping the slot's sender closes the channel so the write task
        // ends. That holds only while install_sender receives the ONLY
        // Sender — no teardown-ownership clone may exist.
        let state = WsState::new();
        let generation = state.begin_connection().await;
        let (tx, mut rx) = mpsc::channel::<String>(4);
        state.install_sender(generation, tx).await;

        *state.tx.lock().await = None; // ws_disconnect

        let got = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("write task would hang forever: channel still open after disconnect");
        assert_eq!(
            got, None,
            "rx.recv() must yield None so the write task exits"
        );
    }

    // ── Liveness ────────────────────────────────────────────────────
    //
    // A firewall or NAT that drops the connection without a FIN/RST leaves a
    // half-open socket that reads nothing forever. The proxy must close it so
    // JS sees "closed" and reconnects, but must never close a live connection
    // that is merely quiet.

    use tokio::io::DuplexStream;
    use tokio_tungstenite::tungstenite::protocol::Role;
    use tokio_tungstenite::WebSocketStream;

    async fn socket_pair() -> (WebSocketStream<DuplexStream>, WebSocketStream<DuplexStream>) {
        socket_pair_buffered(64 * 1024).await
    }

    async fn socket_pair_buffered(
        buffer: usize,
    ) -> (WebSocketStream<DuplexStream>, WebSocketStream<DuplexStream>) {
        let (client, server) = tokio::io::duplex(buffer);
        (
            WebSocketStream::from_raw_socket(client, Role::Client, None).await,
            WebSocketStream::from_raw_socket(server, Role::Server, None).await,
        )
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_server_is_closed_at_the_liveness_deadline() {
        // The server end stays open but never sends a byte: a half-open socket.
        let (client, _server) = socket_pair().await;
        let (_sink, stream) = client.split();
        let errors = std::sync::Mutex::new(Vec::new());

        let started = tokio::time::Instant::now();
        let end = read_frames(
            stream,
            LIVENESS_TIMEOUT,
            |_| {},
            |e| crate::sync::lock(&errors).push(e),
        )
        .await;

        assert_eq!(end, ReadEnd::Silent);
        assert_eq!(started.elapsed(), LIVENESS_TIMEOUT);
        assert_eq!(
            crate::sync::lock(&errors).len(),
            1,
            "the close must be logged to JS"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_only_answers_pings_is_kept_for_five_minutes() {
        // The server sends nothing of its own; its read loop auto-answers each
        // Ping with a Pong, as every OwnCord server version does. JS sends
        // nothing either (a minimised window with a throttled heartbeat).
        let (client, mut server) = socket_pair().await;
        tokio::spawn(async move { while let Some(Ok(_)) = server.next().await {} });
        let (sink, stream) = client.split();
        let (_tx, rx) = mpsc::channel::<String>(4);
        tokio::spawn(write_frames(sink, rx, PING_INTERVAL));

        let outcome = tokio::time::timeout(
            Duration::from_secs(300),
            read_frames(stream, LIVENESS_TIMEOUT, |_| {}, |_| {}),
        )
        .await;

        assert!(
            outcome.is_err(),
            "a live connection was closed: {:?}",
            outcome.ok()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn text_is_forwarded_and_a_close_frame_ends_the_read() {
        let (client, mut server) = socket_pair().await;
        let (_sink, stream) = client.split();
        server.send(Message::Text("hello".into())).await.unwrap();
        server.close(None).await.unwrap();
        let mut texts = Vec::new();

        let end = read_frames(stream, LIVENESS_TIMEOUT, |t| texts.push(t), |_| {}).await;

        assert_eq!(end, ReadEnd::Closed);
        assert_eq!(texts, ["hello"]);
    }

    // B4_conn_ipc-9: ws_disconnect must invalidate an in-flight ws_connect
    // attempt, not just null the sender slot. A handshake can pend for up to
    // CONNECT_TIMEOUT (10s) past a disconnect (JS calls connect fire-and-
    // forget — logout during "connecting" is a real interleaving), and
    // install_sender checks generation alone, so a manual `*tx_lock = None`
    // leaves a "cancelled" connection free to install itself afterward and
    // spawn its worker tasks against a socket JS believes closed.
    #[tokio::test]
    async fn disconnect_invalidates_an_in_flight_connect_attempt() {
        let state = WsState::new();
        // A's handshake is in flight: generation claimed, sender not yet
        // installed (mirrors the pending window before install_sender runs).
        let gen_a = state.begin_connection().await;

        // ws_disconnect fires while A is still mid-handshake — this is
        // ws_disconnect's real body (state.begin_connection().await).
        state.begin_connection().await;

        // A's handshake finally completes and tries to install its sender.
        // It must be rejected: JS already believes the connection is closed.
        let (tx_a, _rx_a) = mpsc::channel::<String>(4);
        assert!(
            !state.install_sender(gen_a, tx_a).await,
            "a handshake pending during disconnect must not be able to install after it"
        );
    }

    // ── A replaced connection stops at once ─────────────────────────────────
    //
    // A peer that stops reading leaves the writer blocked inside a send, where
    // it never sees its channel close. The next attempt must still stop that
    // connection's reader and writer, and nothing more from its socket may
    // reach the page.

    #[tokio::test]
    async fn a_replaced_connection_delivers_nothing_more_and_its_reader_ends() {
        let state = WsState::new();
        let gen_a = state.begin_connection().await;
        // A 1 KiB pipe: the writer blocks as soon as the peer stops reading.
        let (client, mut server) = socket_pair_buffered(1024).await;
        let (sink, stream) = client.split();
        let (tx, rx) = mpsc::channel::<String>(256);
        assert!(state.install_sender(gen_a, tx.clone()).await);
        let (seen_tx, mut seen) = mpsc::unbounded_channel::<String>();
        let generation = Arc::clone(&state.generation);
        let task = tokio::spawn(run_workers(
            stream,
            sink,
            rx,
            move || generation.load(Ordering::SeqCst) == gen_a,
            move |text| {
                let _ = seen_tx.send(text);
            },
            |_| {},
        ));
        assert!(state.install_task(gen_a, task.abort_handle()).await);

        // The peer never reads, so these frames fill the pipe and the writer
        // stays inside its send; `tx` is kept, so its channel never closes.
        for _ in 0..8 {
            tx.send("x".repeat(4096)).await.expect("queued");
        }
        server
            .send(Message::Text("before".into()))
            .await
            .expect("peer send");
        let first = tokio::time::timeout(Duration::from_secs(5), seen.recv())
            .await
            .expect("the live connection delivers");
        assert_eq!(first.as_deref(), Some("before"));
        assert!(!task.is_finished(), "the writer is blocked on the peer");

        // The user switches servers: a newer attempt claims the slot.
        state.begin_connection().await;
        let _ = server.send(Message::Text("after".into())).await;

        let ended = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("the replaced connection's task must end without the writer's help");
        assert!(
            ended.is_err_and(|e| e.is_cancelled()),
            "the replaced connection is aborted, not left to finish"
        );
        let rest = tokio::time::timeout(Duration::from_secs(5), seen.recv())
            .await
            .expect("the reader is gone, so its frame sink is dropped");
        assert_eq!(rest, None, "no frame of a replaced connection is delivered");

        // Its socket is closed: the peer reads to the end of the stream.
        let drained = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(Ok(_)) = server.next().await {}
        })
        .await;
        assert!(
            drained.is_ok(),
            "the replaced connection's socket must close"
        );
    }

    #[tokio::test]
    async fn a_task_recorded_after_its_attempt_was_replaced_is_stopped() {
        let state = WsState::new();
        let gen_a = state.begin_connection().await;
        state.begin_connection().await;
        let task = tokio::spawn(std::future::pending::<()>());
        assert!(!state.install_task(gen_a, task.abort_handle()).await);
        let ended = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("a stale task is aborted at once");
        assert!(ended.is_err_and(|e| e.is_cancelled()));
    }

    #[tokio::test]
    async fn frames_are_dropped_once_the_connection_is_no_longer_current() {
        use std::sync::atomic::AtomicBool;
        let (client, mut server) = socket_pair().await;
        let (sink, stream) = client.split();
        let (_tx, rx) = mpsc::channel::<String>(4);
        let current = Arc::new(AtomicBool::new(true));
        let gate = Arc::clone(&current);
        let (seen_tx, mut seen) = mpsc::unbounded_channel::<String>();
        let task = tokio::spawn(run_workers(
            stream,
            sink,
            rx,
            move || gate.load(Ordering::SeqCst),
            move |text| {
                let _ = seen_tx.send(text);
            },
            |_| {},
        ));

        server.send(Message::Text("first".into())).await.unwrap();
        let first = tokio::time::timeout(Duration::from_secs(5), seen.recv())
            .await
            .expect("delivered");
        assert_eq!(first.as_deref(), Some("first"));

        current.store(false, Ordering::SeqCst);
        server.send(Message::Text("second".into())).await.unwrap();
        server.close(None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("the close ends the connection")
            .expect("no worker panicked");
        assert_eq!(seen.recv().await, None, "the stale frame was not delivered");
    }
}
