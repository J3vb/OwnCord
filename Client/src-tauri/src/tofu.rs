// Shared TLS Trust-On-First-Use (TOFU) machinery for the http / ws / livekit
// proxies. Self-hosted servers use self-signed certs, so we pin the leaf cert's
// SHA-256 fingerprint on first use — like SSH's known_hosts.
//
// F4/F8: pinning is now EXPLICIT. A first-use certificate is never silently
// trusted or forwarded to. The proxies capture the fingerprint during the
// handshake, then reject the connection and surface the fingerprint so the user
// can confirm it (via `accept_cert_fingerprint`) before any credential-bearing
// request is sent. `decide` is a pure function with no persistence side effects;
// the only user-confirmed writer of a pin is the explicit
// `accept_cert_fingerprint` command, with two exceptions. A routine
// public-CA renewal: when the pinned leaf was itself publicly valid for the
// host and the new leaf is too, `evaluate` re-pins silently instead of
// prompting. And a first pin a clicked invite link vouched for
// (`invite_vouch.rs`): the link carries the same fingerprint the user would
// otherwise compare by hand. Every other first use or change still prompts.

use ring::digest::{digest, SHA256};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Runtime};

use crate::constants::{CERTS_STORE, CERT_WEB_PKI_STORE};

pub(crate) use owncord_parse::pins::{
    cert_store_key, decide, extract_host, web_pki_record, Observed, TofuOutcome,
};

/// The distinct code a loopback proxy reports for a TLS/certificate failure.
/// The webview maps it to its own certificate copy: without
/// it, a refused or failed handshake is indistinguishable from an unreachable
/// server. Kept in step with `Client/src/lib/api.ts`'s `TLS_CERT_CODE`.
pub(crate) const TLS_CERT_ERROR_CODE: &str = "TLS_CERT_UNVERIFIED";

/// A small JSON error body carrying [`TLS_CERT_ERROR_CODE`], for a websocket
/// (`ws_connect`) command error. The `cert-tofu` event still drives the
/// accept/reject modal; this is what lets the webview tell a certificate
/// failure apart from an unreachable server.
pub(crate) fn cert_connect_error(message: &str) -> String {
    serde_json::json!({ "error": TLS_CERT_ERROR_CODE, "message": message }).to_string()
}

/// Shared observation captured during the TLS handshake.
pub(crate) type CapturedFingerprint = Arc<std::sync::Mutex<Option<Observed>>>;

/// Format a DER-encoded certificate's SHA-256 as lowercase colon-hex
/// ("aa:bb:cc:..."), the canonical pin format used across the cert store.
pub(crate) fn fingerprint_hex(cert_der: &[u8]) -> String {
    digest(&SHA256, cert_der)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}

// ── shared rustls signature-verification boilerplate ────────────────────────
// Identical across every verifier; single-homed here so the three proxies don't
// each re-implement it.

/// aws-lc-rs, rustls' own default. It offers the X25519MLKEM768 key exchange
/// first and the classical groups after it, so a server or reverse proxy that
/// does not know that group still connects.
fn crypto_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::aws_lc_rs::default_provider()
}

/// Makes aws-lc-rs the process-wide rustls provider. Dependencies that build
/// their own rustls config take the process default, and ring when there is
/// none, so this runs at startup. A provider some dependency already installed
/// is kept.
pub(crate) fn install_default_crypto_provider() {
    let _ = crypto_provider().install_default();
}

/// A client config that trusts exactly `verifier`, on [`crypto_provider`] with
/// rustls' default protocol versions. Every proxy builds its TLS config here.
pub(crate) fn client_config_with_verifier(
    verifier: Arc<dyn rustls::client::danger::ServerCertVerifier>,
) -> Result<rustls::ClientConfig, rustls::Error> {
    Ok(
        rustls::ClientConfig::builder_with_provider(Arc::new(crypto_provider()))
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth(),
    )
}

pub(crate) fn verify_tls12(
    message: &[u8],
    cert: &rustls::pki_types::CertificateDer<'_>,
    dss: &rustls::DigitallySignedStruct,
) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
    rustls::crypto::verify_tls12_signature(
        message,
        cert,
        dss,
        &crypto_provider().signature_verification_algorithms,
    )
}

pub(crate) fn verify_tls13(
    message: &[u8],
    cert: &rustls::pki_types::CertificateDer<'_>,
    dss: &rustls::DigitallySignedStruct,
) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
    rustls::crypto::verify_tls13_signature(
        message,
        cert,
        dss,
        &crypto_provider().signature_verification_algorithms,
    )
}

pub(crate) fn default_verify_schemes() -> Vec<rustls::SignatureScheme> {
    crypto_provider()
        .signature_verification_algorithms
        .supported_schemes()
}

// ── verifiers ───────────────────────────────────────────────────────────────

