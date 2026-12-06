//! Helpers shared by the two loopback TLS proxies (`http_proxy`, `livekit_proxy`),
//! and the upstream dialer the chat socket (`ws_proxy`) uses too.
//!
//! Each proxy keeps only what is genuinely different — its state type, its
//! header-rewrite policy (REST wants `Connection: close`; the LiveKit signal
//! request wants `Origin` rewritten), and its verifier (TOFU capture vs
//! pinned) — and pulls the rest from here. The long-lived data phase of the
//! LiveKit tunnel deliberately keeps a plain `io::copy_bidirectional` (a WS
//! connection may idle for hours), while the request/response HTTP tunnel
//! wraps the same copy in [`copy_with_deadline`], which cuts it only after a
//! stretch with no bytes moving.

use futures_util::stream::{FuturesUnordered, StreamExt};
use log::{debug, error, info, warn};
use rustls::pki_types::ServerName;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{self, AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio::time::timeout;

#[cfg(test)]
use owncord_parse::proxy::content_length;
pub(crate) use owncord_parse::proxy::{
    header_value, split_host_port, strip_tunnel_token, validate_remote_host,
};

/// Derive the TLS `ServerName` (SNI) and the TCP dial target from a
/// `remote_host` string.
pub(crate) fn resolve_remote_target(
    remote_host: &str,
) -> Result<(ServerName<'static>, String), String> {
    let (hostname, port) = split_host_port(remote_host)?;
    let server_name = if let Ok(ip) = hostname.parse::<IpAddr>() {
        ServerName::IpAddress(ip.into())
    } else {
        ServerName::try_from(hostname.to_string())
            .map_err(|e| format!("invalid server name '{hostname}': {e}"))?
    };

    let dial_target = if hostname.contains(':') {
        format!("[{hostname}]:{port}")
    } else {
        format!("{hostname}:{port}")
    };
    Ok((server_name, dial_target))
}

/// Dial `dial_target` and complete the TLS handshake, bounding each step by
/// `limit`.
///
/// Both steps must be bounded. A peer that accepts the TCP connection and then
/// never answers the ClientHello blocks the handshake forever, and the calling
/// task holds `local` without polling it, so the SDK closing its side never
/// cancels it.
pub(crate) async fn connect_tls(
    connector: &tokio_rustls::TlsConnector,
    server_name: ServerName<'static>,
    dial_target: &str,
    limit: Duration,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, Box<dyn std::error::Error + Send + Sync>> {
    let tcp = dial_tcp(dial_target, limit).await?;
    connect_tls_over(connector, server_name, tcp, limit).await
}

/// Dial the upstream TCP connection through [`dial_any`], bounded by `limit`
/// (name resolution included).
///
/// Split from [`connect_tls`] so a caller that must configure the socket
/// before the handshake (the REST tunnel sets TCP_NODELAY) can dial, adjust,
/// then hand the stream to [`connect_tls_over`]. The LiveKit tunnel keeps
/// calling [`connect_tls`] and is unaffected.
pub(crate) async fn dial_tcp(
    dial_target: &str,
    limit: Duration,
) -> Result<TcpStream, Box<dyn std::error::Error + Send + Sync>> {
    let tcp = timeout(limit, dial_any(dial_target))
        .await
        .map_err(|_| Box::<dyn std::error::Error + Send + Sync>::from("TCP connect timed out"))??;
    Ok(tcp)
}

/// How long a connection attempt runs alone before the next address starts
/// beside it (RFC 8305's "Connection Attempt Delay").
const CONNECTION_ATTEMPT_DELAY: Duration = Duration::from_millis(250);

/// Resolve `dial_target` (`host:port`, an IPv6 literal in brackets) and
/// connect to whichever of its addresses answers first, both address
/// families raced as [`connect_first`] describes. An address whose network
/// path drops packets therefore costs [`CONNECTION_ATTEMPT_DELAY`] instead of
/// the system's whole connect timeout.
///
/// Not bounded on its own: every caller runs it inside its connect limit
/// ([`dial_tcp`], the chat socket's handshake timeout), and dropping the
/// future closes every attempt still in flight.
pub(crate) async fn dial_any(dial_target: &str) -> io::Result<TcpStream> {
    let addrs = tokio::net::lookup_host(dial_target).await?;
    connect_first(
        interleave_families(addrs),
        CONNECTION_ATTEMPT_DELAY,
        TcpStream::connect,
    )
    .await
}

/// Order resolved addresses so the two families alternate, starting with the
/// family of the first address the resolver returned (RFC 8305 section 4).
/// A repeated address is tried once.
fn interleave_families(addrs: impl IntoIterator<Item = SocketAddr>) -> Vec<SocketAddr> {
    let mut unique: Vec<SocketAddr> = Vec::new();
    for addr in addrs {
        if !unique.contains(&addr) {
            unique.push(addr);
        }
    }
    let lead_is_v6 = unique.first().is_some_and(SocketAddr::is_ipv6);
    let mut ordered = Vec::with_capacity(unique.len());
    let (lead, other): (Vec<SocketAddr>, Vec<SocketAddr>) = unique
        .into_iter()
        .partition(|addr| addr.is_ipv6() == lead_is_v6);
    let (mut lead, mut other) = (lead.into_iter(), other.into_iter());
    loop {
        let (a, b) = (lead.next(), other.next());
        if a.is_none() && b.is_none() {
            return ordered;
        }
        ordered.extend(a);
        ordered.extend(b);
    }
}

/// The error for an address list with nothing in it, worded as tokio words a
/// name that resolves to no address.
fn no_address_error() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "could not resolve to any address",
    )
}

