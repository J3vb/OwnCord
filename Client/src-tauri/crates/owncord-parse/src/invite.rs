//! The certificate an `owncord://invite/…` link vouches for.
//!
//! An invite link the inviter's app copies carries the server (`host=`) and
//! the certificate fingerprint that app has pinned for it (`fp=`). The link is
//! the same message a member would otherwise compare a fingerprint against by
//! hand, so a link the operating system delivered can stand in for that
//! comparison on a first connection. Only the host it names is affected, and
//! only while nothing is pinned for that host yet.

use crate::pins::extract_host;

/// The host an invite link names (as its cert-store key) and the pin it
/// carries, in the store's lowercase colon-hex form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InviteVouch {
    pub host_key: String,
    pub fingerprint: String,
}

/// Link routes that share the scheme but are not invites.
const NON_INVITE_ROUTES: [&str; 2] = ["message", "channel"];

/// Longest `host=` value read; a real authority is far shorter.
const MAX_HOST_LEN: usize = 300;

/// The vouch an `owncord://invite/<code>?host=<host>&fp=<fingerprint>` link
/// (or the bare `owncord://<code>?…` form) carries. `None` for another scheme
/// or route, a link with no code, no usable host, or a fingerprint that is not
/// a SHA-256 in either the 64-hex or the colon-hex form.
pub fn parse_invite_vouch(link: &str) -> Option<InviteVouch> {
    let url = url::Url::parse(link).ok()?;
    if url.scheme() != "owncord" {
        return None;
    }
    let route = url.host_str().unwrap_or("").to_ascii_lowercase();
    if route.is_empty() || NON_INVITE_ROUTES.contains(&route.as_str()) {
        return None;
    }
    if route == "invite" && url.path().trim_matches('/').is_empty() {
        return None;
    }
    let mut host = None;
    let mut fingerprint = None;
    for (key, value) in url.query_pairs() {
        let slot = match key.as_ref() {
            "host" => &mut host,
            "fp" => &mut fingerprint,
            _ => continue,
        };
        // A link naming two hosts or two fingerprints vouches for nothing.
        if slot.replace(value.trim().to_owned()).is_some() {
            return None;
        }
    }
    let host_key = host_key(&host?)?;
    let fingerprint = normalize_fingerprint(&fingerprint?)?;
    Some(InviteVouch {
        host_key,
        fingerprint,
    })
}

/// Longest scanned text read; a QR code can hold a few thousand characters.
const MAX_SCANNED_LEN: usize = 700;

/// The vouch an "Add a phone" code carries:
/// `owncord-signin:add?v=1&h=<host>&c=<code>&fp=<fingerprint>`. The scheme is
/// not registered with any system, so the text only ever comes from the app's
/// own scanner. `None` for anything else, and for a code with no fingerprint.
pub fn parse_scanned_vouch(text: &str) -> Option<InviteVouch> {
    if text.len() > MAX_SCANNED_LEN {
        return None;
    }
    let url = url::Url::parse(text).ok()?;
    if url.scheme() != "owncord-signin" || url.path() != "add" {
        return None;
    }
    let single = |name: &str| {
        let mut values = url.query_pairs().filter(|(key, _)| key == name);
        let value = values.next()?.1.into_owned();
        values.next().is_none().then_some(value)
    };
    if single("v")? != "1" {
        return None;
    }
    Some(InviteVouch {
        host_key: host_key(&single("h")?)?,
        fingerprint: normalize_fingerprint(&single("fp")?)?,
    })
}

fn host_key(host: &str) -> Option<String> {
    if host.is_empty()
        || host.len() > MAX_HOST_LEN
        || host.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let key = extract_host(host);
    (!key.is_empty()).then_some(key)
}