/// The public web-PKI verifier (the webpki-roots bundle), built once. It
/// decides whether a server's certificate is publicly valid for the TOFU
/// renewal rule. `None` only if rustls refuses to build it, which then marks no
/// certificate publicly valid, so every change prompts.
fn web_pki_verifier() -> Option<Arc<dyn rustls::client::danger::ServerCertVerifier>> {
    static VERIFIER: std::sync::OnceLock<
        Option<Arc<dyn rustls::client::danger::ServerCertVerifier>>,
    > = std::sync::OnceLock::new();
    VERIFIER
        .get_or_init(|| {
            let mut roots = rustls::RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            rustls::client::WebPkiServerVerifier::builder_with_provider(
                Arc::new(roots),
                Arc::new(crypto_provider()),
            )
            .build()
            .ok()
            .map(|v| v as Arc<dyn rustls::client::danger::ServerCertVerifier>)
        })
        .clone()
}

/// The verifier for the hosts the updater does not pin (the installer
/// download): the operating system's trust store, which the updater plugin's
/// own client also uses when no pin is stored, so a root the system trusts
/// (a company proxy, antivirus HTTPS scanning) is honoured as it is by the
/// browser. The bundled roots stand in when the system store cannot be read,
/// and on Android, whose system verifier needs a JNI set-up this app does not
/// do. The pinned server never reaches this verifier.
fn unpinned_host_verifier() -> Option<Arc<dyn rustls::client::danger::ServerCertVerifier>> {
    #[cfg(not(target_os = "android"))]
    match rustls_platform_verifier::Verifier::new(Arc::new(crypto_provider())) {
        Ok(system) => return Some(Arc::new(system)),
        Err(e) => log::warn!("[tofu] system trust store unavailable, using bundled roots: {e}"),
    }
    web_pki_verifier()
}

/// A rustls verifier that ACCEPTS any leaf cert but records its fingerprint,
/// and whether it is publicly valid for the host, for the post-handshake TOFU
/// decision. Used by the http and ws proxies. Accepting here is safe only
/// because `evaluate` + the caller gate on the pin afterward.
#[derive(Debug)]
pub(crate) struct CaptureVerifier {
    captured: CapturedFingerprint,
    web_pki: Option<Arc<dyn rustls::client::danger::ServerCertVerifier>>,
}

impl CaptureVerifier {
    pub(crate) fn new() -> (Self, CapturedFingerprint) {
        Self::build(web_pki_verifier())
    }

    /// Seam for tests: inject the web-PKI verifier.
    #[cfg(test)]
    fn with_web_pki(
        web_pki: Arc<dyn rustls::client::danger::ServerCertVerifier>,
    ) -> (Self, CapturedFingerprint) {
        Self::build(Some(web_pki))
    }

    fn build(
        web_pki: Option<Arc<dyn rustls::client::danger::ServerCertVerifier>>,
    ) -> (Self, CapturedFingerprint) {
        let fp = Arc::new(std::sync::Mutex::new(None));
        (
            Self {
                captured: fp.clone(),
                web_pki,
            },
            fp,
        )
    }
}

impl rustls::client::danger::ServerCertVerifier for CaptureVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        server_name: &rustls::pki_types::ServerName<'_>,
        ocsp_response: &[u8],
        now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        // Only a DNS name can be publicly valid here: an IP host always prompts
        // on a change, whatever its certificate.
        let web_pki_valid = matches!(server_name, rustls::pki_types::ServerName::DnsName(_))
            && self.web_pki.as_ref().is_some_and(|v| {
                v.verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)
                    .is_ok()
            });
        if let Ok(mut guard) = crate::sync::lock_checked(&self.captured) {
            *guard = Some(Observed {
                fingerprint: fingerprint_hex(end_entity.as_ref()),
                web_pki_valid,
            });
        }
        // Accept — the TOFU decision happens after the handshake, before any
        // request bytes are forwarded.
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls12(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls13(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        default_verify_schemes()
    }
}

/// A rustls verifier that requires the leaf cert to match a pinned fingerprint,
/// failing the handshake itself on mismatch. Used by the livekit proxy, which
/// refuses to start unless a pin already exists (no TOFU establishment).
#[derive(Debug)]
pub(crate) struct PinnedVerifier {
    expected_fingerprint: String,
}

impl PinnedVerifier {
    pub(crate) fn new(expected_fingerprint: String) -> Self {
        Self {
            expected_fingerprint,
        }
    }
}