/// Connect to the first of `addrs` that accepts, RFC 8305 style: the attempts
/// start in order, each next one `attempt_delay` after the one before, or at
/// once when an attempt fails. The first connection wins; every attempt
/// still in flight is dropped (its socket closed) before this returns. When
/// all fail, the error of the last one to fail comes back.
///
/// Generic over `connect` so a test can script how each address answers.
async fn connect_first<T, F, Fut>(
    addrs: Vec<SocketAddr>,
    attempt_delay: Duration,
    mut connect: F,
) -> io::Result<T>
where
    F: FnMut(SocketAddr) -> Fut,
    Fut: Future<Output = io::Result<T>>,
{
    let mut queue = addrs.into_iter();
    let mut attempts = FuturesUnordered::new();
    let mut last_error = None;
    let next_start = tokio::time::sleep(attempt_delay);
    tokio::pin!(next_start);
    loop {
        // Each pass starts the next address: the first one, the one after a
        // failure, or the one whose delay is up.
        if let Some(addr) = queue.next() {
            attempts.push(connect(addr));
            next_start
                .as_mut()
                .reset(tokio::time::Instant::now() + attempt_delay);
        }
        if attempts.is_empty() {
            return Err(last_error.unwrap_or_else(no_address_error));
        }
        tokio::select! {
            biased;
            Some(result) = attempts.next() => match result {
                Ok(conn) => return Ok(conn),
                Err(e) => last_error = Some(e),
            },
            () = &mut next_start, if !queue.as_slice().is_empty() => {}
        }
    }
}

/// Complete the TLS handshake over an already-dialed `tcp`, bounded by
/// `limit` (the same mandatory bound [`connect_tls`] documents).
pub(crate) async fn connect_tls_over(
    connector: &tokio_rustls::TlsConnector,
    server_name: ServerName<'static>,
    tcp: TcpStream,
    limit: Duration,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, Box<dyn std::error::Error + Send + Sync>> {
    let tls = timeout(limit, connector.connect(server_name, tcp))
        .await
        .map_err(|_| {
            Box::<dyn std::error::Error + Send + Sync>::from("TLS handshake timed out")
        })??;
    Ok(tls)
}

/// How many bytes of a request head the proxies read without finding its end.
const MAX_REQUEST_HEAD: usize = 16_384;
/// The most bytes of the loopback queue one peek looks at. A webview request
/// head is about 1 KiB.
const HEAD_PEEK_WINDOW: usize = 4096;
/// How long the loopback side has to send a whole request head.
const REQUEST_HEAD_TIMEOUT: Duration = Duration::from_secs(10);

/// Read the HTTP request head from the loopback side, up to and including the
/// `\r\n\r\n` terminator, under a 10s guard with a 16 KiB cap. Shared by both
/// proxies (the stalled-client guard).
///
/// It peeks at the socket's receive queue and then consumes exactly the head,
/// so any body behind it stays in the socket for the data phase. A head that
/// arrives whole costs one peek and one read, not one read per byte.
pub(crate) async fn read_request_head(
    local: &mut TcpStream,
) -> Result<Vec<u8>, Box<dyn std::error::Error + Send + Sync>> {
    let mut head = Vec::with_capacity(HEAD_PEEK_WINDOW);
    timeout(REQUEST_HEAD_TIMEOUT, async {
        let mut window = [0u8; HEAD_PEEK_WINDOW];
        loop {
            let room = (MAX_REQUEST_HEAD + 1 - head.len()).min(HEAD_PEEK_WINDOW);
            let peeked = local.peek(&mut window[..room]).await?;
            if peeked == 0 {
                return Err(Box::<dyn std::error::Error + Send + Sync>::from(
                    io::Error::new(io::ErrorKind::UnexpectedEof, "closed mid request head"),
                ));
            }
            let end = head_end(&head, &window[..peeked]);
            let start = head.len();
            head.resize(start + end.unwrap_or(peeked), 0);
            local.read_exact(&mut head[start..]).await?;
            if end.is_some() {
                return Ok(());
            }
            if head.len() > MAX_REQUEST_HEAD {
                return Err(Box::<dyn std::error::Error + Send + Sync>::from(
                    "HTTP request headers too large",
                ));
            }
        }
    })
    .await
    .map_err(|_| {
        Box::<dyn std::error::Error + Send + Sync>::from("request header read timed out")
    })??;
    Ok(head)
}

/// How many of the `peeked` bytes complete the head that `consumed` began:
/// through the first `\r\n\r\n`, which may start in the last three bytes
/// already consumed. `None` when the head does not end within them.
fn head_end(consumed: &[u8], peeked: &[u8]) -> Option<usize> {
    let carried = &consumed[consumed.len().saturating_sub(3)..];
    let mut scan = Vec::with_capacity(carried.len() + peeked.len());
    scan.extend_from_slice(carried);
    scan.extend_from_slice(peeked);
    scan.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|at| at + 4 - carried.len())
}

/// Byte-at-a-time head reader for the tests' scripted servers, which read
/// in-memory streams that cannot be peeked.
#[cfg(test)]
pub(crate) async fn read_request_headers(
    local: &mut (impl AsyncRead + Unpin),
) -> Result<Vec<u8>, Box<dyn std::error::Error + Send + Sync>> {
    let mut buf = Vec::with_capacity(4096);
    timeout(REQUEST_HEAD_TIMEOUT, async {
        let mut trailer = [0u8; 4];
        loop {
            let mut byte = [0u8; 1];
            local.read_exact(&mut byte).await?;
            buf.push(byte[0]);
            trailer[0] = trailer[1];
            trailer[1] = trailer[2];
            trailer[2] = trailer[3];
            trailer[3] = byte[0];
            if trailer == *b"\r\n\r\n" {
                break;
            }
            if buf.len() > MAX_REQUEST_HEAD {
                return Err(Box::<dyn std::error::Error + Send + Sync>::from(
                    "HTTP request headers too large",
                ));
            }
        }
        Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
    })
    .await
    .map_err(|_| {
        Box::<dyn std::error::Error + Send + Sync>::from("request header read timed out")
    })??;
    Ok(buf)
}

