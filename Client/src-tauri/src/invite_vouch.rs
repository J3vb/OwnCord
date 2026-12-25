// Invite links as a first-use trust anchor.
//
// An invite link the inviter's app copies names the server and the certificate
// fingerprint that app pinned for it (`owncord_parse::invite`). When the
// operating system hands this app such a link, the vouch is held here for a
// short while. A first connection to that host whose certificate matches it is
// pinned without the two trust prompts: the link is the same out-of-band
// message a member would otherwise compare a fingerprint against by hand.
//
// Links come only from sources the webview cannot reach: the start-up link
// (the deep-link plugin's `get_current`, filled from the process arguments or
// the phone's intent), the arguments of a second launch the single-instance
// plugin forwards, and on a phone the plugin's current link when a first
// connection is settled. The event bus is never consulted, because the webview
// can emit on it. A link an app restart copied into the arguments is skipped at
// start-up, the way the webview skips opening it again. A vouch never replaces
// an existing pin, is used once, and expires 30 minutes after it arrived.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use owncord_parse::invite::{parse_invite_vouch, InviteVouch};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use crate::constants::CERTS_STORE;

/// How long a clicked link vouches: long enough to install, start the app and
/// sign up, short enough that an old click does not linger.
const VOUCH_TTL: Duration = Duration::from_secs(30 * 60);

/// At most this many hosts are held; the oldest is dropped first.
const MAX_VOUCHES: usize = 8;

#[derive(Default)]
struct Held {
    vouches: HashMap<String, (String, Instant)>,
    /// The first-use certificates handshakes left to the prompts.
    presented: HashMap<String, (String, Instant)>,
    /// The deep-link URLs last read, so a link is recorded once, when first seen.
    seen: Vec<String>,
}

#[derive(Default)]
pub(crate) struct InviteVouches {
    held: Mutex<Held>,
    /// Serialises "re-read the pin, take the vouch, write the pin" across the
    /// http and ws proxies' concurrent first handshakes.
    pin_gate: Mutex<()>,
}

impl InviteVouches {
    /// Record the vouches in `urls` that were not in the last read, skipping
    /// `skip` (a restart's copied link).
    fn observe(&self, urls: &[String], skip: Option<&str>, now: Instant) {
        let mut held = crate::sync::lock(&self.held);
        let fresh: Vec<InviteVouch> = urls
            .iter()
            .filter(|u| Some(u.as_str()) != skip && !held.seen.contains(u))
            .filter_map(|u| parse_invite_vouch(u))
            .collect();
        held.seen = urls.to_vec();
        for vouch in fresh {
            log::info!(
                "[tofu] invite link vouches for {} -> {}",
                vouch.host_key,
                vouch.fingerprint
            );
            record(&mut held.vouches, vouch, now);
        }
    }

    /// Remember that `host_key` presented this certificate and has no pin.
    fn note_presented(&self, host_key: &str, fingerprint: &str, now: Instant) {
        let seen = InviteVouch {
            host_key: host_key.to_owned(),
            fingerprint: fingerprint.to_owned(),
        };
        record(&mut crate::sync::lock(&self.held).presented, seen, now);
    }

    /// Whether the last first-use certificate `host_key` presented is this one.
    pub(crate) fn presented(&self, host_key: &str, fingerprint: &str, now: Instant) -> bool {
        matches!(crate::sync::lock(&self.held).presented.get(host_key), Some((fp, at))
            if fp.eq_ignore_ascii_case(fingerprint) && now.duration_since(*at) < VOUCH_TTL)
    }

    /// Hold while reading and writing a pin, never across a dialog.
    pub(crate) fn lock_pins(&self) -> std::sync::MutexGuard<'_, ()> {
        crate::sync::lock(&self.pin_gate)
    }

    /// Record every vouch in `links`, each starting now.
    #[cfg(any(desktop, test))]
    fn record_each(&self, links: &[String], now: Instant) {
        let mut held = crate::sync::lock(&self.held);
        for vouch in links.iter().filter_map(|l| parse_invite_vouch(l)) {
            log::info!(
                "[tofu] invite link vouches for {} -> {}",
                vouch.host_key,
                vouch.fingerprint
            );
            record(&mut held.vouches, vouch, now);
        }
    }

    /// Whether a live vouch for `host_key` names `fingerprint`. A match is
    /// used up; a vouch for another fingerprint stays (the link may still be
    /// right and this handshake the wrong one).
    fn take_matching(&self, host_key: &str, fingerprint: &str, now: Instant) -> bool {
        let mut held = crate::sync::lock(&self.held);
        let live = matches!(held.vouches.get(host_key), Some((fp, at))
            if fp == fingerprint && now.duration_since(*at) < VOUCH_TTL);
        if live {
            held.vouches.remove(host_key);
        }
        live
    }
}

