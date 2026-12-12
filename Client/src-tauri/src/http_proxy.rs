// Local TCP-to-TLS proxy for REST/HTTP requests — closes audit A-2026-07-02.
//
// Problem: HTTP API calls previously used tauri-plugin-http with
// `danger.acceptInvalidCerts`, so the REST path (which carries the bearer
// token on every request) accepted ANY certificate while the WebSocket and
// LiveKit paths were TOFU-pinned in Rust.
//
// Solution: This module starts one plain TCP listener on localhost per remote
// host. The webview fetches http://127.0.0.1:{port}/api/v1/... and the proxy
// opens a TLS connection to the real server, enforcing the same TOFU
// (Trust On First Use) fingerprint pinning as ws_proxy:
// - Unknown host  → REJECT (502) and emit `cert-tofu` (status "first_use") so
//   the UI prompts the user to confirm the fingerprint. Nothing is pinned or
//   forwarded until the user explicitly accepts (accept_cert_fingerprint), so
//   no credential is ever sent to an unconfirmed host. HTTP is the FIRST TLS
//   contact with a server (login precedes the WS connect), so this proxy
//   usually surfaces the first-use prompt. (F4/F8)
// - Pinned host   → fingerprint must match or the connection is refused and a
//   `cert-tofu` mismatch event fires (CertMismatchModal flow).
//
// Design notes (docs/architecture/http-tofu-proxy.md):
// - One request per loopback connection: the proxy reads and rewrites every
//   request's Host header to the real host, and the webview is always told
//   `Connection: close`, so no request reaches the server without the rewrite.
// - Upstream reuse (http_pool.rs): a bodyless GET/HEAD/OPTIONS, or a small
//   `POST /api/v1/batch` of reads with its body read whole first, rides an
//   idle upstream TLS connection when one exists whose handshake verified the
//   host's current pin; the pool drops a host's connections whenever its pin
//   changes, is forgotten, or fails a check. Every other request (uploads,
//   other POST/PATCH/PUT/DELETE) opens its own TLS connection with
//   `Connection: close` and runs the TOFU check, as before.
// - Each upstream socket is dialed with TCP_NODELAY: Nagle's algorithm
//   otherwise holds a small request for the server's delayed ACK, about 40 ms
//   at a low RTT (docs/architecture/http-tofu-proxy.md "TCP_NODELAY").
// - Per-host tunnels: the Connect page polls health for every profile, so
//   multiple proxies can run concurrently (bounded by profile count).
// - An upstream redirect is never relayed (http_pool's REDIRECT_REFUSED): the
//   one-shot path reads the reply through `NoRedirect`.
// - The accept loop exits after 5 consecutive errors to prevent CPU spin.

use log::{debug, info, warn};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio::time::Duration;

use crate::http_pool::{self, BoxError, ConnPool, Fresh};
use crate::tofu::{self, TofuOutcome};

/// Tauri-managed state: one running tunnel per remote host, keyed by
/// `tofu::cert_store_key`.
pub struct HttpProxyState {
    inner: Mutex<HashMap<String, ProxyEntry>>,
    /// Idle upstream connections shared by every tunnel, keyed by exact host.
    pub(crate) pool: Arc<ConnPool<TlsConn>>,
    /// Hosts already reported as pinned this app session. Every fresh upstream
    /// connection re-runs the TOFU check, so a trusted outcome would otherwise
    /// emit a `cert-tofu` event (and the webview a log line) once per
    /// connection: emit the trusted event for a host once
    /// until a `first_use` or `mismatch` is emitted for it, which clears the
    /// claim. Those actionable statuses are never gated — the first-use ceremony
    /// must be able to prompt again after the user dismisses it.
    trusted_reported: std::sync::Mutex<HashSet<String>>,
}

struct ProxyEntry {
    port: u16,
    token: String,
    // Held so that dropping the entry closes the channel and stops its accept loop.
    #[cfg_attr(not(test), allow(dead_code))]
    shutdown_tx: tokio::sync::oneshot::Sender<()>,
}

impl HttpProxyState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
            pool: ConnPool::new(),
            trusted_reported: std::sync::Mutex::new(HashSet::new()),
        }
    }

    /// Whether this host has not been reported as pinned yet, marking it
    /// reported. A poisoned lock is not fatal — the worst case is one repeated
    /// log line, never a trust decision — so recover the guard.
    fn claim_trusted_report(&self, host: &str) -> bool {
        let mut reported = crate::sync::lock(&self.trusted_reported);
        reported.insert(host.to_string())
    }

    /// Clear this host's trusted claim after a `first_use` or `mismatch`, so the
    /// next trusted outcome (a re-accepted or re-pinned cert) is reported again.
    fn clear_trusted_report(&self, host: &str) {
        crate::sync::lock(&self.trusted_reported).remove(host);
    }

    /// Remove the `remote_host` entry, but only if it still points at `port`.
    /// Used by `run_accept_loop`'s accept-error exit path to deregister a dead
    /// tunnel without racing a newer tunnel that may have already replaced it
    /// (e.g. the entry was stopped and a fresh `start_http_proxy` ran while
    /// this loop was mid-shutdown).
    async fn remove_if_port_matches(&self, remote_host: &str, port: u16) {
        let mut inner = self.inner.lock().await;
        if inner
            .get(remote_host)
            .is_some_and(|entry| entry.port == port)
        {
            inner.remove(remote_host);
        }
    }
}

use crate::proxy_common::{
    connect_tls_over, copy_with_deadline, dial_tcp, random_tunnel_token, read_request_head,
    resolve_remote_target, run_accept_loop, spawn_watched, strip_tunnel_token,
    validate_remote_host, AbortOnDrop, CountingStream, TunnelEndpoint, FORBIDDEN_RESPONSE,
};
#[cfg(test)]
use owncord_parse::proxy::MAX_UPLOAD_PROGRESS_ID_LEN;
use owncord_parse::proxy::{rewrite_request_headers, upload_progress_target};