/// When bytes last moved on a tunneled connection, for an idle deadline that a
/// slow but progressing transfer never reaches.
pub(crate) struct Activity {
    start: tokio::time::Instant,
    last_ms: AtomicU64,
}

impl Activity {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            start: tokio::time::Instant::now(),
            last_ms: AtomicU64::new(0),
        })
    }

    fn mark(&self) {
        let ms = u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.last_ms.fetch_max(ms, Ordering::Relaxed);
    }

    fn last(&self) -> tokio::time::Instant {
        self.start + Duration::from_millis(self.last_ms.load(Ordering::Relaxed))
    }
}

/// Run `work` until it finishes or `idle` passes with no byte moved through a
/// stream wrapped in [`ActivityStream`] over the same `activity`.
pub(crate) async fn until_idle<F: std::future::Future>(
    activity: &Activity,
    idle: Duration,
    work: F,
) -> Result<F::Output, io::Error> {
    tokio::pin!(work);
    loop {
        let deadline = activity.last() + idle;
        tokio::select! {
            out = &mut work => return Ok(out),
            () = tokio::time::sleep_until(deadline) => {
                if activity.last() + idle <= tokio::time::Instant::now() {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "data phase idle"));
                }
            }
        }
    }
}

/// Run io::copy_bidirectional until it ends or no byte has moved either way
/// for `idle`. A stuck remote (one that completes the handshake, then neither
/// answers nor closes) is reclaimed; a slow upload that keeps moving is not,
/// so the server's own transfer limit is the one that ends it, with an answer
/// the webview can show.
pub(crate) async fn copy_with_deadline<A, B>(
    local: &mut A,
    remote: &mut B,
    idle: Duration,
) -> io::Result<(u64, u64)>
where
    A: io::AsyncRead + io::AsyncWrite + Unpin + ?Sized,
    B: io::AsyncRead + io::AsyncWrite + Unpin + ?Sized,
{
    let activity = Activity::new();
    let mut local = ActivityStream::new(local, Arc::clone(&activity));
    let mut remote = ActivityStream::new(remote, Arc::clone(&activity));
    until_idle(
        &activity,
        idle,
        io::copy_bidirectional(&mut local, &mut remote),
    )
    .await?
}

/// Marks its [`Activity`] whenever a read or write moves at least one byte.
pub(crate) struct ActivityStream<A> {
    inner: A,
    activity: Arc<Activity>,
}

impl<A> ActivityStream<A> {
    pub(crate) fn new(inner: A, activity: Arc<Activity>) -> Self {
        Self { inner, activity }
    }
}

impl<A: AsyncRead + Unpin> AsyncRead for ActivityStream<A> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let result = Pin::new(&mut this.inner).poll_read(cx, buf);
        if matches!(result, Poll::Ready(Ok(()))) && buf.filled().len() > before {
            this.activity.mark();
        }
        result
    }
}

impl<A: AsyncWrite + Unpin> AsyncWrite for ActivityStream<A> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        let result = Pin::new(&mut this.inner).poll_write(cx, buf);
        if matches!(result, Poll::Ready(Ok(n)) if n > 0) {
            this.activity.mark();
        }
        result
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

/// Wraps a stream so every byte *read* from it is added to `read_bytes`;
/// writes pass through untouched. `http_proxy` uses this to report upload
/// progress while `copy_bidirectional` moves the request body, without
/// disturbing the full-duplex copy or its deadline.
pub(crate) struct CountingStream<A> {
    inner: A,
    read_bytes: Arc<AtomicU64>,
}

impl<A> CountingStream<A> {
    pub(crate) fn new(inner: A, read_bytes: Arc<AtomicU64>) -> Self {
        Self { inner, read_bytes }
    }
}

impl<A: AsyncRead + Unpin> AsyncRead for CountingStream<A> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let result = Pin::new(&mut this.inner).poll_read(cx, buf);
        if matches!(result, Poll::Ready(Ok(()))) {
            let read = buf.filled().len().saturating_sub(before) as u64;
            if read > 0 {
                this.read_bytes.fetch_add(read, Ordering::Relaxed);
            }
        }
        result
    }
}

impl<A: AsyncWrite + Unpin> AsyncWrite for CountingStream<A> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().inner).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