impl rustls::client::danger::ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let hex = fingerprint_hex(end_entity.as_ref());
        if hex == self.expected_fingerprint {
            Ok(rustls::client::danger::ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(format!(
                "certificate fingerprint mismatch: expected {}, got {}",
                self.expected_fingerprint, hex
            )))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls12(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls13(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        default_verify_schemes()
    }
}

/// A rustls verifier that applies the pinned-fingerprint check ONLY to the
/// named host and normal certificate validation to every other host. Used by
/// the updater, whose single HTTP client talks both to the (possibly
/// self-signed, TOFU-pinned) OwnCord server for update metadata and to GitHub
/// for the installer download — a client-wide pin would reject GitHub's
/// certificate.
#[derive(Debug)]
pub(crate) struct HostScopedVerifier {
    pinned_host: String,
    pinned: PinnedVerifier,
    default: Arc<dyn rustls::client::danger::ServerCertVerifier>,
}

impl HostScopedVerifier {
    pub(crate) fn new(pinned_host: String, expected_fingerprint: String) -> Result<Self, String> {
        let default = unpinned_host_verifier().ok_or("failed to build certificate verifier")?;
        Ok(Self::with_default(
            pinned_host,
            expected_fingerprint,
            default,
        ))
    }

    /// Seam for tests: inject the verifier used for non-pinned hosts.
    fn with_default(
        pinned_host: String,
        expected_fingerprint: String,
        default: Arc<dyn rustls::client::danger::ServerCertVerifier>,
    ) -> Self {
        // url::Url wraps IPv6 hosts in brackets; ServerName renders them bare.
        let pinned_host = pinned_host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase();
        Self {
            pinned_host,
            pinned: PinnedVerifier::new(expected_fingerprint),
            default,
        }
    }

    fn is_pinned_host(&self, server_name: &rustls::pki_types::ServerName<'_>) -> bool {
        match server_name {
            rustls::pki_types::ServerName::DnsName(d) => {
                d.as_ref().eq_ignore_ascii_case(&self.pinned_host)
            }
            rustls::pki_types::ServerName::IpAddress(ip) => {
                std::net::IpAddr::from(*ip).to_string() == self.pinned_host
            }
            _ => false,
        }
    }
}

impl rustls::client::danger::ServerCertVerifier for HostScopedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        server_name: &rustls::pki_types::ServerName<'_>,
        ocsp_response: &[u8],
        now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        if self.is_pinned_host(server_name) {
            self.pinned.verify_server_cert(
                end_entity,
                intermediates,
                server_name,
                ocsp_response,
                now,
            )
        } else {
            self.default.verify_server_cert(
                end_entity,
                intermediates,
                server_name,
                ocsp_response,
                now,
            )
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls12(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        verify_tls13(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        default_verify_schemes()
    }
}

// ── store keys ──────────────────────────────────────────────────────────────

/// Load the stored pin for `host` from the Tauri cert store.
pub(crate) fn load_stored_fingerprint<R: Runtime>(
    app: &AppHandle<R>,
    host: &str,
) -> Result<Option<String>, String> {
    let store = crate::json_store::open(app, CERTS_STORE)
        .map_err(|e| format!("failed to open certs store: {e}"))?;
    Ok(store.get(host).and_then(|v| match v {
        Value::String(s) => Some(s),
        _ => None,
    }))
}

// ── the TOFU decision (pure) ────────────────────────────────────────────────

/// Load the stored pin and decide. Persists only the automatic cases: the
/// web-PKI record of a publicly valid pinned leaf, and a renewal's new pin.
/// The record lives in its own store: losing it only means the next renewal
/// prompts.
pub(crate) fn evaluate<R: Runtime>(
    app: &AppHandle<R>,
    host: &str,
    current: &Observed,
) -> Result<TofuOutcome, String> {
    let stored = load_stored_fingerprint(app, host)?;
    let records = crate::json_store::open(app, CERT_WEB_PKI_STORE).ok();
    let recorded = records.as_ref().and_then(|r| match r.get(host) {
        Some(Value::String(s)) => Some(s),
        _ => None,
    });
    let mut outcome = decide(stored, recorded.as_deref(), current);
    if outcome == TofuOutcome::FirstUse
        && crate::invite_vouch::settle_first_use(app, host, &current.fingerprint)?
    {
        outcome = TofuOutcome::Trusted;
    }
    if let TofuOutcome::Renewed { stored } = &outcome {
        let certs = crate::json_store::open(app, CERTS_STORE)
            .map_err(|e| format!("failed to open certs store: {e}"))?;
        certs.set(host, Value::String(current.fingerprint.clone()));
        if let Err(e) = certs.save() {
            certs.set(host, Value::String(stored.clone()));
            return Err(format!("failed to persist renewed cert fingerprint: {e}"));
        }
        // Fingerprints are public cert hashes — safe to log; the TOFU audit trail.
        log::info!(
            "[tofu] cert for {host} renewed by a publicly trusted CA: pin {stored} -> {}",
            current.fingerprint
        );
    }
    if let (Some(fp), Some(r)) = (
        web_pki_record(&outcome, current, recorded.as_deref()),
        &records,
    ) {
        r.set(host, Value::String(fp));
        if let Err(e) = r.save() {
            log::warn!("[tofu] failed to record web-PKI validity for {host}: {e}");
        }
    }
    Ok(outcome)
}

/// The human-readable mismatch message. The frontend parses `Stored:` out of it,
/// so keep this exact shape stable.
pub(crate) fn mismatch_message(host: &str, stored: &str, current: &str) -> String {
    crate::text::cert_mismatch(host, stored, current)
}

// ---------------------------------------------------------------------------
// Tests (pure logic only — no Tauri runtime required)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(fingerprint: &str, web_pki_valid: bool) -> Observed {
        Observed {
            fingerprint: fingerprint.into(),
            web_pki_valid,
        }
    }

    #[test]
    fn client_config_offers_tls12_and_tls13_with_every_suite() {
        let config = client_config_with_verifier(Arc::new(PinnedVerifier::new("aa:bb".into())))
            .expect("tls config");
        let suites = &config.crypto_provider().cipher_suites;
        assert!(suites
            .iter()
            .any(|s| s.version() == &rustls::version::TLS13));
        assert!(suites
            .iter()
            .any(|s| s.version() == &rustls::version::TLS12));
        let all: Vec<_> = crypto_provider()
            .cipher_suites
            .iter()
            .map(|s| s.suite())
            .collect();
        let used: Vec<_> = suites.iter().map(|s| s.suite()).collect();
        assert_eq!(
            used, all,
            "the helper must use the provider's full suite list"
        );
    }

    /// Runs a TLS handshake in memory between the config every proxy uses and
    /// a server with `groups`; returns the key exchange group both ends chose.
    fn negotiated_group(
        groups: Vec<&'static dyn rustls::crypto::SupportedKxGroup>,
    ) -> rustls::NamedGroup {
        let made = rcgen::generate_simple_self_signed(vec!["localhost".to_owned()]).expect("cert");
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(made.signing_key.serialize_der());
        let provider = rustls::crypto::CryptoProvider {
            kx_groups: groups,
            ..crypto_provider()
        };
        let server = rustls::ServerConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .expect("versions")
            .with_no_client_auth()
            .with_single_cert(vec![made.cert.der().clone()], key.into())
            .expect("server config");
        let pin = fingerprint_hex(made.cert.der());
        let client =
            client_config_with_verifier(Arc::new(PinnedVerifier::new(pin))).expect("tls config");

        let mut server = rustls::ServerConnection::new(Arc::new(server)).expect("server");
        let name = "localhost".try_into().expect("name");
        let mut client = rustls::ClientConnection::new(Arc::new(client), name).expect("client");
        while client.is_handshaking() || server.is_handshaking() {
            let mut wire = Vec::new();
            while client.wants_write() {
                client.write_tls(&mut wire).expect("client write");
            }
            let mut unread = wire.as_slice();
            while !unread.is_empty() {
                server.read_tls(&mut unread).expect("server read");
                server.process_new_packets().expect("server accepts");
            }
            let mut wire = Vec::new();
            while server.wants_write() {
                server.write_tls(&mut wire).expect("server write");
            }
            let mut unread = wire.as_slice();
            while !unread.is_empty() {
                client.read_tls(&mut unread).expect("client read");
                client.process_new_packets().expect("client accepts");
            }
        }
        let chosen = client.negotiated_key_exchange_group().expect("group");
        assert_eq!(
            Some(chosen.name()),
            server.negotiated_key_exchange_group().map(|g| g.name())
        );
        chosen.name()
    }

    #[test]
    fn a_server_that_knows_the_hybrid_group_gets_it() {
        assert_eq!(
            negotiated_group(crypto_provider().kx_groups),
            rustls::NamedGroup::X25519MLKEM768
        );
    }

    #[test]
    fn a_server_without_the_hybrid_group_still_connects() {
        assert_eq!(
            negotiated_group(vec![rustls::crypto::aws_lc_rs::kx_group::X25519]),
            rustls::NamedGroup::X25519
        );
    }

    #[test]
    fn decide_first_use_when_no_pin() {
        assert_eq!(
            decide(None, None, &seen("aa:bb", false)),
            TofuOutcome::FirstUse
        );
    }

    #[test]
    fn decide_trusted_when_pin_matches() {
        assert_eq!(
            decide(Some("aa:bb".into()), None, &seen("aa:bb", false)),
            TofuOutcome::Trusted
        );
    }

    #[test]
    fn decide_mismatch_when_pin_differs() {
        assert_eq!(
            decide(Some("aa:bb".into()), None, &seen("cc:dd", false)),
            TofuOutcome::Mismatch {
                stored: "aa:bb".into()
            }
        );
    }

    // A routine public-CA renewal re-pins silently, but only when the
    // pinned leaf was itself publicly valid for this host AND the new one is.
    #[test]
    fn decide_renews_when_old_and_new_leaf_are_web_pki_valid() {
        assert_eq!(
            decide(Some("aa:bb".into()), Some("aa:bb"), &seen("cc:dd", true)),
            TofuOutcome::Renewed {
                stored: "aa:bb".into()
            }
        );
    }

    #[test]
    fn decide_prompts_when_new_leaf_is_not_web_pki_valid() {
        assert_eq!(
            decide(Some("aa:bb".into()), Some("aa:bb"), &seen("cc:dd", false)),
            TofuOutcome::Mismatch {
                stored: "aa:bb".into()
            }
        );
    }

    #[test]
    fn decide_prompts_when_pinned_leaf_was_not_web_pki_valid() {
        // A self-signed pin has no web-PKI record, so any change prompts even
        // when the new certificate is publicly valid.
        assert_eq!(
            decide(Some("aa:bb".into()), None, &seen("cc:dd", true)),
            TofuOutcome::Mismatch {
                stored: "aa:bb".into()
            }
        );
    }

    #[test]
    fn decide_prompts_when_web_pki_record_is_for_another_leaf() {
        // The record vouches for one exact leaf; a stale one (the user later
        // accepted a different certificate by hand) vouches for nothing.
        assert_eq!(
            decide(Some("aa:bb".into()), Some("ee:ff"), &seen("cc:dd", true)),
            TofuOutcome::Mismatch {
                stored: "aa:bb".into()
            }
        );
    }

    #[test]
    fn decide_first_use_still_prompts_for_a_web_pki_valid_leaf() {
        assert_eq!(
            decide(None, None, &seen("aa:bb", true)),
            TofuOutcome::FirstUse
        );
    }

    #[test]
    fn web_pki_record_follows_the_trusted_leaf() {
        // A pinned leaf seen publicly valid gets recorded once...
        assert_eq!(
            web_pki_record(&TofuOutcome::Trusted, &seen("aa:bb", true), None),
            Some("aa:bb".to_string())
        );
        assert_eq!(
            web_pki_record(&TofuOutcome::Trusted, &seen("aa:bb", true), Some("aa:bb")),
            None
        );
        // ...a renewal records the new leaf...
        let renewed = TofuOutcome::Renewed {
            stored: "aa:bb".into(),
        };
        assert_eq!(
            web_pki_record(&renewed, &seen("cc:dd", true), Some("aa:bb")),
            Some("cc:dd".to_string())
        );
        // ...and nothing else is ever recorded.
        assert_eq!(
            web_pki_record(&TofuOutcome::Trusted, &seen("aa:bb", false), None),
            None
        );
        assert_eq!(
            web_pki_record(&TofuOutcome::FirstUse, &seen("aa:bb", true), None),
            None
        );
        let mismatch = TofuOutcome::Mismatch {
            stored: "aa:bb".into(),
        };
        assert_eq!(web_pki_record(&mismatch, &seen("cc:dd", true), None), None);
    }

    #[test]
    fn cert_store_key_strips_default_443_only() {
        assert_eq!(cert_store_key("example.com:443"), "example.com");
        assert_eq!(cert_store_key("example.com"), "example.com");
        assert_eq!(cert_store_key("example.com:8443"), "example.com:8443");
    }

    // ws_connect (via extract_host on a bracketed "wss://[::1]/..."
    // URL, once ws.ts brackets a bare IPv6 host to make it parse) and
    // start_http_proxy/start_livekit_proxy (which see the bare or
    // livekit-bracketed form of the SAME server) must resolve to the SAME
    // pin, or the user is prompted to accept the first-use certificate twice
    // for one server. A bracketed literal with a non-default port keeps its
    // own distinct key, matching the un-bracketed "host:port" behavior above.
    #[test]
    fn cert_store_key_treats_bracketed_and_bare_ipv6_as_the_same_host() {
        assert_eq!(
            cert_store_key("[2001:db8::1]"),
            cert_store_key("2001:db8::1")
        );
        assert_eq!(cert_store_key("2001:db8::1"), "2001:db8::1");
        assert_eq!(cert_store_key("[2001:db8::1]"), "2001:db8::1");
        // The default-port livekit form ("[host]:443") also collapses to the
        // same key as the portless forms above.
        assert_eq!(cert_store_key("[2001:db8::1]:443"), "2001:db8::1");
        // A non-default port keeps the brackets — it is a genuinely distinct
        // key from the default-port host, same as the plain "host:port" case.
        assert_eq!(cert_store_key("[2001:db8::1]:8443"), "[2001:db8::1]:8443");
    }

    // A BARE (unbracketed) IPv6 literal whose final hextet happens to
    // be "443" must NOT have that hextet eaten by the ":443" default-port
    // strip — "fd00::443" is a whole address, not "fd00::" on port 443. The
    // http proxy passes bare hosts verbatim (http_proxy::split_host_port has
    // an explicit `!host.contains(':')` guard for exactly this reason), while
    // the ws/livekit proxies see the bracketed form of the same address. All
    // three MUST resolve to the same key or the same server's certificate is
    // pinned (and re-confirmed by the user) under two different entries.
    #[test]
    fn cert_store_key_does_not_truncate_bare_ipv6_ending_in_443() {
        assert_eq!(cert_store_key("fd00::443"), "fd00::443");
        // Must agree with the bracketed forms the ws/livekit proxies derive
        // for the very same server.
        assert_eq!(cert_store_key("fd00::443"), cert_store_key("[fd00::443]"));
        assert_eq!(
            cert_store_key("fd00::443"),
            cert_store_key("[fd00::443]:443")
        );
    }

    // DNS names are case-insensitive, but a raw host string (a profile-entered
    // host, or one taken verbatim from a wss:// URL) is not normalized before
    // reaching here. Two call sites can derive the SAME host in different
    // case (e.g. login uses the host as typed, an attachment fetch resolves
    // it through URL parsing, which lowercases) — without folding case here,
    // they pin/read two different cert-store entries for the same server,
    // opening a second, unpinned proxy tunnel.
    #[test]
    fn cert_store_key_folds_case() {
        assert_eq!(cert_store_key("Example.COM"), "example.com");
        assert_eq!(cert_store_key("MyServer.LAN:8443"), "myserver.lan:8443");
        assert_eq!(cert_store_key("Example.COM:443"), "example.com");
    }

    #[test]
    fn extract_host_variants() {
        assert_eq!(extract_host("wss://example.com/chat"), "example.com");
        assert_eq!(
            extract_host("wss://example.com:8443/chat"),
            "example.com:8443"
        );
        assert_eq!(extract_host("wss://example.com:443/chat"), "example.com");
        assert_eq!(extract_host("wss://example.com"), "example.com");
        assert_eq!(extract_host("example.com/path"), "example.com");
        assert_eq!(extract_host(""), "");
    }

    #[test]
    fn fingerprint_hex_of_empty_is_known_sha256() {
        // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
        assert_eq!(
            fingerprint_hex(b""),
            "e3:b0:c4:42:98:fc:1c:14:9a:fb:f4:c8:99:6f:b9:24:27:ae:41:e4:64:9b:93:4c:a4:95:99:1b:78:52:b8:55"
        );
    }

    // ── CaptureVerifier ──────────────────────────────────────────────────────

    // The whole post-handshake TOFU pin depends on CaptureVerifier recording
    // the LEAF cert, not an intermediate — that's what the safety comment at
    // the top of the impl asserts. Prove it: feed it a leaf plus a different
    // intermediate and check which fingerprint lands in the shared cell.
    #[test]
    fn capture_verifier_records_leaf_not_intermediate() {
        use rustls::client::danger::ServerCertVerifier;

        let (verifier, captured) = CaptureVerifier::new();
        let leaf = rustls::pki_types::CertificateDer::from(b"leaf-cert".to_vec());
        let intermediate = rustls::pki_types::CertificateDer::from(b"intermediate-cert".to_vec());
        let name = rustls::pki_types::ServerName::try_from("example.com".to_string()).unwrap();

        let result = verifier.verify_server_cert(
            &leaf,
            &[intermediate],
            &name,
            &[],
            rustls::pki_types::UnixTime::since_unix_epoch(std::time::Duration::from_secs(0)),
        );

        // Accepts unconditionally — the TOFU gate happens after the handshake.
        assert!(result.is_ok());
        assert_eq!(
            crate::sync::lock(&captured)
                .as_ref()
                .map(|o| o.fingerprint.clone()),
            Some(fingerprint_hex(b"leaf-cert"))
        );
    }

    fn capture_with(stub_accepts: bool, host: &str) -> Option<Observed> {
        use rustls::client::danger::ServerCertVerifier;

        let (verifier, captured) = CaptureVerifier::with_web_pki(Arc::new(StubVerifier {
            accept: stub_accepts,
        }));
        let leaf = rustls::pki_types::CertificateDer::from(b"leaf-cert".to_vec());
        let name = rustls::pki_types::ServerName::try_from(host.to_string()).unwrap();
        let result = verifier.verify_server_cert(
            &leaf,
            &[],
            &name,
            &[],
            rustls::pki_types::UnixTime::since_unix_epoch(std::time::Duration::from_secs(0)),
        );
        // The web-PKI verdict is recorded, never enforced: the handshake is
        // accepted either way and the TOFU gate decides afterwards.
        assert!(result.is_ok());
        let observed = crate::sync::lock(&captured).clone();
        observed
    }

    #[test]
    fn capture_verifier_records_web_pki_validity_for_a_dns_name() {
        assert!(
            capture_with(true, "chat.example.com")
                .unwrap()
                .web_pki_valid
        );
        assert!(
            !capture_with(false, "chat.example.com")
                .unwrap()
                .web_pki_valid
        );
    }

    #[test]
    fn capture_verifier_never_marks_an_ip_host_web_pki_valid() {
        assert!(!capture_with(true, "192.168.1.10").unwrap().web_pki_valid);
        assert!(!capture_with(true, "2001:db8::1").unwrap().web_pki_valid);
    }

    #[test]
    fn capture_verifier_real_web_pki_rejects_an_untrusted_leaf() {
        use rustls::client::danger::ServerCertVerifier;

        let (verifier, captured) = CaptureVerifier::new();
        let leaf = rustls::pki_types::CertificateDer::from(b"not-a-public-cert".to_vec());
        let name = rustls::pki_types::ServerName::try_from("chat.example.com".to_string()).unwrap();
        let now = rustls::pki_types::UnixTime::now();
        assert!(verifier
            .verify_server_cert(&leaf, &[], &name, &[], now)
            .is_ok());
        assert!(!crate::sync::lock(&captured).as_ref().unwrap().web_pki_valid);
    }

    // ── HostScopedVerifier ──────────────────────────────────────────────────

    /// Stub for the non-pinned-host verifier: records nothing, just returns a
    /// fixed verdict so tests can prove which path a connection was routed to.
    #[derive(Debug)]
    struct StubVerifier {
        accept: bool,
    }

    impl rustls::client::danger::ServerCertVerifier for StubVerifier {
        fn verify_server_cert(
            &self,
            _end_entity: &rustls::pki_types::CertificateDer<'_>,
            _intermediates: &[rustls::pki_types::CertificateDer<'_>],
            _server_name: &rustls::pki_types::ServerName<'_>,
            _ocsp_response: &[u8],
            _now: rustls::pki_types::UnixTime,
        ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
            if self.accept {
                Ok(rustls::client::danger::ServerCertVerified::assertion())
            } else {
                Err(rustls::Error::General("stub rejected".into()))
            }
        }

        fn verify_tls12_signature(
            &self,
            message: &[u8],
            cert: &rustls::pki_types::CertificateDer<'_>,
            dss: &rustls::DigitallySignedStruct,
        ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            verify_tls12(message, cert, dss)
        }

        fn verify_tls13_signature(
            &self,
            message: &[u8],
            cert: &rustls::pki_types::CertificateDer<'_>,
            dss: &rustls::DigitallySignedStruct,
        ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            verify_tls13(message, cert, dss)
        }

        fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
            default_verify_schemes()
        }
    }

    fn host_scoped(pinned_host: &str, cert_bytes: &[u8], stub_accepts: bool) -> HostScopedVerifier {
        HostScopedVerifier::with_default(
            pinned_host.to_string(),
            fingerprint_hex(cert_bytes),
            Arc::new(StubVerifier {
                accept: stub_accepts,
            }),
        )
    }

    fn verify(
        v: &HostScopedVerifier,
        host: &str,
        cert_bytes: &[u8],
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        use rustls::client::danger::ServerCertVerifier;
        let cert = rustls::pki_types::CertificateDer::from(cert_bytes.to_vec());
        let name = rustls::pki_types::ServerName::try_from(host.to_string()).unwrap();
        v.verify_server_cert(
            &cert,
            &[],
            &name,
            &[],
            rustls::pki_types::UnixTime::since_unix_epoch(std::time::Duration::from_secs(0)),
        )
    }

    #[test]
    fn host_scoped_pins_matching_host() {
        // Stub rejects, so success proves the PINNED path handled it.
        let v = host_scoped("chat.example.com", b"server-cert", false);
        assert!(verify(&v, "chat.example.com", b"server-cert").is_ok());
    }

    #[test]
    fn host_scoped_rejects_wrong_cert_on_pinned_host() {
        let err = verify(
            &host_scoped("chat.example.com", b"server-cert", true),
            "chat.example.com",
            b"mitm-cert",
        )
        .unwrap_err();
        assert!(err.to_string().contains("fingerprint mismatch"), "{err}");
    }

    #[test]
    fn host_scoped_delegates_other_hosts_to_default() {
        // Cert does NOT match the pin; success proves the DEFAULT path handled it.
        let v = host_scoped("chat.example.com", b"server-cert", true);
        assert!(verify(&v, "github.com", b"github-cert").is_ok());
    }

    #[test]
    fn host_scoped_default_rejection_propagates() {
        let err = verify(
            &host_scoped("chat.example.com", b"server-cert", false),
            "github.com",
            b"github-cert",
        )
        .unwrap_err();
        assert!(err.to_string().contains("stub rejected"), "{err}");
    }

    #[test]
    fn host_scoped_host_match_is_case_insensitive() {
        let v = host_scoped("Chat.Example.COM", b"server-cert", false);
        assert!(verify(&v, "chat.example.com", b"server-cert").is_ok());
    }

    #[test]
    fn host_scoped_matches_ip_pinned_host() {
        let v = host_scoped("192.168.1.10", b"server-cert", false);
        assert!(verify(&v, "192.168.1.10", b"server-cert").is_ok());
    }

    // ── the system trust store for hosts that are not pinned ────────────────

    /// A root that only a test trust store holds (it is in no public bundle).
    #[cfg(target_os = "linux")]
    const SYSTEM_ROOT_PEM: &str = "-----BEGIN CERTIFICATE-----
MIIBrDCCAVOgAwIBAgIUWS7ihSbKsr281+m2iJjDKuFkvokwCgYIKoZIzj0EAwIw
IzEhMB8GA1UEAwwYT3duQ29yZCBUZXN0IFN5c3RlbSBSb290MCAXDTI2MTEyMjA3
MTc0NVoYDzIxMjYxMDI5MDcxNzQ1WjAjMSEwHwYDVQQDDBhPd25Db3JkIFRlc3Qg
U3lzdGVtIFJvb3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASlBcf49PfCeCY8
dgL5JfzAdV0cdBBnpC5B14JjjiowjPjCgSqo1gRlFW0v2BWy4Xvle06jfaoWpqgi
64vKEAKMo2MwYTAdBgNVHQ4EFgQUIBlYd44sdIGa2EItsXvnjunIT5AwHwYDVR0j
BBgwFoAUIBlYd44sdIGa2EItsXvnjunIT5AwDwYDVR0TAQH/BAUwAwEB/zAOBgNV
HQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwIDRwAwRAIgahdD4u1p4xYrHManbzB28dbh
YwrJfi2jA0XpjoZZW2ACIAGMKCbMsXSITcmDxYYSbVzopa2OOl1/3KmBrGwyVUMm
-----END CERTIFICATE-----
";

    /// A server certificate that root signed, for `updates.example.net` and
    /// `chat.example.com`.
    const SYSTEM_LEAF_PEM: &str = "-----BEGIN CERTIFICATE-----
MIIB7zCCAZSgAwIBAgIUMSN0RajLlBggYvz+i9TmcOHurJMwCgYIKoZIzj0EAwIw
IzEhMB8GA1UEAwwYT3duQ29yZCBUZXN0IFN5c3RlbSBSb290MCAXDTI2MTEyMjA3
MTc1MFoYDzIxMDkwMTExMDcxNzUwWjAeMRwwGgYDVQQDDBN1cGRhdGVzLmV4YW1w
bGUubmV0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAERfEUtuitw9PyyJj7YWae
yQfZFD73MWB4CJ1mTDAvQYXWwYvAJiRMdvX2oww+ZGdmfTMZEJSCJeqYcOVFjKWO
/KOBqDCBpTAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAK
BggrBgEFBQcDATAwBgNVHREEKTAnghN1cGRhdGVzLmV4YW1wbGUubmV0ghBjaGF0
LmV4YW1wbGUuY29tMB0GA1UdDgQWBBRc6wT7nAINfxBZO08biFO0OMZyczAfBgNV
HSMEGDAWgBQgGVh3jix0gZrYQi2xe+eO6chPkDAKBggqhkjOPQQDAgNJADBGAiEA
+b5gvJutxZ0AnWi1aPHlGLbJqdGbEt2Grfb5Ax59anICIQCKtk/SRlr0xUJnxqQ/
sg6z3JB7keWtQGFbG61pj1bwmQ==
-----END CERTIFICATE-----
";

    /// 2027-01-01, inside both certificates' validity.
    const SYSTEM_CERTS_VALID_AT: u64 = 1_798_761_600;

    fn verify_system_leaf(
        v: &dyn rustls::client::danger::ServerCertVerifier,
        host: &str,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        use rustls::pki_types::pem::PemObject;
        let leaf = rustls::pki_types::CertificateDer::from_pem_slice(SYSTEM_LEAF_PEM.as_bytes())
            .expect("leaf certificate");
        let name = rustls::pki_types::ServerName::try_from(host.to_string()).unwrap();
        v.verify_server_cert(
            &leaf,
            &[],
            &name,
            &[],
            rustls::pki_types::UnixTime::since_unix_epoch(std::time::Duration::from_secs(
                SYSTEM_CERTS_VALID_AT,
            )),
        )
    }

    #[test]
    fn the_bundled_roots_do_not_trust_the_test_root() {
        // Keeps the test below honest: its server certificate passes only
        // through the system trust store.
        let bundled = web_pki_verifier().expect("bundled roots");
        let err = verify_system_leaf(bundled.as_ref(), "updates.example.net").unwrap_err();
        assert!(
            matches!(
                err,
                rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer)
            ),
            "{err:?}"
        );
    }

    /// On Linux the system trust store can be pointed at one file
    /// (`SSL_CERT_FILE`). The environment is process-wide, so the check runs
    /// in a child test process started with it set.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_unpinned_host_is_checked_against_the_system_trust_store() {
        const CHILD: &str = "OWNCORD_TEST_SYSTEM_TRUST_STORE";
        const NAME: &str =
            "tofu::tests::an_unpinned_host_is_checked_against_the_system_trust_store";
        if std::env::var_os(CHILD).is_some() {
            let v = HostScopedVerifier::new(
                "chat.example.com".into(),
                fingerprint_hex(b"pinned-server-cert"),
            )
            .expect("verifier");
            // The update download: a host the system trusts through a root
            // the public bundle does not have.
            let download = verify_system_leaf(&v, "updates.example.net");
            assert!(download.is_ok(), "{download:?}");
            // The pinned server answers to its pin alone, whatever the system
            // trusts.
            let err = verify_system_leaf(&v, "chat.example.com").unwrap_err();
            assert!(err.to_string().contains("fingerprint mismatch"), "{err}");
            return;
        }
        let dir = std::env::temp_dir().join(format!("owncord-trust-store-{}", std::process::id()));
        let store = dir.join("roots.pem");
        crate::json_store::write_atomic(&store, SYSTEM_ROOT_PEM.as_bytes()).expect("store file");
        let out = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args(["--exact", NAME, "--test-threads=1"])
            .env(CHILD, "1")
            .env("SSL_CERT_FILE", &store)
            .env_remove("SSL_CERT_DIR")
            .output()
            .expect("run the test binary");
        let _ = std::fs::remove_dir_all(&dir);
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}