/// Start (or reuse) a local HTTP→TLS tunnel for `remote_host` and return its
/// loopback port and path token. The webview sends its REST traffic to
/// `http://127.0.0.1:{port}/{token}`; a request without the token gets 403.
#[tauri::command]
pub async fn start_http_proxy<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, HttpProxyState>,
    remote_host: String,
) -> Result<TunnelEndpoint, String> {
    validate_remote_host(&remote_host)?;
    // Keyed like the pins and the pool, so two spellings of one server (a
    // typed profile host and a URL-parsed one) share a tunnel. The first
    // spelling stays the one the tunnel dials.
    let key = tofu::cert_store_key(&remote_host);

    let mut inner = state.inner.lock().await;

    if let Some(entry) = inner.get(&key) {
        debug!(
            "[http_proxy] reusing tunnel on port {} for {}",
            entry.port, remote_host
        );
        return Ok(TunnelEndpoint {
            port: entry.port,
            token: entry.token.clone(),
        });
    }

    let token = random_tunnel_token()?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("http proxy bind failed: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("http proxy local_addr: {e}"))?
        .port();

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let conn_app = app.clone();
    let conn_host = remote_host.clone();
    let conn_token = token.clone();
    let dead_host = key.clone();
    spawn_watched(
        "http_proxy",
        tokio::spawn(run_accept_loop(
            listener,
            shutdown_rx,
            "http_proxy",
            move |stream| {
                let app = conn_app.clone();
                let host = conn_host.clone();
                let token = conn_token.clone();
                async move {
                    if let Err(e) = handle_connection(app, stream, &host, &token).await {
                        warn!("[http_proxy] connection to {} failed: {}", host, e);
                    }
                }
            },
            move || async move {
                if let Some(state) = app.try_state::<HttpProxyState>() {
                    state.remove_if_port_matches(&dead_host, port).await;
                } else {
                    warn!(
                        "[http_proxy] state unmanaged; cannot deregister dead tunnel for {}",
                        dead_host
                    );
                }
            },
        )),
    );

    info!(
        "[http_proxy] tunnel started on 127.0.0.1:{} → {}",
        port, remote_host
    );
    inner.insert(
        key,
        ProxyEntry {
            port,
            token: token.clone(),
            shutdown_tx,
        },
    );
    Ok(TunnelEndpoint { port, token })
}

/// Stop the tunnel for `remote_host` (no-op if none is running). Tunnels live
/// for the app's lifetime; only the tests stop one.
#[cfg(test)]
async fn stop_http_proxy(
    state: tauri::State<'_, HttpProxyState>,
    remote_host: String,
) -> Result<(), String> {
    let key = tofu::cert_store_key(&remote_host);
    let mut inner = state.inner.lock().await;
    state.pool.invalidate(&key);
    if let Some(entry) = inner.remove(&key) {
        let _ = entry.shutdown_tx.send(());
        info!("[http_proxy] tunnel stopped for {}", remote_host);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// TOFU verification lives in the shared `tofu` module (crate::tofu):
// CaptureVerifier, cert_store_key, evaluate/decide, and the mismatch message.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Proxy internals
// ---------------------------------------------------------------------------

/// The upstream side of a tunnel: one TLS connection to the real server.
type TlsConn = tokio_rustls::client::TlsStream<TcpStream>;

/// Handle one proxied connection:
/// 1. Read the request headers from the loopback side
/// 2. A bodyless GET/HEAD/OPTIONS, or a read batch with its body read whole,
///    goes through the upstream connection pool (`http_pool`): an idle
///    connection whose handshake verified the current pin, or a fresh verified
///    one, kept alive for the next such request
/// 3. Any other request TLS-connects and runs the TOFU check, forwards the
///    rewritten request with `Connection: close`, then shovels bytes
///    bidirectionally
async fn handle_connection<R: Runtime>(
    app: AppHandle<R>,
    mut local: TcpStream,
    remote_host: &str,
    token: &str,
) -> Result<(), BoxError> {
    // ── 1. Read HTTP request headers (up to \r\n\r\n), 10s guard ─────────
    let raw = read_request_head(&mut local).await?;
    let Some(buf) = strip_tunnel_token(&raw, token) else {
        let _ = local.write_all(FORBIDDEN_RESPONSE).await;
        return Ok(());
    };

    // Defense-in-depth (primary validation is in start_http_proxy).
    validate_remote_host(remote_host)?;
    let store_key = tofu::cert_store_key(remote_host);

    // ── 2. Pooled path ───────────────────────────────────────────────────
    let pool = app
        .try_state::<HttpProxyState>()
        .map(|state| Arc::clone(&state.pool));
    if let Some((pool, length)) = pool.zip(pooled_body_length(&buf)) {
        let body = read_request_body(&mut local, length).await?;
        let mut request = rewrite_request_headers(&buf, remote_host, "keep-alive").into_bytes();
        request.extend_from_slice(&body);
        let pin = tofu::load_stored_fingerprint(&app, &store_key)?;
        return http_pool::forward_replayable(
            &pool,
            remote_host,
            pin.as_deref(),
            &request,
            &mut local,
            || async {
                let fresh = connect_verified(&app, remote_host, &store_key).await?;
                if let Fresh::Verified(tls, _) = &fresh {
                    http_pool::detect_dead_path(tls.get_ref().0);
                }
                Ok::<_, BoxError>(fresh)
            },
        )
        .await;
    }

    // ── 3. One-shot path: forward request + bidirectional copy ───────────
    let modified = rewrite_request_headers(&buf, remote_host, "close");
    let mut tls = match connect_verified(&app, remote_host, &store_key).await? {
        Fresh::Verified(tls, _) => tls,
        Fresh::Rejected(e) => {
            // Give the local fetch a clean HTTP failure instead of a reset.
            let _ = local.write_all(&http_pool::cert_error_response()).await;
            return Err(e);
        }
    };
    tls.write_all(modified.as_bytes()).await?;
    let result = run_data_phase(&app, &buf, &mut local, &mut tls).await;
    match result {
        Ok((to_remote, from_remote)) => {
            debug!(
                "[http_proxy] connection closed: {}B sent, {}B received",
                to_remote, from_remote
            );
        }
        Err(e) => {
            debug!("[http_proxy] bidirectional copy ended: {}", e);
        }
    }
    Ok(())
}

/// The body length of a request that rides the upstream pool (0 for a
/// bodyless GET, HEAD or OPTIONS), or `None` for one that takes the one-shot
/// path.
fn pooled_body_length(head: &[u8]) -> Option<usize> {
    if http_pool::is_replayable(head) {
        return Some(0);
    }
    http_pool::replayable_read_batch(head)
}

/// How long the loopback side has to send a pooled read batch's body.
const REQUEST_BODY_TIMEOUT: Duration = Duration::from_secs(10);

/// Read exactly `length` body bytes from the loopback side, under the same
/// 10 s guard as the head. Nothing past them is read: the webview's
/// connection carries one request.
async fn read_request_body(local: &mut TcpStream, length: usize) -> Result<Vec<u8>, BoxError> {
    let mut body = vec![0u8; length];
    tokio::time::timeout(REQUEST_BODY_TIMEOUT, local.read_exact(&mut body))
        .await
        .map_err(|_| "request body read timed out")??;
    Ok(body)
}

/// Whether a failed TLS handshake should be reported with the distinct
/// certificate code. A rustls rejection (bad certificate, protocol error) is
/// wrapped by tokio-rustls in an `io::Error` of kind `InvalidData` — the same
/// precise signal the websocket path uses (`ws_proxy::is_tls_failure`). A
/// handshake timeout, a reset, or a clean EOF means the host may simply be
/// unreachable, so it keeps the generic offline path rather than telling the
/// user its certificate could not be verified.
fn is_tls_handshake_failure(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == std::io::ErrorKind::InvalidData)
}

/// Dial the upstream TCP socket with Nagle's algorithm off. A small request is
/// otherwise held until the server's delayed ACK, about 40 ms per fresh
/// connection at a low RTT (docs/architecture/http-tofu-proxy.md, "Upstream
/// connection reuse"). Best-effort: an option the system refuses is logged and
/// the connection is used anyway, as the pooled keepalive options are.
async fn dial_upstream(dial_target: &str, limit: Duration) -> Result<TcpStream, BoxError> {
    let tcp = dial_tcp(dial_target, limit).await?;
    if let Err(e) = tcp.set_nodelay(true) {
        debug!("[http_proxy] TCP_NODELAY not set on the upstream connection: {e}");
    }
    Ok(tcp)
}

/// TLS-connect to `remote_host` and run the TOFU check (store/emit/reject).
/// Every outcome but `Trusted` drops the host's pooled connections, so none
/// outlives a pin that changed or was questioned.
async fn connect_verified<R: Runtime>(
    app: &AppHandle<R>,
    remote_host: &str,
    store_key: &str,
) -> Result<Fresh<TlsConn>, BoxError> {
    let (verifier, captured_fp) = tofu::CaptureVerifier::new();
    let tls_config = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(tls_config));

    let (server_name, dial_target) = resolve_remote_target(remote_host)?;
    let tcp = dial_upstream(&dial_target, Duration::from_secs(10)).await?;
    // A handshake that fails on the certificate or protocol is a TLS failure,
    // not an unreachable host: classify it as `Rejected` so the caller answers
    // with the distinct cert JSON instead of dropping the socket (which the
    // webview cannot tell from an offline server). A handshake that merely
    // times out — and a failed dial above — stays `Err`: that is unreachable.
    let tls = match connect_tls_over(&connector, server_name, tcp, Duration::from_secs(10)).await {
        Ok(tls) => tls,
        Err(e) => {
            if !is_tls_handshake_failure(e.as_ref()) {
                return Err(e);
            }
            return Ok(Fresh::Rejected(format!("TLS handshake failed: {e}").into()));
        }
    };

    let observed = match crate::sync::lock_checked(&captured_fp)
        .map_err(|e| format!("failed to read captured fingerprint: {e}"))?
        .clone()
        .filter(|o| !o.fingerprint.is_empty())
    {
        Some(observed) => observed,
        None => {
            return Ok(Fresh::Rejected(
                "TLS handshake completed but no certificate fingerprint was captured".into(),
            ))
        }
    };
    let fingerprint = observed.fingerprint.clone();

    let state = app.try_state::<HttpProxyState>();
    let outcome = tofu::evaluate(app, store_key, &observed)?;
    if !matches!(outcome, TofuOutcome::Trusted) {
        if let Some(state) = &state {
            state.pool.invalidate(store_key);
        }
    }
    match outcome {
        // A routine public-CA renewal was re-pinned by evaluate: as trusted.
        TofuOutcome::Trusted | TofuOutcome::Renewed { .. } => {
            // One trusted event per host until its status changes.
            // Each fresh connection re-runs this check, so without the gate a
            // busy server emits (and the webview logs) one line per new
            // connection. Unmanaged state (a test harness) reports every time.
            let first_report = state
                .as_ref()
                .is_none_or(|state| state.claim_trusted_report(store_key));
            if first_report {
                crate::ws_proxy::emit_cert_tofu(
                    app,
                    serde_json::json!({
                        "host": store_key,
                        "fingerprint": fingerprint,
                        "status": "trusted",
                    }),
                );
            }
            Ok(Fresh::Verified(tls, fingerprint))
        }
        // F4/F8: a first-use cert is NOT silently pinned or forwarded to. Reject
        // the request (502) and surface the fingerprint so the user can confirm
        // it (accept_cert_fingerprint) before any credential-bearing request is
        // sent. The connect page's health check triggers this before login.
        TofuOutcome::FirstUse => {
            info!(
                "[http_proxy] first-use cert for {} — awaiting user confirmation",
                store_key
            );
            if let Some(state) = &state {
                state.clear_trusted_report(store_key);
            }
            crate::ws_proxy::emit_cert_tofu(
                app,
                serde_json::json!({
                    "host": store_key,
                    "fingerprint": fingerprint,
                    "status": "first_use",
                }),
            );
            Ok(Fresh::Rejected(
                crate::text::cert_not_trusted(store_key).into(),
            ))
        }
        TofuOutcome::Mismatch { stored } => {
            let mismatch_msg = tofu::mismatch_message(store_key, &stored, &fingerprint);
            warn!(
                "[http_proxy] TOFU check FAILED for {} — certificate fingerprint mismatch",
                store_key
            );
            if let Some(state) = &state {
                state.clear_trusted_report(store_key);
            }
            crate::ws_proxy::emit_cert_tofu(
                app,
                serde_json::json!({
                    "host": store_key,
                    "fingerprint": fingerprint,
                    "status": "mismatch",
                    "message": mismatch_msg,
                    "storedFingerprint": stored,
                }),
            );
            Ok(Fresh::Rejected(mismatch_msg.into()))
        }
    }
}

/// Emit one `upload-progress` event. The payload shape is the webview's
/// `UploadProgress` (`src/platform/contracts/http.ts`); keep the two in step.
fn emit_upload_progress<R: Runtime>(app: &AppHandle<R>, id: &str, sent: u64, total: u64) {
    let _ = app.emit(
        "upload-progress",
        serde_json::json!({ "id": id, "sent": sent, "total": total }),
    );
}

/// Emit interval for upload progress. A UI progress bar does not need a tick
/// per socket chunk, and `copy_bidirectional` can move many small reads.
const UPLOAD_PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

/// Copy the request/response data phase, reporting bytes read from the
/// loopback side to `upload-progress` while an upload is in flight. An upload
/// is any request carrying both `X-Upload-Id` and `Content-Length`; every
/// other request is copied exactly as before.
async fn run_data_phase<R, L, U>(
    app: &AppHandle<R>,
    request_head: &[u8],
    local: &mut L,
    tls: &mut U,
) -> std::io::Result<(u64, u64)>
where
    R: Runtime,
    L: AsyncRead + AsyncWrite + Unpin,
    U: AsyncRead + AsyncWrite + Unpin,
{
    let mut tls = NoRedirect::new(tls);
    let tls = &mut tls;
    let Some(target) = upload_progress_target(request_head) else {
        return copy_with_deadline(local, tls, DATA_PHASE_IDLE_TIMEOUT).await;
    };
    let counter = Arc::new(AtomicU64::new(0));
    let mut counted = CountingStream::new(&mut *local, Arc::clone(&counter));
    let _ticker = AbortOnDrop(tokio::spawn({
        let app = app.clone();
        let counter = Arc::clone(&counter);
        async move {
            loop {
                tokio::time::sleep(UPLOAD_PROGRESS_INTERVAL).await;
                emit_upload_progress(
                    &app,
                    &target.id,
                    counter.load(Ordering::Relaxed),
                    target.total,
                );
            }
        }
    }));
    copy_with_deadline(&mut counted, tls, DATA_PHASE_IDLE_TIMEOUT).await
}

/// Most of a one-shot reply [`NoRedirect`] holds back to find its status line.
const MAX_HELD_HEAD: usize = 64 * 1024;

/// The upstream side of a one-shot exchange, as the webview reads it: an
/// upstream redirect becomes [`http_pool::REDIRECT_REFUSED`] and the end of
/// the reply, as on the pooled path. The reply is held back until its final
/// head is complete, then relayed with that head's `Connection` fields
/// replaced by one `Connection: close` (as the pooled path does), so the
/// webview sends no second request on the loopback connection even when the
/// server keeps it alive, and every request gets this check. A head too long
/// to hold is refused the same way; one cut short by the server is relayed as
/// far as it came. Writes pass through untouched.
///
/// Interim 1xx heads are held with the final head rather than passed at once.
/// A request that waited for `100 Continue` before sending its body would wait
/// for the server's own timeout here; the webview sends no `Expect:
/// 100-continue`, and the server answers before reading a body it refuses.
struct NoRedirect<U> {
    inner: U,
    state: ReplyState,
}

enum ReplyState {
    /// Reading the head; `start` is where the head not yet passed begins.
    Holding {
        held: Vec<u8>,
        start: usize,
    },
    /// Handing over the held bytes, then passing.
    Releasing {
        held: Vec<u8>,
        sent: usize,
    },
    Passing,
    /// Handing over the refusal, then the end of the reply.
    Refusing {
        sent: usize,
    },
}

/// What the held bytes show so far.
enum HeldHead {
    NeedMore,
    /// An interim head ends at this offset; the next head starts there.
    Interim(usize),
    Refuse,
    /// The final head spans these offsets; it is relayed with its
    /// connection closed.
    Final(usize, usize),
    /// A protocol switch, relayed as it came.
    Release,
}

fn read_held(held: &[u8], start: usize) -> HeldHead {
    let rest = &held[start..];
    let Some(line_end) = rest.iter().position(|&b| b == b'\n') else {
        return HeldHead::NeedMore;
    };
    let line = &rest[..line_end];
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    match http_pool::status_code(line) {
        None => HeldHead::Refuse,
        Some(status) if http_pool::is_redirect(status) => HeldHead::Refuse,
        Some(status) if (100..=199).contains(&status) && status != 101 => match head_end(rest) {
            Some(end) => HeldHead::Interim(start + end),
            None => HeldHead::NeedMore,
        },
        Some(101) => HeldHead::Release,
        Some(_) => match head_end(rest) {
            Some(end) => HeldHead::Final(start, start + end),
            None => HeldHead::NeedMore,
        },
    }
}

/// Where the head at the start of `bytes` ends: just past its blank line.
fn head_end(bytes: &[u8]) -> Option<usize> {
    let mut line_start = 0;
    while let Some(len) = bytes[line_start..].iter().position(|&b| b == b'\n') {
        let line = &bytes[line_start..line_start + len];
        line_start += len + 1;
        if line.is_empty() || line == b"\r" {
            return Some(line_start);
        }
    }
    None
}

/// Copy as much of `from` as fits into `out`; returns how much.
fn hand_over(from: &[u8], out: &mut tokio::io::ReadBuf<'_>) -> usize {
    let n = from.len().min(out.remaining());
    out.put_slice(&from[..n]);
    n
}

impl<U> NoRedirect<U> {
    fn new(inner: U) -> Self {
        Self {
            inner,
            state: ReplyState::Holding {
                held: Vec::new(),
                start: 0,
            },
        }
    }
}

impl<U: AsyncRead + Unpin> AsyncRead for NoRedirect<U> {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        out: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        use std::task::Poll;
        let this = self.get_mut();
        loop {
            match &mut this.state {
                ReplyState::Passing => {
                    return std::pin::Pin::new(&mut this.inner).poll_read(cx, out)
                }
                ReplyState::Releasing { held, sent } => {
                    *sent += hand_over(&held[*sent..], out);
                    if *sent == held.len() {
                        this.state = ReplyState::Passing;
                    }
                    return Poll::Ready(Ok(()));
                }
                ReplyState::Refusing { sent } => {
                    *sent += hand_over(&http_pool::REDIRECT_REFUSED[*sent..], out);
                    return Poll::Ready(Ok(()));
                }
                ReplyState::Holding { held, start } => match read_held(held, *start) {
                    HeldHead::Interim(next) => *start = next,
                    HeldHead::Refuse => this.state = ReplyState::Refusing { sent: 0 },
                    HeldHead::Final(head_start, head_end) => {
                        let mut closed = held[..head_start].to_vec();
                        closed.extend(http_pool::close_for_webview(&held[head_start..head_end]));
                        closed.extend_from_slice(&held[head_end..]);
                        this.state = ReplyState::Releasing {
                            held: closed,
                            sent: 0,
                        };
                    }
                    HeldHead::Release => {
                        let held = std::mem::take(held);
                        this.state = ReplyState::Releasing { held, sent: 0 };
                    }
                    HeldHead::NeedMore if held.len() >= MAX_HELD_HEAD => {
                        this.state = ReplyState::Refusing { sent: 0 };
                    }
                    HeldHead::NeedMore => {
                        let mut chunk = [0u8; 8 * 1024];
                        let mut buf = tokio::io::ReadBuf::new(&mut chunk);
                        match std::pin::Pin::new(&mut this.inner).poll_read(cx, &mut buf) {
                            Poll::Pending => return Poll::Pending,
                            Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                            Poll::Ready(Ok(())) if buf.filled().is_empty() => {
                                let held = std::mem::take(held);
                                this.state = ReplyState::Releasing { held, sent: 0 };
                            }
                            Poll::Ready(Ok(())) => held.extend_from_slice(buf.filled()),
                        }
                    }
                },
            }
        }
    }
}