fn record(vouches: &mut HashMap<String, (String, Instant)>, vouch: InviteVouch, now: Instant) {
    vouches.retain(|_, (_, at)| now.duration_since(*at) < VOUCH_TTL);
    if !vouches.contains_key(&vouch.host_key) && vouches.len() >= MAX_VOUCHES {
        if let Some(oldest) = vouches
            .iter()
            .min_by_key(|(_, (_, at))| *at)
            .map(|(k, _)| k.clone())
        {
            vouches.remove(&oldest);
        }
    }
    vouches.insert(vouch.host_key, (vouch.fingerprint, now));
}

/// What a first-use handshake turns into once the pin store is re-read under
/// the gate and any vouch is applied.
#[derive(Debug, PartialEq, Eq)]
enum Settled {
    /// Pinned meanwhile (another handshake or the user) to this certificate.
    AlreadyPinned,
    /// Still unpinned and vouched for: pin it now.
    PinFromInvite,
    /// Leave it to the prompts (no vouch, or pinned meanwhile to another one).
    Prompt,
}

fn settle(
    stored_now: Option<&str>,
    fingerprint: &str,
    take_vouch: impl FnOnce() -> bool,
) -> Settled {
    match stored_now {
        Some(fp) if fp == fingerprint => Settled::AlreadyPinned,
        Some(_) => Settled::Prompt,
        None if take_vouch() => Settled::PinFromInvite,
        None => Settled::Prompt,
    }
}

/// The deep-link plugin's current link, as text. Empty when there is none or
/// it cannot be read.
fn current_links<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    use tauri_plugin_deep_link::DeepLinkExt;
    match app.deep_link().get_current() {
        Ok(urls) => urls
            .unwrap_or_default()
            .iter()
            .map(|u| u.as_str().to_owned())
            .collect(),
        Err(e) => {
            log::warn!("[tofu] could not read the current deep link: {e}");
            Vec::new()
        }
    }
}

/// Read the link this launch started from. Call once the launch origin is
/// known, so a link an app restart copied into the arguments is skipped.
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<InviteVouches>() else {
        return;
    };
    #[cfg(desktop)]
    let skip = app
        .try_state::<crate::window_prefs::LaunchOrigin>()
        .and_then(|o| o.restart_link().map(str::to_owned));
    #[cfg(not(desktop))]
    let skip: Option<String> = None;
    state.observe(&current_links(app), skip.as_deref(), Instant::now());
}

/// Record the vouch in a link the OS just delivered to the running app as the
/// arguments of a second launch (the single-instance forward), read by the
/// same rule as a start-up link, so only a link the webview would open
/// vouches. The vouch's lifetime starts now, at delivery.
#[cfg(desktop)]
pub(crate) fn record_delivered<R: Runtime>(app: &AppHandle<R>, args: &[String]) {
    let Some(link) = crate::window_prefs::startup_link(args) else {
        return;
    };
    if let Some(state) = app.try_state::<InviteVouches>() {
        state.record_each(&[link], Instant::now());
    }
}

/// Read the phone's current link when the app comes back to the front, which
/// is when a link opened from another app arrives, so its lifetime starts
/// then rather than at the next connection.
#[cfg(mobile)]
pub(crate) fn observe_on_resume<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<InviteVouches>() {
        state.observe(&current_links(app), None, Instant::now());
    }
}

/// The vouch state, whose [`InviteVouches::lock_pins`] orders writes of a pin
/// for a writer outside this module (`accept_cert_fingerprint`). None when the
/// state is not managed (tests).
pub(crate) fn pin_writers<R: Runtime>(
    app: &AppHandle<R>,
) -> Option<tauri::State<'_, InviteVouches>> {
    app.try_state::<InviteVouches>()
}