/// A SHA-256 fingerprint as 64 hex digits, with or without a colon between
/// each pair, in the cert store's lowercase colon-hex form.
pub fn normalize_fingerprint(raw: &str) -> Option<String> {
    let hex: String = if raw.len() == 95 {
        let colons_in_place = raw
            .bytes()
            .enumerate()
            .all(|(i, b)| ((i + 1) % 3 == 0) == (b == b':'));
        if !colons_in_place {
            return None;
        }
        raw.chars().filter(|c| *c != ':').collect()
    } else {
        raw.to_owned()
    };
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let lower = hex.to_ascii_lowercase();
    let pairs: Vec<&str> = (0..32)
        .filter_map(|i| lower.get(i * 2..i * 2 + 2))
        .collect();
    Some(pairs.join(":"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEX: &str = "AB01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01";

    fn colon(hex: &str) -> String {
        normalize_fingerprint(hex).unwrap_or_default()
    }

    #[test]
    fn reads_host_and_fingerprint() {
        let link = format!("owncord://invite/abc123?host=chat.example.com%3A8443&fp={HEX}");
        assert_eq!(
            parse_invite_vouch(&link),
            Some(InviteVouch {
                host_key: "chat.example.com:8443".into(),
                fingerprint: colon(HEX),
            })
        );
    }

    #[test]
    fn colon_form_and_bare_code_link_work() {
        let fp = colon(HEX);
        let link = format!("owncord://abc123?host=Chat.Example.com:443&fp={fp}");
        let vouch = parse_invite_vouch(&link);
        assert_eq!(vouch.map(|v| v.host_key), Some("chat.example.com".into()));
    }

    #[test]
    fn fingerprint_is_lowercase_colon_hex() {
        let fp = colon(HEX);
        assert_eq!(fp.len(), 95);
        assert!(crate::pins::is_valid_cert_fingerprint(&fp));
        assert_eq!(fp, fp.to_ascii_lowercase());
    }

    #[test]
    fn refuses_links_that_vouch_for_nothing() {
        for link in [
            format!("owncord://invite/abc?host=h.example&fp={}", &HEX[..62]),
            format!("owncord://invite/abc?fp={HEX}"),
            "owncord://invite/abc?host=h.example".to_owned(),
            format!("owncord://invite/?host=h.example&fp={HEX}"),
            format!("owncord://message/1/2?host=h.example&fp={HEX}"),
            format!("owncord://channel/1?host=h.example&fp={HEX}"),
            format!("https://invite/abc?host=h.example&fp={HEX}"),
            format!("owncord://invite/abc?host=&fp={HEX}"),
            format!("owncord://invite/abc?host=a%20b&fp={HEX}"),
            "owncord://invite/abc?host=h.example&fp=zz".to_owned(),
            format!("owncord://MESSAGE/1/2?host=h.example&fp={HEX}"),
            format!("owncord://invite/abc?host=h.example&host=evil.example&fp={HEX}"),
            format!("owncord://invite/abc?host=h.example&fp={HEX}&fp={HEX}"),
        ] {
            assert_eq!(parse_invite_vouch(&link), None, "{link}");
        }
    }

    #[test]
    fn a_scanned_code_vouches_for_its_host() {
        let text = format!("owncord-signin:add?v=1&h=Chat.example.com%3A8443&c=abc&fp={HEX}");
        assert_eq!(
            parse_scanned_vouch(&text),
            Some(InviteVouch {
                host_key: "chat.example.com:8443".into(),
                fingerprint: colon(HEX),
            })
        );
    }

    #[test]
    fn refuses_scanned_texts_that_vouch_for_nothing() {
        for text in [
            format!("owncord-signin:ok?v=1&h=h.example&c=abc&fp={HEX}"),
            format!("owncord-signin:add?v=2&h=h.example&c=abc&fp={HEX}"),
            format!("owncord-signin:add?h=h.example&c=abc&fp={HEX}"),
            format!("owncord://invite/abc?host=h.example&fp={HEX}"),
            "owncord-signin:add?v=1&h=h.example&c=abc".to_owned(),
            format!("owncord-signin:add?v=1&h=&c=abc&fp={HEX}"),
            format!("owncord-signin:add?v=1&h=h.example&h=evil.example&c=abc&fp={HEX}"),
            format!("owncord-signin:add?v=1&h=h.example&c=abc&fp={HEX}&fp={HEX}"),
            format!(
                "owncord-signin:add?v=1&h=h.example&c={}&fp={HEX}",
                "a".repeat(700)
            ),
        ] {
            assert_eq!(parse_scanned_vouch(&text), None, "{text}");
        }
    }

    #[test]
    fn misplaced_colons_are_refused() {
        let shifted = format!(":{}", &colon(HEX)[..94]);
        assert_eq!(normalize_fingerprint(&shifted), None);
    }
}