impl<U: AsyncWrite + Unpin> AsyncWrite for NoRedirect<U> {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.get_mut().inner).poll_write(cx, buf)
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

/// Idle bound for the data-copy phase of a tunneled connection (step 3
/// above): the connection is reclaimed after this long with no byte moving
/// either way. The header read, TCP connect, and TLS handshake phases use a
/// tight 10s guard. This one only reclaims a connection that is genuinely
/// stuck (a remote that completes the TLS handshake and then neither responds
/// nor closes). A transfer that is slow but moving is never cut here: the
/// server ends it at its own transfer lifetime (up to an hour) with a 408 the
/// webview can explain, and the server abandons a stalled body after 30 s,
/// well inside this window.
pub(crate) const DATA_PHASE_IDLE_TIMEOUT: Duration = Duration::from_secs(600);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    async fn loopback_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let client = TcpStream::connect(listener.local_addr().expect("addr"))
            .await
            .expect("connect");
        let (accepted, _) = listener.accept().await.expect("accept");
        (client, accepted)
    }

    #[test]
    fn only_bodyless_reads_and_the_read_batch_take_the_pooled_path() {
        let pooled: [(&[u8], usize); 5] = [
            (b"GET /api/v1/auth/me HTTP/1.1\r\nHost: h\r\n\r\n", 0),
            (b"HEAD /api/v1/files/1 HTTP/1.1\r\nHost: h\r\n\r\n", 0),
            (
                b"OPTIONS /api/v1/ HTTP/1.1\r\nHost: h\r\nContent-Length: 0\r\n\r\n",
                0,
            ),
            (
                b"POST /api/v1/batch HTTP/1.1\r\nHost: h\r\nContent-Length: 44\r\n\r\n",
                44,
            ),
            (
                b"POST /api/v1/batch HTTP/1.1\r\nhost: h\r\ncontent-length:7\r\n\r\n",
                7,
            ),
        ];
        for (head, length) in pooled {
            assert_eq!(
                pooled_body_length(head),
                Some(length),
                "{}",
                String::from_utf8_lossy(head)
            );
        }
        let one_shot: [&[u8]; 7] = [
            b"POST /api/v1/batch HTTP/1.1\r\nHost: h\r\nTransfer-Encoding: chunked\r\n\r\n",
            b"POST /api/v1/batch HTTP/1.1\r\nHost: h\r\nContent-Length: 70000\r\n\r\n",
            b"POST /api/v1/batch HTTP/1.1\r\nHost: h\r\nContent-Length : 44\r\n\r\n",
            b"POST /api/v1/messages HTTP/1.1\r\nHost: h\r\nContent-Length: 44\r\n\r\n",
            b"POST /api/v1/auth/login HTTP/1.1\r\nHost: h\r\nContent-Length: 44\r\n\r\n",
            b"PATCH /api/v1/users/me HTTP/1.1\r\nHost: h\r\nContent-Length: 2\r\n\r\n",
            b"GET /api/v1/auth/me HTTP/1.1\r\nHost: h\r\nContent-Length: 4\r\n\r\n",
        ];
        for head in one_shot {
            assert_eq!(
                pooled_body_length(head),
                None,
                "{}",
                String::from_utf8_lossy(head)
            );
        }
    }

    #[tokio::test]
    async fn a_batch_body_is_read_exactly_even_when_it_arrives_in_parts() {
        use tokio::io::AsyncReadExt;
        let (mut client, mut accepted) = loopback_pair().await;
        let writer = tokio::spawn(async move {
            client.write_all(b"{\"requests\"").await.expect("part");
            tokio::time::sleep(Duration::from_millis(20)).await;
            client.write_all(b":[]}NEXT").await.expect("rest");
            client
        });
        let body = read_request_body(&mut accepted, 15).await.expect("body");
        assert_eq!(body, b"{\"requests\":[]}");
        let mut after = [0u8; 4];
        accepted.read_exact(&mut after).await.expect("bytes after");
        assert_eq!(&after, b"NEXT", "nothing past Content-Length is read");
        drop(writer.await.expect("writer"));
    }

    #[tokio::test]
    async fn a_batch_body_cut_short_is_an_error_not_a_short_request() {
        let (mut client, mut accepted) = loopback_pair().await;
        client.write_all(b"{\"req").await.expect("part");
        drop(client);
        assert!(read_request_body(&mut accepted, 16).await.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_batch_body_that_stalls_times_out() {
        let (mut client, mut accepted) = loopback_pair().await;
        client.write_all(b"{\"req").await.expect("part");
        let err = read_request_body(&mut accepted, 16)
            .await
            .expect_err("a stalled body is an error");
        assert_eq!(err.to_string(), "request body read timed out");
        drop(client);
    }

    // Every upstream socket the tunnel opens must have Nagle's algorithm off:
    // a fresh connection otherwise holds the request until the server's
    // delayed ACK, about 40 ms at a low RTT. Both the one-shot and the pooled
    // path dial through `connect_verified`, which dials via `dial_upstream`
    // before the handshake, so the option is on the raw socket and this
    // assertion covers both paths.
    #[tokio::test]
    async fn upstream_socket_has_nodelay_set() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _accepted = listener.accept().await;
        });

        let tcp = dial_upstream(&addr.to_string(), Duration::from_secs(5))
            .await
            .expect("dial upstream");
        assert!(
            tcp.nodelay().expect("read nodelay"),
            "dial_upstream must set TCP_NODELAY on the upstream socket"
        );
    }

    // A rustls rejection (bad certificate, protocol error)
    // reaches here as an `io::Error` of kind `InvalidData` and must be a
    // certificate failure, but a handshake timeout, a reset or a clean EOF
    // means the host may simply be unreachable, so it keeps the generic
    // offline path.
    #[test]
    fn a_handshake_rejection_is_certificate_but_network_failures_are_not() {
        let invalid_data = std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "invalid peer certificate: UnknownIssuer",
        );
        assert!(is_tls_handshake_failure(&invalid_data));

        assert!(!is_tls_handshake_failure(&std::io::Error::new(
            std::io::ErrorKind::ConnectionReset,
            "connection reset by peer",
        )));
        assert!(!is_tls_handshake_failure(&std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "tls handshake eof",
        )));
        assert!(!is_tls_handshake_failure(&std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "broken pipe",
        )));
        assert!(!is_tls_handshake_failure(&std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "TLS handshake timed out",
        )));
    }

    /// Run the one-shot data phase over in-memory streams: `reply` is what the
    /// server answers. Yields what the webview received.
    async fn one_shot(request: &[u8], reply: &'static [u8]) -> String {
        use tokio::io::{duplex, AsyncReadExt};
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let (mut local, mut webview) = duplex(64 * 1024);
        let (mut upstream, mut server) = duplex(64 * 1024);
        tokio::spawn(async move {
            let _ = server.write_all(reply).await;
            let mut rest = Vec::new();
            let _ = server.read_to_end(&mut rest).await;
        });
        webview.shutdown().await.expect("end the request");
        let phase = tokio::time::timeout(
            Duration::from_secs(5),
            run_data_phase(app.handle(), request, &mut local, &mut upstream),
        )
        .await
        .expect("data phase ends");
        assert!(phase.is_ok(), "data phase failed: {phase:?}");
        drop(local);
        let mut got = String::new();
        webview.read_to_string(&mut got).await.expect("read");
        got
    }

    const POST: &[u8] = b"POST /api/v1/x HTTP/1.1\r\nHost: h\r\nContent-Length: 0\r\n\r\n";

    #[tokio::test]
    async fn the_one_shot_path_answers_an_upstream_redirect_with_an_error() {
        for status in [
            "301 Moved Permanently",
            "302 Found",
            "303 See Other",
            "307 Temporary Redirect",
            "308 Permanent Redirect",
        ] {
            let reply: &'static [u8] = Box::leak(
                format!(
                    "HTTP/1.1 {status}\r\nLocation: http://127.0.0.1:1234/x\r\nContent-Length: 0\r\n\r\n"
                )
                .into_bytes()
                .into_boxed_slice(),
            );
            let got = one_shot(POST, reply).await;
            assert!(got.starts_with("HTTP/1.1 502 "), "{status}: {got:?}");
            assert!(
                !got.to_ascii_lowercase().contains("location"),
                "{status}: {got:?}"
            );
        }
        // After an interim answer too.
        let got = one_shot(
            POST,
            b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1234/\r\n\r\n",
        )
        .await;
        assert!(!got.contains("127.0.0.1:1234"), "{got:?}");
        assert!(got.contains("HTTP/1.1 502 "), "{got:?}");
    }

    #[tokio::test]
    async fn the_one_shot_path_relays_other_answers_with_the_connection_closed() {
        for (reply, expected) in [
            (
                &b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"[..],
                &b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"[..],
            ),
            (
                b"HTTP/1.1 304 Not Modified\r\nETag: \"a\"\r\n\r\n",
                b"HTTP/1.1 304 Not Modified\r\nETag: \"a\"\r\nConnection: close\r\n\r\n",
            ),
            (
                b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n",
                b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            ),
            (
                b"HTTP/1.1 404 Not Found\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n",
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            ),
        ] {
            let got = one_shot(POST, reply).await;
            assert_eq!(got.as_bytes(), expected, "{got:?}");
        }
        let upload = b"POST /api/v1/files HTTP/1.1\r\nHost: h\r\nX-Upload-Id: u1\r\nContent-Length: 0\r\n\r\n";
        let reply: &'static [u8] =
            b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1234/\r\n\r\n";
        assert!(one_shot(upload, reply).await.starts_with("HTTP/1.1 502 "));
    }

    #[tokio::test]
    async fn the_one_shot_path_closes_a_connection_the_server_keeps_alive() {
        // The server ignores the request's `Connection: close` and keeps the
        // connection open; the webview must still send nothing more on it.
        let got = one_shot(
            POST,
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nokHTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1234/\r\n\r\n",
        )
        .await;
        let head = got.split("\r\n\r\n").next().unwrap_or_default();
        assert!(head.contains("\r\nConnection: close"), "{got:?}");
    }

    // Regression: the accept-error exit path in run_accept_loop must be able to
    // deregister its own dead entry, but must NOT clobber a newer tunnel that
    // has since replaced it under the same remote_host key.
    #[tokio::test]
    async fn remove_if_port_matches_removes_only_matching_entry() {
        let state = HttpProxyState::new();
        {
            let (tx, _rx) = tokio::sync::oneshot::channel::<()>();
            let mut inner = state.inner.lock().await;
            inner.insert(
                "example.com:8443".to_string(),
                ProxyEntry {
                    port: 4242,
                    token: "tok".to_string(),
                    shutdown_tx: tx,
                },
            );
        }

        // A stale loop reporting a port that no longer matches the live
        // entry must leave the current entry alone.
        state.remove_if_port_matches("example.com:8443", 9999).await;
        assert_eq!(
            state
                .inner
                .lock()
                .await
                .get("example.com:8443")
                .map(|e| e.port),
            Some(4242),
            "mismatched port must not remove a newer tunnel's entry"
        );

        // A loop reporting its own still-current port must remove it.
        state.remove_if_port_matches("example.com:8443", 4242).await;
        assert!(
            state.inner.lock().await.get("example.com:8443").is_none(),
            "matching port must deregister the dead tunnel"
        );
    }

    #[test]
    fn rewrite_replaces_host_and_forces_close() {
        let raw = b"GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:5000\r\nAccept: */*\r\n\r\n";
        let out = rewrite_request_headers(raw, "example.com:8443", "close");
        assert!(out.contains("Host: example.com:8443\r\n"));
        assert!(!out.contains("127.0.0.1"));
        assert!(out.to_ascii_lowercase().contains("connection: close"));
        assert!(out.ends_with("\r\n\r\n"));
    }

    #[test]
    fn rewrite_overrides_existing_keepalive() {
        let raw = b"POST /x HTTP/1.1\r\nHost: 127.0.0.1:5000\r\nConnection: keep-alive\r\n\r\n";
        let out = rewrite_request_headers(raw, "example.com:8443", "close");
        assert!(out.contains("Connection: close\r\n"));
        assert!(!out.to_ascii_lowercase().contains("keep-alive"));
        // Exactly one Connection header.
        assert_eq!(
            out.to_ascii_lowercase().matches("\r\nconnection:").count(),
            1
        );
    }

    // A pooled request keeps its upstream connection open, and the Host
    // rewrite still applies to it exactly as to a one-shot request.
    #[test]
    fn rewrite_for_a_pooled_request_keeps_alive_and_still_rewrites_host() {
        let raw =
            b"GET /api/v1/emoji HTTP/1.1\r\nHost: 127.0.0.1:5000\r\nConnection: close\r\n\r\n";
        let out = rewrite_request_headers(raw, "example.com:8443", "keep-alive");
        assert!(out.contains("Host: example.com:8443\r\n"));
        assert!(!out.contains("127.0.0.1"));
        assert!(out.contains("Connection: keep-alive\r\n"));
        assert_eq!(
            out.to_ascii_lowercase().matches("\r\nconnection:").count(),
            1
        );
    }

    #[test]
    fn rewrite_preserves_other_headers_and_body_boundary() {
        let raw = b"POST /api/v1/auth/login HTTP/1.1\r\nHost: 127.0.0.1:9\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n";
        let out = rewrite_request_headers(raw, "myserver.lan:8443", "close");
        assert!(out.contains("Content-Type: application/json\r\n"));
        assert!(out.contains("Content-Length: 2\r\n"));
        assert!(out.ends_with("\r\n\r\n"));
    }

    #[test]
    fn upload_target_requires_both_id_and_length() {
        let with_both =
            b"POST /api/v1/uploads HTTP/1.1\r\nX-Upload-Id: u-1\r\nContent-Length: 2048\r\n\r\n";
        let target = upload_progress_target(with_both).expect("id + length is an upload");
        assert_eq!(target.id, "u-1");
        assert_eq!(target.total, 2048);

        let no_id = b"POST /api/v1/uploads HTTP/1.1\r\nContent-Length: 2048\r\n\r\n";
        assert!(
            upload_progress_target(no_id).is_none(),
            "a request without the correlation header is not reported"
        );

        let no_length = b"POST /api/v1/uploads HTTP/1.1\r\nX-Upload-Id: u-1\r\n\r\n";
        assert!(
            upload_progress_target(no_length).is_none(),
            "a chunked or bodyless request has no total to report against"
        );

        let empty_length =
            b"POST /api/v1/uploads HTTP/1.1\r\nX-Upload-Id: u-1\r\nContent-Length: 0\r\n\r\n";
        assert!(upload_progress_target(empty_length).is_none());
    }

    #[test]
    fn upload_target_rejects_an_overlong_id() {
        let mut raw = b"POST /api/v1/uploads HTTP/1.1\r\nX-Upload-Id: ".to_vec();
        raw.extend(std::iter::repeat_n(b'x', MAX_UPLOAD_PROGRESS_ID_LEN + 1));
        raw.extend_from_slice(b"\r\nContent-Length: 10\r\n\r\n");
        assert!(
            upload_progress_target(&raw).is_none(),
            "an unbounded id must not be echoed back in an event"
        );
    }

    // The copy_with_deadline stall test lives in
    // proxy_common.rs now, next to the shared helper.

    // The trusted `cert-tofu` report is one per host until a
    // first_use or mismatch for that host clears the claim.
    // A busy server's every REST call re-runs the TOFU check on its own tunnel
    // connection, and a report per call is the log noise the item named.
    #[test]
    fn trusted_report_is_claimed_once_per_host() {
        let state = HttpProxyState::new();
        assert!(
            state.claim_trusted_report("chat.example:8443"),
            "the first trusted report for a host must be emitted"
        );
        assert!(
            !state.claim_trusted_report("chat.example:8443"),
            "a repeat report for the same host must be suppressed"
        );
        assert!(
            state.claim_trusted_report("other.example:8443"),
            "a different host is its own first report"
        );

        // A mismatch (or first use) clears the claim: once the user re-accepts,
        // the next trusted outcome is reported again.
        state.clear_trusted_report("chat.example:8443");
        assert!(
            state.claim_trusted_report("chat.example:8443"),
            "trusted after a cleared claim must be emitted again"
        );
        assert!(
            !state.claim_trusted_report("other.example:8443"),
            "clearing one host leaves another host's claim in place"
        );
    }

    // ── start_http_proxy endpoint and path token ────────────────────────────

    #[tokio::test]
    async fn a_reused_tunnel_keeps_its_token_and_refuses_requests_without_it() {
        use tokio::io::AsyncReadExt;
        let app = tauri::test::mock_builder()
            .manage(HttpProxyState::new())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let host = "127.0.0.1:9".to_string();

        let first = start_http_proxy(app.handle().clone(), app.state(), host.clone())
            .await
            .expect("first start");
        let second = start_http_proxy(app.handle().clone(), app.state(), host.clone())
            .await
            .expect("second start");
        assert_eq!(first, second, "reuse must return the same port and token");
        assert_eq!(first.token.len(), 64);

        for request in [
            "GET /api/v1/health HTTP/1.1\r\nHost: x\r\n\r\n".to_string(),
            format!(
                "GET /{}/api/v1/health HTTP/1.1\r\nHost: x\r\n\r\n",
                "cd".repeat(32)
            ),
        ] {
            let mut client = TcpStream::connect(("127.0.0.1", first.port))
                .await
                .expect("connect");
            client.write_all(request.as_bytes()).await.expect("write");
            let mut reply = Vec::new();
            tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut reply))
                .await
                .expect("reply in time")
                .expect("read");
            assert_eq!(reply, FORBIDDEN_RESPONSE, "request: {request:?}");
        }

        stop_http_proxy(app.state(), host).await.expect("stop");
    }

    #[tokio::test]
    async fn stopping_a_tunnel_closes_its_parked_connection_and_a_restart_serves() {
        use tokio::io::AsyncReadExt;
        let app = tauri::test::mock_builder()
            .manage(HttpProxyState::new())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let host = "127.0.0.1:9".to_string();

        let first = start_http_proxy(app.handle().clone(), app.state(), host.clone())
            .await
            .expect("first start");
        let mut parked = TcpStream::connect(("127.0.0.1", first.port))
            .await
            .expect("connect");
        let partial = format!("GET /{}/api/v1/health HTTP/1.1\r\nHost: x\r\n", first.token);
        parked.write_all(partial.as_bytes()).await.expect("write");

        stop_http_proxy(app.state(), host.clone())
            .await
            .expect("stop");
        let mut buf = Vec::new();
        let closed = tokio::time::timeout(Duration::from_secs(5), parked.read_to_end(&mut buf))
            .await
            .expect("parked connection closes after stop");
        assert!(closed.is_err() || buf.is_empty());

        let second = start_http_proxy(app.handle().clone(), app.state(), host.clone())
            .await
            .expect("second start");
        let mut client = TcpStream::connect(("127.0.0.1", second.port))
            .await
            .expect("connect");
        client
            .write_all(b"GET /x HTTP/1.1\r\nHost: x\r\n\r\n")
            .await
            .expect("write");
        let mut reply = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut reply))
            .await
            .expect("reply in time")
            .expect("read");
        assert_eq!(reply, FORBIDDEN_RESPONSE);

        stop_http_proxy(app.state(), host).await.expect("stop");
    }

    #[tokio::test]
    async fn two_spellings_of_one_host_share_one_tunnel() {
        let app = tauri::test::mock_builder()
            .manage(HttpProxyState::new())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");

        let typed = start_http_proxy(app.handle().clone(), app.state(), "Chat.Example".into())
            .await
            .expect("typed start");
        let parsed = start_http_proxy(app.handle().clone(), app.state(), "chat.example:443".into())
            .await
            .expect("parsed start");
        assert_eq!(typed, parsed, "one server must get one listener");

        // Stopping by either spelling stops the shared tunnel.
        stop_http_proxy(app.state(), "chat.example".into())
            .await
            .expect("stop");
        let state: tauri::State<'_, HttpProxyState> = app.state();
        assert!(state.inner.lock().await.is_empty());
    }
}