/// Aborts the wrapped task when dropped, so a helper task cannot outlive the
/// future that started it.
pub(crate) struct AbortOnDrop(pub(crate) JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Maximum consecutive accept errors before [`run_accept_loop`] exits.
pub(crate) const MAX_CONSECUTIVE_ACCEPT_ERRORS: u32 = 5;

/// Watch a proxy loop so a panic is logged instead of vanishing silently
/// (which would leave JS with a stale cached port and no error).
pub(crate) fn spawn_watched(tag: &'static str, handle: JoinHandle<()>) {
    tokio::spawn(async move {
        match handle.await {
            Ok(()) => info!("[{tag}] proxy loop exited"),
            Err(e) if e.is_panic() => error!("[{tag}] proxy loop panicked: {e:?}"),
            Err(e) => warn!("[{tag}] proxy loop join error: {e:?}"),
        }
    });
}

/// Accept loop shared by both proxies: run each connection from `on_conn` in a
/// task owned by this loop (all are aborted and awaited when the loop exits) and,
/// once `MAX_CONSECUTIVE_ACCEPT_ERRORS` is hit, run `on_dead` before exiting.
///
/// `on_dead` must run HERE, while `listener` is still held, and not by the
/// caller after this returns: the listener still owns the port, so no newer
/// tunnel can have been handed the same number and the port guard cannot
/// misfire.
pub(crate) async fn run_accept_loop<C, Fut, D, DFut>(
    listener: TcpListener,
    mut shutdown_rx: tokio::sync::oneshot::Receiver<()>,
    tag: &'static str,
    mut on_conn: C,
    on_dead: D,
) where
    C: FnMut(TcpStream) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
    D: FnOnce() -> DFut,
    DFut: std::future::Future<Output = ()>,
{
    let mut consecutive_errors: u32 = 0;
    let mut on_dead = Some(on_dead);
    let mut conns: tokio::task::JoinSet<()> = tokio::task::JoinSet::new();

    loop {
        tokio::select! {
            Some(joined) = conns.join_next(), if !conns.is_empty() => {
                if let Err(e) = joined {
                    if e.is_panic() {
                        error!("[{tag}] connection task panicked: {e:?}");
                    }
                }
            }
            result = listener.accept() => {
                match result {
                    Ok((stream, addr)) => {
                        consecutive_errors = 0;
                        debug!("[{tag}] accepted connection from {}", addr);
                        conns.spawn(on_conn(stream));
                    }
                    Err(e) => {
                        consecutive_errors += 1;
                        error!(
                            "[{tag}] accept error ({}/{}): {}",
                            consecutive_errors, MAX_CONSECUTIVE_ACCEPT_ERRORS, e
                        );
                        if consecutive_errors >= MAX_CONSECUTIVE_ACCEPT_ERRORS {
                            error!(
                                "[{tag}] {} consecutive accept errors, stopping proxy loop",
                                MAX_CONSECUTIVE_ACCEPT_ERRORS
                            );
                            if let Some(on_dead) = on_dead.take() {
                                on_dead().await;
                            }
                            break;
                        }
                    }
                }
            }
            _ = &mut shutdown_rx => break,
        }
    }

    conns.shutdown().await;
}

/// A tunnel's loopback address and the path token every request through it
/// must start with. Returned to the webview by `start_http_proxy` and
/// `start_livekit_proxy`; the client puts `/{token}` in front of each path.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct TunnelEndpoint {
    pub port: u16,
    pub token: String,
}

