//! Keep the process's own loopback tunnels off any HTTP proxy.
//!
//! Every REST call the webview makes goes through tauri-plugin-http to the
//! local tunnel on `127.0.0.1` (`http_proxy.rs`), and the plugin builds a
//! reqwest client that honours `ALL_PROXY`, `HTTP_PROXY` and `NO_PROXY` from
//! the environment. With a proxy set and no loopback entry in `NO_PROXY`, those
//! calls went to the proxy, which cannot reach this machine's loopback, so
//! sign-in failed.
//!
//! [`apply`] adds `127.0.0.1`, `::1` and `localhost` to `NO_PROXY` and
//! `no_proxy` once, at the top of `main`, before any thread exists. Only
//! loopback destinations change: every other host keeps whatever the
//! environment said. Our own outbound tunnels (`ws_proxy`, `http_proxy`,
//! `livekit_proxy`) dial the server directly and never read these variables.
//! The Windows and macOS system proxy settings are kept off those calls in
//! the webview's HTTP binding (`platform/desktop/http.ts`).

/// The loopback names every client must reach directly.
const LOOPBACK: [&str; 3] = ["127.0.0.1", "::1", "localhost"];

/// `existing` with every [`LOOPBACK`] entry it lacks appended, in order.
/// Entries are compared trimmed and without case, as reqwest matches them.
fn with_loopback(existing: Option<&str>) -> String {
    let existing = existing.unwrap_or("");
    let present: Vec<String> = existing
        .split(',')
        .map(|entry| entry.trim().to_ascii_lowercase())
        .filter(|entry| !entry.is_empty())
        .collect();
    let mut out = existing.trim().trim_end_matches(',').to_string();
    for name in LOOPBACK {
        if present.iter().any(|entry| entry == name) {
            continue;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(name);
    }
    out
}

/// The new `(NO_PROXY, no_proxy)` values, or `None` to leave both alone.
///
/// reqwest reads `NO_PROXY` first and `no_proxy` only when the first is unset,
/// so each variable is extended from its own value, or from the other one when
/// it is unset: a reader then sees exactly the list it saw before, plus
/// loopback. When neither is set, `create` decides: off Linux the system proxy
/// settings (the Windows registry, macOS System Configuration) supply their
/// own bypass list only while both variables are unset, so creating them there
/// would replace that list for every host.
fn loopback_values(
    upper: Option<&str>,
    lower: Option<&str>,
    create: bool,
) -> Option<(String, String)> {
    if upper.is_none() && lower.is_none() && !create {
        return None;
    }
    Some((
        with_loopback(upper.or(lower)),
        with_loopback(lower.or(upper)),
    ))
}

/// Add the loopback names to the proxy bypass list. Call first thing in
/// `main`, while the process has a single thread: setting the environment
/// races any thread that reads it.
pub fn apply() {
    let upper = std::env::var("NO_PROXY").ok();
    let lower = std::env::var("no_proxy").ok();
    let Some((new_upper, new_lower)) = loopback_values(
        upper.as_deref(),
        lower.as_deref(),
        cfg!(target_os = "linux"),
    ) else {
        return;
    };
    std::env::set_var("NO_PROXY", new_upper);
    std::env::set_var("no_proxy", new_lower);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unset_list_becomes_the_loopback_names() {
        assert_eq!(with_loopback(None), "127.0.0.1,::1,localhost");
        assert_eq!(with_loopback(Some("")), "127.0.0.1,::1,localhost");
    }

    #[test]
    fn an_existing_list_keeps_its_entries_and_gains_loopback() {
        assert_eq!(
            with_loopback(Some("corp.example, .intra")),
            "corp.example, .intra,127.0.0.1,::1,localhost"
        );
        assert_eq!(
            with_loopback(Some("corp.example,")),
            "corp.example,127.0.0.1,::1,localhost"
        );
    }

    #[test]
    fn names_already_listed_are_not_added_twice() {
        assert_eq!(
            with_loopback(Some("127.0.0.1,::1,localhost")),
            "127.0.0.1,::1,localhost"
        );
        assert_eq!(
            with_loopback(Some(" LOCALHOST ,corp")),
            "LOCALHOST ,corp,127.0.0.1,::1"
        );
    }

    #[test]
    fn each_variable_is_extended_from_what_a_reader_saw_before() {
        // Only no_proxy set: reqwest read it, so NO_PROXY (read first from
        // now on) must carry the same list, not loopback alone.
        assert_eq!(
            loopback_values(None, Some("corp"), false),
            Some((
                "corp,127.0.0.1,::1,localhost".to_string(),
                "corp,127.0.0.1,::1,localhost".to_string()
            ))
        );
        assert_eq!(
            loopback_values(Some("a"), Some("b"), false),
            Some((
                "a,127.0.0.1,::1,localhost".to_string(),
                "b,127.0.0.1,::1,localhost".to_string()
            ))
        );
    }

    #[test]
    fn neither_variable_is_created_where_the_system_settings_hold_the_bypass_list() {
        assert_eq!(loopback_values(None, None, false), None);
        assert_eq!(
            loopback_values(None, None, true),
            Some((
                "127.0.0.1,::1,localhost".to_string(),
                "127.0.0.1,::1,localhost".to_string()
            ))
        );
    }

    /// The list must parse the way reqwest parses `NO_PROXY`: a client whose
    /// proxy is a closed port still reaches a loopback listener.
    #[test]
    fn reqwest_reaches_loopback_past_a_proxy_with_this_list() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let proxy_url = format!("http://{}", closed.local_addr().unwrap());
            drop(closed);
            let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = server.local_addr().unwrap();
            tokio::spawn(async move {
                let (mut sock, _) = server.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let _ = sock
                    .write_all(
                        b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
                    )
                    .await;
            });
            let client = |no_proxy: Option<String>| {
                let mut proxy = reqwest::Proxy::all(&proxy_url).unwrap();
                if let Some(list) = no_proxy {
                    proxy = proxy.no_proxy(reqwest::NoProxy::from_string(&list));
                }
                reqwest::Client::builder().proxy(proxy).build().unwrap()
            };
            let url = format!("http://{addr}/");
            assert!(
                client(Some("localhost".into()))
                    .get(&url)
                    .send()
                    .await
                    .is_err(),
                "without 127.0.0.1 listed the request goes to the (closed) proxy"
            );
            let body = client(Some(with_loopback(Some("localhost"))))
                .get(&url)
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();
            assert_eq!(body, "ok");
        });
    }
}
