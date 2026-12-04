//! The WebSocket transport the native room's signal connection uses.
//!
//! The room never dials the SFU itself: it dials the `ws://127.0.0.1` tunnel
//! that `livekit_proxy` exposes (or a loopback direct URL). livekit-net's
//! built-in transport sends every `ws://` connection through `HTTP_PROXY` /
//! `http_proxy` with a `CONNECT` and does not read `NO_PROXY`, so with a proxy
//! in the environment the join went to the proxy, which cannot reach this
//! machine's loopback. [`install`] registers a transport that connects to a
//! loopback host directly and hands any other host to the built-in one, whose
//! proxy handling is then unchanged.

use std::net::IpAddr;
use std::sync::{Arc, Once};
use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use livekit_net::{Header, TransportError, WsClient, WsConnectResult, WsConnection};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Register the transport, once per process, before the first room connects.
/// livekit-net keeps the first registration, so a later call is a no-op.
pub(super) fn install() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let other = livekit_net::ws_client();
        livekit_net::set_ws_client(Arc::new(LoopbackDirect { other }));
    });
}

/// Whether `url` names this machine, so no proxy can stand in for it.
fn is_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(url::Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

/// Connects to loopback hosts directly; other hosts go to `other`, the
/// built-in transport that was registered before this one.
struct LoopbackDirect {
    other: Option<Arc<dyn WsClient>>,
}

#[async_trait::async_trait]
impl WsClient for LoopbackDirect {
    async fn connect(
        &self,
        url: String,
        headers: Vec<Header>,
        timeout_ms: u64,
    ) -> Result<WsConnectResult, TransportError> {
        let parsed =
            url::Url::parse(&url).map_err(|e| TransportError::Connection(e.to_string()))?;
        if !is_loopback(&parsed) {
            return match &self.other {
                Some(other) => other.connect(url, headers, timeout_ms).await,
                None => Err(TransportError::Other("no ws client registered".into())),
            };
        }
        let socket = connect_direct(&url, &headers, timeout_ms).await?;
        Ok(WsConnectResult {
            connection: Arc::new(Connection::new(socket)),
        })
    }
}

/// Open `url` with `headers` over a plain TCP connection, bounded by
/// `timeout_ms`. Never consults the proxy environment.
async fn connect_direct(
    url: &str,
    headers: &[Header],
    timeout_ms: u64,
) -> Result<Socket, TransportError> {
    let mut request = url
        .into_client_request()
        .map_err(|e| TransportError::Connection(e.to_string()))?;
    for h in headers {
        let name: HeaderName = h
            .name
            .parse()
            .map_err(|_| TransportError::Other("bad header name".into()))?;
        let value = HeaderValue::from_str(&h.value)
            .map_err(|_| TransportError::Other("bad header value".into()))?;
        request.headers_mut().insert(name, value);
    }
    let connect = tokio_tungstenite::connect_async(request);
    let (socket, _) = tokio::time::timeout(Duration::from_millis(timeout_ms), connect)
        .await
        .map_err(|_| TransportError::Timeout)?
        .map_err(|e| match e {
            WsError::Http(response) => TransportError::Http {
                status: response.status().as_u16(),
            },
            other => TransportError::Connection(other.to_string()),
        })?;
    Ok(socket)
}

/// One open signal connection. Only binary frames cross the trait; pings are
/// answered here, and every way the peer can end the stream reads as closed.
struct Connection {
    writer: Mutex<SplitSink<Socket, Message>>,
    reader: Mutex<SplitStream<Socket>>,
}

impl Connection {
    fn new(socket: Socket) -> Self {
        let (writer, reader) = socket.split();
        Self {
            writer: Mutex::new(writer),
            reader: Mutex::new(reader),
        }
    }
}

#[async_trait::async_trait]
impl WsConnection for Connection {
    async fn send(&self, frame: Vec<u8>) -> Result<(), TransportError> {
        self.writer
            .lock()
            .await
            .send(Message::Binary(frame.into()))
            .await
            .map_err(|e| TransportError::Connection(e.to_string()))
    }

    async fn recv(&self) -> Result<Option<Vec<u8>>, TransportError> {
        let mut reader = self.reader.lock().await;
        loop {
            match reader.next().await {
                Some(Ok(Message::Binary(data))) => return Ok(Some(data.to_vec())),
                Some(Ok(Message::Ping(payload))) => {
                    let _ = self.writer.lock().await.send(Message::Pong(payload)).await;
                }
                Some(Ok(Message::Pong(_) | Message::Frame(_) | Message::Text(_))) => {}
                Some(Ok(Message::Close(_))) | None => return Ok(None),
                Some(Err(
                    WsError::ConnectionClosed
                    | WsError::AlreadyClosed
                    | WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake),
                )) => return Ok(None),
                Some(Err(WsError::Io(e))) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    return Ok(None)
                }
                Some(Err(e)) => return Err(TransportError::Connection(e.to_string())),
            }
        }
    }

    async fn close(&self) {
        let _ = self.writer.lock().await.close().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_machine_counts_as_loopback() {
        let loopback =
            |host: &str| is_loopback(&url::Url::parse(&format!("ws://{host}:4000/")).unwrap());
        assert!(loopback("127.0.0.1"));
        assert!(loopback("127.1.2.3"), "all of 127.0.0.0/8");
        assert!(loopback("[::1]"));
        assert!(loopback("LocalHost"));
        assert!(!loopback("10.0.0.1"));
        assert!(!loopback("chat.example.com"));
        assert!(!loopback("localhost.example.com"));
    }

    #[test]
    fn install_registers_the_transport() {
        install();
        install();
        assert!(livekit_net::has_ws_client());
    }

    /// The loopback path ignores the proxy environment by construction: it
    /// never reads it. A frame sent through it comes back from an echo server.
    #[test]
    fn a_loopback_connection_is_direct_and_carries_frames() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                let (tcp, _) = listener.accept().await.unwrap();
                let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
                ws.send(Message::Ping(vec![1].into())).await.unwrap();
                while let Some(Ok(msg)) = ws.next().await {
                    if let Message::Binary(data) = msg {
                        ws.send(Message::Binary(data)).await.unwrap();
                        ws.close(None).await.unwrap();
                        break;
                    }
                }
            });
            let transport = LoopbackDirect { other: None };
            let conn = transport
                .connect(
                    format!("ws://127.0.0.1:{}/tok/rtc?access_token=x", addr.port()),
                    vec![Header {
                        name: "x-test".into(),
                        value: "1".into(),
                    }],
                    5_000,
                )
                .await
                .unwrap()
                .connection;
            conn.send(b"hello".to_vec()).await.unwrap();
            assert_eq!(conn.recv().await.unwrap(), Some(b"hello".to_vec()));
            assert_eq!(conn.recv().await.unwrap(), None);
            conn.close().await;
        });
    }

    #[test]
    fn a_remote_host_goes_to_the_built_in_transport() {
        /// Records what it was handed and refuses, so no socket is opened.
        struct Recorder(std::sync::Mutex<Vec<(String, usize, u64)>>);
        #[async_trait::async_trait]
        impl WsClient for Recorder {
            async fn connect(
                &self,
                url: String,
                headers: Vec<Header>,
                timeout_ms: u64,
            ) -> Result<WsConnectResult, TransportError> {
                crate::sync::lock(&self.0).push((url, headers.len(), timeout_ms));
                Err(TransportError::Other("recorded".into()))
            }
        }
        let recorder = Arc::new(Recorder(std::sync::Mutex::new(Vec::new())));
        let other: Arc<dyn WsClient> = recorder.clone();
        let transport = LoopbackDirect { other: Some(other) };
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let remote = "wss://chat.example.com/rtc?access_token=x".to_string();
        let header = Header {
            name: "x-test".into(),
            value: "1".into(),
        };
        let result = rt.block_on(transport.connect(remote.clone(), vec![header], 1_000));
        assert!(matches!(result, Err(TransportError::Other(ref m)) if m == "recorded"));
        assert_eq!(
            *crate::sync::lock(&recorder.0),
            vec![(remote, 1, 1_000)],
            "a non-loopback URL is handed over unchanged, not dialled directly"
        );
        // With nothing to hand it to, it is refused rather than dialled.
        let result = rt.block_on(LoopbackDirect { other: None }.connect(
            "wss://chat.example.com/rtc".into(),
            vec![],
            1_000,
        ));
        assert!(matches!(result, Err(TransportError::Other(ref m)) if m.contains("no ws client")));
    }
}