/// A fresh random 256-bit tunnel token, hex-encoded.
pub(crate) fn random_tunnel_token() -> Result<String, String> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "no system randomness for the tunnel token".to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The response for a request that does not carry the tunnel's token.
pub(crate) const FORBIDDEN_RESPONSE: &[u8] =
    b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::time::{timeout, Duration};

    async fn echo_conn(mut stream: TcpStream) {
        let mut buf = [0u8; 64];
        while let Ok(n) = stream.read(&mut buf).await {
            if n == 0 || stream.write_all(&buf[..n]).await.is_err() {
                break;
            }
        }
    }

    async fn start_loop(
        on_conn: impl FnMut(TcpStream) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
            + Send
            + 'static,
    ) -> (
        std::net::SocketAddr,
        tokio::sync::oneshot::Sender<()>,
        JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let handle = tokio::spawn(run_accept_loop(listener, rx, "test", on_conn, || async {}));
        (addr, tx, handle)
    }

    fn echo_loop_conn(
        s: TcpStream,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
        Box::pin(echo_conn(s))
    }

    #[tokio::test]
    async fn shutdown_closes_open_connections() {
        let (addr, tx, handle) = start_loop(echo_loop_conn).await;
        let mut client = TcpStream::connect(addr).await.expect("connect");
        client.write_all(b"hi").await.expect("write");
        let mut buf = [0u8; 2];
        client.read_exact(&mut buf).await.expect("echo");

        tx.send(()).expect("signal");
        timeout(Duration::from_secs(5), handle)
            .await
            .expect("loop returns")
            .expect("join");
        let n = timeout(Duration::from_secs(5), client.read(&mut buf))
            .await
            .expect("client sees close");
        assert!(matches!(n, Ok(0) | Err(_)));
    }

    #[tokio::test]
    async fn stopping_one_loop_leaves_another_loop_connections_working() {
        let (addr_a, tx_a, handle_a) = start_loop(echo_loop_conn).await;
        let (addr_b, tx_b, handle_b) = start_loop(echo_loop_conn).await;
        let mut client_a = TcpStream::connect(addr_a).await.expect("connect a");
        let mut client_b = TcpStream::connect(addr_b).await.expect("connect b");
        client_a.write_all(b"a").await.expect("write a");
        client_b.write_all(b"b").await.expect("write b");
        let mut one = [0u8; 1];
        client_a.read_exact(&mut one).await.expect("echo a");
        client_b.read_exact(&mut one).await.expect("echo b");

        tx_a.send(()).expect("signal a");
        timeout(Duration::from_secs(5), handle_a)
            .await
            .expect("loop a returns")
            .expect("join a");

        client_b.write_all(b"x").await.expect("write b after");
        timeout(Duration::from_secs(5), client_b.read_exact(&mut one))
            .await
            .expect("b responds")
            .expect("read b");
        assert_eq!(&one, b"x");

        tx_b.send(()).expect("signal b");
        timeout(Duration::from_secs(5), handle_b)
            .await
            .expect("loop b returns")
            .expect("join b");
    }

    #[tokio::test]
    async fn many_short_connections_are_served_and_loop_stops_cleanly() {
        let (addr, tx, handle) = start_loop(|mut s| {
            Box::pin(async move {
                let _ = s.write_all(b"ok").await;
            })
        })
        .await;
        for _ in 0..200 {
            let mut c = TcpStream::connect(addr).await.expect("connect");
            let mut buf = Vec::new();
            timeout(Duration::from_secs(5), c.read_to_end(&mut buf))
                .await
                .expect("read")
                .expect("io");
            assert_eq!(buf, b"ok");
        }
        tx.send(()).expect("signal");
        timeout(Duration::from_secs(5), handle)
            .await
            .expect("loop returns")
            .expect("join");
    }

    #[tokio::test]
    async fn abort_on_drop_stops_the_task_when_its_future_is_cancelled() {
        let marker = Arc::new(());
        let held = Arc::clone(&marker);
        let outer = tokio::spawn(async move {
            let _guard = AbortOnDrop(tokio::spawn(async move {
                let _held = held;
                std::future::pending::<()>().await;
            }));
            std::future::pending::<()>().await;
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(Arc::strong_count(&marker), 2);
        outer.abort();
        timeout(Duration::from_secs(5), async {
            while Arc::strong_count(&marker) != 1 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("helper task stops with its owner");
    }

    #[test]
    fn strip_tunnel_token_requires_the_exact_token() {
        let token = "ab".repeat(32);
        let req = format!("GET /{token}/api/v1/health?x=1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        assert_eq!(
            strip_tunnel_token(req.as_bytes(), &token).as_deref(),
            Some(&b"GET /api/v1/health?x=1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"[..])
        );

        for bad in [
            "GET /api/v1/health HTTP/1.1\r\n\r\n".to_string(),
            format!("GET /{}/api/v1/health HTTP/1.1\r\n\r\n", "ab".repeat(31)),
            format!("GET /{token}x/api/v1/health HTTP/1.1\r\n\r\n"),
            format!("GET /{token} HTTP/1.1\r\n\r\n"),
            format!("GET http://127.0.0.1/{token}/api HTTP/1.1\r\n\r\n"),
            format!("GET /{token}/api\r\n\r\n"),
            "\r\n\r\n".to_string(),
        ] {
            assert_eq!(strip_tunnel_token(bad.as_bytes(), &token), None, "{bad:?}");
        }
    }

    #[test]
    fn strip_tunnel_token_keeps_websocket_upgrade_paths() {
        let token = "cd".repeat(32);
        let req = format!(
            "GET /{token}/livekit/rtc/v1?access_token=t HTTP/1.1\r\nUpgrade: websocket\r\n\r\n"
        );
        let out = strip_tunnel_token(req.as_bytes(), &token).expect("valid");
        assert!(out.starts_with(b"GET /livekit/rtc/v1?access_token=t HTTP/1.1\r\n"));
        assert!(out.ends_with(b"Upgrade: websocket\r\n\r\n"));
    }

    #[test]
    fn random_tunnel_tokens_are_distinct_hex() {
        let a = random_tunnel_token().expect("token");
        let b = random_tunnel_token().expect("token");
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn validate_rejects_crlf_and_null() {
        assert!(validate_remote_host("evil\r\nhost").is_err());
        assert!(validate_remote_host("evil\0host").is_err());
    }

    #[test]
    fn validate_rejects_empty_and_odd_chars() {
        assert!(validate_remote_host("").is_err());
        assert!(validate_remote_host("host name").is_err());
        assert!(validate_remote_host("host/path").is_err());
    }

    #[test]
    fn validate_accepts_typical_hosts() {
        assert!(validate_remote_host("example.com:8443").is_ok());
        assert!(validate_remote_host("192.168.1.10:8443").is_ok());
        assert!(validate_remote_host("[::1]:8443").is_ok());
    }

    // IPv6 hosts that are not in the exact `[addr]:port` shape must
    // still resolve to a valid ServerName and a dialable host:port target.

    #[test]
    fn resolve_remote_target_handles_bracketed_ipv6_without_port() {
        let (server_name, dial_target) = resolve_remote_target("[2001:db8::1]")
            .expect("bracketed IPv6 without a port must parse");
        assert!(matches!(server_name, ServerName::IpAddress(_)));
        assert_eq!(dial_target, "[2001:db8::1]:443");
    }

    #[test]
    fn resolve_remote_target_handles_bare_ipv6_without_port() {
        let (server_name, dial_target) =
            resolve_remote_target("2001:db8::1").expect("bare IPv6 without a port must parse");
        assert!(matches!(server_name, ServerName::IpAddress(_)));
        assert_eq!(dial_target, "[2001:db8::1]:443");
    }

    #[test]
    fn resolve_remote_target_still_handles_bracketed_ipv6_with_port() {
        let (server_name, dial_target) = resolve_remote_target("[2001:db8::1]:8443")
            .expect("bracketed IPv6 with a port must parse");
        assert!(matches!(server_name, ServerName::IpAddress(_)));
        assert_eq!(dial_target, "[2001:db8::1]:8443");
    }

    #[test]
    fn resolve_remote_target_still_handles_plain_hostname_and_port() {
        let (server_name, dial_target) =
            resolve_remote_target("example.com:8443").expect("hostname:port must parse");
        assert!(matches!(server_name, ServerName::DnsName(_)));
        assert_eq!(dial_target, "example.com:8443");
    }

    // ── The upstream dialer ─────────────────────────────────────────────────

    /// The connect limit the tunnels dial under.
    const LIMIT: Duration = Duration::from_secs(10);

    /// How a scripted address answers a connection attempt.
    #[derive(Clone, Copy)]
    enum Answer {
        /// Never answers, like an address whose network path drops packets.
        Silent,
        Accepts,
        /// Refuses after this long.
        FailsAfter(Duration),
    }

    fn v6(n: u16) -> SocketAddr {
        SocketAddr::from((
            std::net::Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, n),
            443,
        ))
    }

    fn v4(n: u8) -> SocketAddr {
        SocketAddr::from(([192, 0, 2, n], 443))
    }

    /// Dial `script`'s addresses, in its order, under [`LIMIT`], each one
    /// answering as scripted. Returns the outcome (`None` when the limit
    /// fired) with a refusal as its message, the time it took, and how many
    /// attempts were still running once the dial returned.
    async fn dial_scripted(
        script: &[(SocketAddr, Answer)],
    ) -> (Option<Result<SocketAddr, String>>, Duration, usize) {
        let running = Arc::new(());
        let held = Arc::clone(&running);
        let answers: std::collections::HashMap<SocketAddr, Answer> =
            script.iter().copied().collect();
        let connect = move |addr: SocketAddr| {
            let attempt = Arc::clone(&held);
            let answer = answers.get(&addr).copied();
            async move {
                let _attempt = attempt;
                match answer.expect("every dialed address is scripted") {
                    Answer::Accepts => Ok(addr),
                    Answer::FailsAfter(after) => {
                        tokio::time::sleep(after).await;
                        Err(io::Error::other(format!("{addr} refused")))
                    }
                    Answer::Silent => std::future::pending().await,
                }
            }
        };
        let addrs = script.iter().map(|(addr, _)| *addr).collect();
        let start = tokio::time::Instant::now();
        let outcome = timeout(
            LIMIT,
            connect_first(addrs, CONNECTION_ATTEMPT_DELAY, connect),
        )
        .await
        .ok()
        .map(|result| result.map_err(|e| e.to_string()));
        (outcome, start.elapsed(), Arc::strong_count(&running) - 1)
    }

    /// Whether `took` is `expected`, give or take the timer's 1 ms tick.
    fn about(took: Duration, expected: Duration) -> bool {
        took >= expected && took <= expected + Duration::from_millis(2)
    }

    // An address whose network path drops packets never answers, and the
    // system takes longer than the limit to give up on it. The next address
    // starts beside it after the attempt delay and wins.
    #[tokio::test(start_paused = true)]
    async fn a_silent_address_hands_over_to_the_next_one_well_inside_the_limit() {
        let (outcome, took, running) =
            dial_scripted(&[(v6(1), Answer::Silent), (v4(1), Answer::Accepts)]).await;
        assert_eq!(
            outcome.expect("the dial must finish inside the limit"),
            Ok(v4(1))
        );
        assert!(
            about(took, CONNECTION_ATTEMPT_DELAY),
            "connected after {took:?}"
        );
        assert_eq!(running, 0, "the silent attempt is closed once another wins");
    }

    // One after another, two slow refusals would not fit in the limit; raced,
    // the error of the last attempt to fail comes back inside it, and no
    // attempt is left running.
    #[tokio::test(start_paused = true)]
    async fn when_every_address_fails_the_last_error_returns_inside_the_limit() {
        let slow = Answer::FailsAfter(Duration::from_secs(8));
        let (outcome, took, running) = dial_scripted(&[(v6(1), slow), (v4(1), slow)]).await;
        assert_eq!(
            outcome.expect("the dial must finish inside the limit"),
            Err(format!("{} refused", v4(1)))
        );
        assert!(
            about(took, Duration::from_secs(8) + CONNECTION_ATTEMPT_DELAY),
            "failed after {took:?}"
        );
        assert_eq!(running, 0);
    }

    // When each next address starts, which answer wins, and that the limit
    // closes every attempt it cuts off.
    #[tokio::test(start_paused = true)]
    async fn each_address_starts_on_time_and_the_first_answer_wins() {
        let ms = Duration::from_millis;
        let refused_now = Answer::FailsAfter(Duration::ZERO);
        let cases = [
            (
                "a refusal starts the next address at once",
                vec![(v6(1), refused_now), (v4(1), Answer::Accepts)],
                Some(Ok(v4(1))),
                Duration::ZERO,
            ),
            (
                "each silent address adds one attempt delay",
                vec![
                    (v6(1), Answer::Silent),
                    (v4(1), Answer::Silent),
                    (v6(2), Answer::Accepts),
                ],
                Some(Ok(v6(2))),
                ms(500),
            ),
            (
                "a refusal starts the next address while an earlier one still waits",
                vec![
                    (v6(1), Answer::Silent),
                    (v4(1), Answer::FailsAfter(ms(100))),
                    (v6(2), Answer::Accepts),
                ],
                Some(Ok(v6(2))),
                ms(350),
            ),
            (
                "the limit closes every attempt still waiting",
                vec![(v6(1), Answer::Silent), (v4(1), Answer::Silent)],
                None,
                LIMIT,
            ),
            (
                "an empty address list fails at once",
                vec![],
                Some(Err("could not resolve to any address".to_string())),
                Duration::ZERO,
            ),
        ];
        for (name, script, expected, at) in cases {
            let (outcome, took, running) = dial_scripted(&script).await;
            assert_eq!(outcome, expected, "{name}");
            assert!(about(took, at), "{name}: took {took:?}");
            assert_eq!(running, 0, "{name}: attempts left running");
        }
    }

    #[test]
    fn addresses_alternate_families_starting_with_the_first_returned() {
        for (resolved, expected) in [
            (
                vec![v6(1), v6(2), v4(1), v4(2)],
                vec![v6(1), v4(1), v6(2), v4(2)],
            ),
            (
                vec![v4(1), v6(1), v6(2), v6(3)],
                vec![v4(1), v6(1), v6(2), v6(3)],
            ),
            (vec![v4(1), v4(1), v6(1), v4(2)], vec![v4(1), v6(1), v4(2)]),
            (vec![], vec![]),
        ] {
            assert_eq!(
                interleave_families(resolved.clone()),
                expected,
                "{resolved:?}"
            );
        }
    }

    // The tunnels dial a host name: it resolves, and the address with a
    // listener is reached.
    #[tokio::test]
    async fn dial_tcp_reaches_a_listener_by_host_name() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let accepted = tokio::spawn(async move { listener.accept().await.map(|_| ()) });

        let tcp = dial_tcp(&format!("localhost:{port}"), Duration::from_secs(5))
            .await
            .expect("dial by name");
        assert_eq!(
            tcp.peer_addr().expect("peer").ip(),
            IpAddr::from([127, 0, 0, 1])
        );
        timeout(Duration::from_secs(5), accepted)
            .await
            .expect("accepted")
            .expect("join")
            .expect("accept");
    }

    #[test]
    fn header_value_is_case_insensitive_and_trimmed() {
        let raw = b"POST /api/v1/uploads HTTP/1.1\r\nHost: x\r\nX-Upload-Id: abc-123  \r\nContent-Length: 42\r\n\r\n";
        assert_eq!(header_value(raw, "x-upload-id").as_deref(), Some("abc-123"));
        assert_eq!(header_value(raw, "X-UPLOAD-ID").as_deref(), Some("abc-123"));
        assert_eq!(header_value(raw, "missing"), None);
    }

    #[test]
    fn header_value_ignores_the_request_line() {
        // A request-target that itself contains a colon must not be read as a
        // header pair.
        let raw = b"GET /x:y HTTP/1.1\r\nHost: h\r\n\r\n";
        assert_eq!(header_value(raw, "GET /x"), None);
    }

    #[test]
    fn content_length_parses_and_rejects_garbage() {
        assert_eq!(
            content_length(b"POST / HTTP/1.1\r\nContent-Length: 1024\r\n\r\n"),
            Some(1024)
        );
        assert_eq!(
            content_length(b"POST / HTTP/1.1\r\nContent-Length: many\r\n\r\n"),
            None
        );
        assert_eq!(content_length(b"GET / HTTP/1.1\r\n\r\n"), None);
    }

    // The upload progress counter: every byte read from the wrapped stream is
    // added to the shared total, so the proxy can emit progress while
    // `copy_bidirectional` moves the request body.
    #[tokio::test]
    async fn counting_stream_totals_bytes_read() {
        let (mut writer, reader) = tokio::io::duplex(64);
        let counter = Arc::new(AtomicU64::new(0));
        let mut counted = CountingStream::new(reader, Arc::clone(&counter));

        writer.write_all(b"hello world").await.expect("write");
        writer.shutdown().await.expect("shutdown");

        let copied = io::copy(&mut counted, &mut io::sink()).await.expect("copy");
        assert_eq!(copied, 11);
        assert_eq!(counter.load(Ordering::Relaxed), 11);
    }

    #[tokio::test]
    async fn counting_stream_passes_writes_through() {
        let (writer, mut reader) = tokio::io::duplex(64);
        let counter = Arc::new(AtomicU64::new(0));
        let mut counted = CountingStream::new(writer, Arc::clone(&counter));

        counted.write_all(b"payload").await.expect("write");
        counted.shutdown().await.expect("shutdown");

        let mut buf = Vec::new();
        reader.read_to_end(&mut buf).await.expect("read");
        assert_eq!(buf, b"payload");
        assert_eq!(counter.load(Ordering::Relaxed), 0, "writes are not counted");
    }

    // The data phase of a tunneled request must not be able to hang
    // forever. Simulate the stall with two in-memory duplex pairs where
    // neither peer ever writes or disconnects, so raw `io::copy_bidirectional`
    // would block forever.
    #[tokio::test(start_paused = true)]
    async fn a_transfer_that_keeps_moving_outlives_the_idle_deadline() {
        let (mut local_near, mut local_far) = tokio::io::duplex(64);
        let (mut remote_near, mut remote_far) = tokio::io::duplex(64);
        let idle = Duration::from_millis(200);

        // One byte every 50 ms for ten times the idle window, then a close.
        let writer = tokio::spawn(async move {
            for _ in 0..40 {
                local_far.write_all(b"x").await.expect("write");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            local_far.shutdown().await.expect("shutdown");
        });
        let reader = tokio::spawn(async move {
            let mut sink = Vec::new();
            remote_far.read_to_end(&mut sink).await.expect("read");
            remote_far.shutdown().await.expect("shutdown");
            sink.len()
        });

        let copied = copy_with_deadline(&mut local_near, &mut remote_near, idle).await;
        assert_eq!(
            copied.expect("a progressing transfer must not be cut").0,
            40
        );
        writer.await.expect("writer");
        assert_eq!(reader.await.expect("reader"), 40);
    }

    #[tokio::test]
    async fn copy_with_deadline_reclaims_a_stalled_connection() {
        let (mut local_near, _local_far) = tokio::io::duplex(64);
        let (mut remote_near, _remote_far) = tokio::io::duplex(64);

        let outcome = tokio::time::timeout(
            Duration::from_secs(5),
            copy_with_deadline(&mut local_near, &mut remote_near, Duration::from_millis(50)),
        )
        .await
        .expect(
            "copy_with_deadline must resolve on its own deadline; the data phase must not hang \
             indefinitely on a stalled remote (OC-0218)",
        );

        let err = outcome.expect_err("a stalled remote must surface as a timeout error, not Ok");
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
    }

    /// The client end of a loopback connection and the end the proxy accepted.
    async fn loopback_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let client = TcpStream::connect(addr).await.expect("connect");
        let (accepted, _) = listener.accept().await.expect("accept");
        client.set_nodelay(true).expect("nodelay");
        (client, accepted)
    }

    const SAMPLE_HEAD: &[u8] =
        b"POST /tok/api/v1/batch HTTP/1.1\r\nHost: 127.0.0.1:1\r\nContent-Length: 4\r\n\r\n";

    /// A head of exactly `len` bytes, terminator included.
    fn head_of_len(len: usize) -> Vec<u8> {
        let mut head = b"GET / HTTP/1.1\r\nX-Pad: ".to_vec();
        head.resize(len - 4, b'a');
        head.extend_from_slice(b"\r\n\r\n");
        head
    }

    #[tokio::test]
    async fn a_head_split_anywhere_is_read_exactly_and_its_body_left_queued() {
        let len = SAMPLE_HEAD.len();
        let mut request = SAMPLE_HEAD.to_vec();
        request.extend_from_slice(b"body");
        for split in [1, len / 2].into_iter().chain(len - 4..=len + 3) {
            let (mut client, mut accepted) = loopback_pair().await;
            let sent = request.clone();
            let writer = tokio::spawn(async move {
                client.write_all(&sent[..split]).await.expect("first part");
                tokio::time::sleep(Duration::from_millis(20)).await;
                client.write_all(&sent[split..]).await.expect("second part");
                client
            });
            let head = read_request_head(&mut accepted).await.expect("head");
            assert_eq!(head, SAMPLE_HEAD, "split at {split}");
            let mut body = [0u8; 4];
            accepted.read_exact(&mut body).await.expect("body");
            assert_eq!(&body, b"body", "split at {split}");
            drop(writer.await.expect("writer"));
        }
    }

    #[tokio::test]
    async fn a_head_that_trickles_in_byte_by_byte_is_read_whole() {
        let (mut client, mut accepted) = loopback_pair().await;
        let writer = tokio::spawn(async move {
            for byte in SAMPLE_HEAD.iter().chain(b"body") {
                client.write_all(&[*byte]).await.expect("byte");
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            client
        });
        let head = read_request_head(&mut accepted).await.expect("head");
        assert_eq!(head, SAMPLE_HEAD);
        let mut body = [0u8; 4];
        accepted.read_exact(&mut body).await.expect("body");
        assert_eq!(&body, b"body");
        drop(writer.await.expect("writer"));
    }

    #[tokio::test]
    async fn a_peer_that_closes_mid_head_fails_at_once() {
        let (mut client, mut accepted) = loopback_pair().await;
        client
            .write_all(&SAMPLE_HEAD[..SAMPLE_HEAD.len() - 2])
            .await
            .expect("partial head");
        drop(client);
        let err = timeout(Duration::from_secs(2), read_request_head(&mut accepted))
            .await
            .expect("a closed peer must not wait out the head timeout")
            .expect_err("an unterminated head is an error");
        assert_eq!(
            err.downcast_ref::<io::Error>().map(io::Error::kind),
            Some(io::ErrorKind::UnexpectedEof)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_peer_that_stalls_mid_head_hits_the_head_timeout() {
        let (mut client, mut accepted) = loopback_pair().await;
        client
            .write_all(&SAMPLE_HEAD[..10])
            .await
            .expect("partial head");
        let err = read_request_head(&mut accepted)
            .await
            .expect_err("a stalled head is an error");
        assert_eq!(err.to_string(), "request header read timed out");
        drop(client);
    }

    #[tokio::test]
    async fn the_head_cap_is_the_byte_wise_readers_cap() {
        for (len, accepted_len) in [(MAX_REQUEST_HEAD + 1, true), (MAX_REQUEST_HEAD + 2, false)] {
            let request = head_of_len(len);
            let (mut client, mut peeked) = loopback_pair().await;
            let (mut fake_client, mut fake) = tokio::io::duplex(64 * 1024);
            let sent = request.clone();
            let writer = tokio::spawn(async move {
                client.write_all(&sent).await.expect("send");
                fake_client.write_all(&sent).await.expect("send");
                (client, fake_client)
            });
            let by_peek = read_request_head(&mut peeked).await;
            let by_byte = read_request_headers(&mut fake).await;
            assert_eq!(by_peek.is_ok(), accepted_len, "head of {len} bytes");
            assert_eq!(by_byte.is_ok(), accepted_len, "head of {len} bytes");
            if let (Ok(a), Ok(b)) = (&by_peek, &by_byte) {
                assert_eq!(a, &request);
                assert_eq!(b, &request);
            } else {
                assert_eq!(
                    by_peek.expect_err("too large").to_string(),
                    "HTTP request headers too large"
                );
            }
            drop(writer.await.expect("writer"));
        }
    }

    #[test]
    fn head_end_finds_a_terminator_that_began_in_the_consumed_bytes() {
        assert_eq!(head_end(b"", b"GET / HTTP/1.1\r\n\r\nbody"), Some(18));
        assert_eq!(head_end(b"GET / HTTP/1.1\r\n\r", b"\nbody"), Some(1));
        assert_eq!(head_end(b"GET / HTTP/1.1\r\n", b"\r\nbody"), Some(2));
        assert_eq!(head_end(b"GET / HTTP/1.1\r", b"\n\r\nbody"), Some(3));
        assert_eq!(head_end(b"GET / HTTP/1.1\r\n", b"X: y"), None);
        assert_eq!(head_end(b"a\r\n\r", b"\r\n\r\n"), Some(4));
    }
}