/// A first-use certificate for `host_key`: true when it is now pinned, either
/// by a concurrent handshake or the user to this same certificate, or here
/// from a clicked invite link that vouched for it. False leaves it to the
/// prompts. Only ever writes a first pin.
pub(crate) fn settle_first_use<R: Runtime>(
    app: &AppHandle<R>,
    host_key: &str,
    fingerprint: &str,
) -> Result<bool, String> {
    let Some(state) = app.try_state::<InviteVouches>() else {
        return Ok(false);
    };
    // A phone hands a link to a running app only through the plugin's
    // current link, so it is read here; on desktop a delivery is recorded as
    // it arrives (`record_delivered`).
    #[cfg(mobile)]
    state.observe(&current_links(app), None, Instant::now());
    let _gate = crate::sync::lock(&state.pin_gate);
    let certs = crate::json_store::open(app, CERTS_STORE)
        .map_err(|e| format!("failed to open certs store: {e}"))?;
    let stored_now = match certs.get(host_key) {
        Some(Value::String(s)) => Some(s),
        _ => None,
    };
    match settle(stored_now.as_deref(), fingerprint, || {
        state.take_matching(host_key, fingerprint, Instant::now())
    }) {
        Settled::AlreadyPinned => Ok(true),
        Settled::Prompt => {
            state.note_presented(host_key, fingerprint, Instant::now());
            Ok(false)
        }
        Settled::PinFromInvite => {
            certs.set(host_key, Value::String(fingerprint.to_owned()));
            if let Err(e) = certs.save() {
                if matches!(certs.get(host_key), Some(Value::String(s)) if s == fingerprint) {
                    let _ = certs.delete(host_key);
                }
                return Err(format!("failed to persist invite cert fingerprint: {e}"));
            }
            // Fingerprints are public cert hashes — safe to log; the TOFU audit trail.
            log::info!(
                "[tofu] cert pin for {host_key} set from a clicked invite link -> {fingerprint}"
            );
            Ok(true)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FP: &str = "ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01";
    const HEX: &str = "ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01cd23ef45ab01";

    #[test]
    fn only_the_last_certificate_a_host_presented_counts() {
        let state = InviteVouches::default();
        let now = Instant::now();
        let other = FP.replace("ab:", "00:");
        assert!(!state.presented("h.example", FP, now));
        state.note_presented("h.example", FP, now);
        assert!(state.presented("h.example", &FP.to_uppercase(), now));
        assert!(!state.presented("other.example", FP, now));
        assert!(!state.presented("h.example", FP, now + VOUCH_TTL));
        state.note_presented("h.example", &other, now);
        assert!(!state.presented("h.example", FP, now));
        assert!(!state.take_matching("h.example", &other, now));
    }

    fn link(host: &str) -> String {
        format!("owncord://invite/c0de?host={host}&fp={HEX}")
    }

    #[test]
    fn a_seen_link_vouches_once() {
        let v = InviteVouches::default();
        let now = Instant::now();
        v.observe(&[link("h:8443")], None, now);
        assert!(v.take_matching("h:8443", FP, now));
        assert!(!v.take_matching("h:8443", FP, now));
        // The plugin keeps returning the same current link: it is not new.
        v.observe(&[link("h:8443")], None, now);
        assert!(!v.take_matching("h:8443", FP, now));
    }

    #[test]
    fn a_restart_copied_link_does_not_vouch() {
        let v = InviteVouches::default();
        let now = Instant::now();
        let copied = link("h:8443");
        v.observe(std::slice::from_ref(&copied), Some(&copied), now);
        assert!(!v.take_matching("h:8443", FP, now));
    }

    #[test]
    fn a_delivered_link_expires_from_its_arrival() {
        let v = InviteVouches::default();
        let arrived = Instant::now();
        v.record_each(&["/opt/owncord".to_owned(), link("h:8443")], arrived);
        assert!(!v.take_matching("h:8443", FP, arrived + VOUCH_TTL + Duration::from_secs(60)));
        // A second delivery of the same link is a new click and vouches again.
        let later = arrived + VOUCH_TTL * 2;
        v.record_each(&[link("h:8443")], later);
        assert!(v.take_matching("h:8443", FP, later));
    }

    #[test]
    fn another_fingerprint_or_host_is_no_match_and_keeps_the_vouch() {
        let v = InviteVouches::default();
        let now = Instant::now();
        v.observe(&[link("h:8443")], None, now);
        assert!(!v.take_matching("h:8443", &FP.replace("ab:01", "cd:02"), now));
        assert!(!v.take_matching("other:8443", FP, now));
        assert!(v.take_matching("h:8443", FP, now));
    }

    #[test]
    fn an_old_vouch_expires() {
        let v = InviteVouches::default();
        let then = Instant::now();
        v.observe(&[link("h:8443")], None, then);
        assert!(!v.take_matching("h:8443", FP, then + VOUCH_TTL));
    }

    #[test]
    fn holds_a_bounded_number_of_hosts() {
        let mut vouches = HashMap::new();
        let start = Instant::now();
        for i in 0..=MAX_VOUCHES {
            let vouch = InviteVouch {
                host_key: format!("h{i}"),
                fingerprint: FP.into(),
            };
            record(&mut vouches, vouch, start + Duration::from_secs(i as u64));
        }
        assert_eq!(vouches.len(), MAX_VOUCHES);
        assert!(!vouches.contains_key("h0"));
    }

    #[test]
    fn settling_never_replaces_a_pin_and_takes_the_vouch_only_when_unpinned() {
        let never = || -> bool { panic!("a pinned host must not consume a vouch") };
        assert_eq!(settle(Some(FP), FP, never), Settled::AlreadyPinned);
        assert_eq!(settle(Some("cd:02"), FP, never), Settled::Prompt);
        assert_eq!(settle(None, FP, || true), Settled::PinFromInvite);
        assert_eq!(settle(None, FP, || false), Settled::Prompt);
    }
}
