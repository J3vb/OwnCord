//! What this install and this run have learned about the OS credential store.
//!
//! Four facts, each small enough to need no lock:
//!
//! - **Declined** (this run): the store refused access, which on Linux means
//!   an unlock prompt was dismissed or the wallet is closed. Every keyring
//!   call on a locked item raises the prompt again and waits for it, so while
//!   this is set, pending-message writes, which happen on every send, go to
//!   the fallback file only. Any later successful keyring read or write
//!   clears it.
//! - **Seen** (this install, Linux): a Secret Service provider once held a
//!   secret here. A provider that is not D-Bus activatable (KeePassXC) is
//!   missing from the bus while it is closed, which is otherwise read as "no
//!   OS store, so nothing stored". Once a provider has worked here, its
//!   absence is a read failure instead, so nothing (an identity key above all)
//!   is created anew while the real copy sits in a closed store. A plain
//!   marker file in the app data dir records it; it holds no secret.
//! - **Reached** (this run): the store answered a call, which lets the
//!   marked fallback entries (`parked`) be settled once in the run.
//! - **Reported** (this run): which store answered last, logged once per
//!   change under `credential store:`, so a log names the store in use.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

/// Account-name prefix of the pending-message queues (`credentials.rs`).
pub const PENDING_MESSAGES_PREFIX: &str = "pending-messages:";

/// An empty pending-message queue (the JSON array `credentials.rs` checks).
pub(super) const EMPTY_PENDING_QUEUE: &str = "[]";

static DECLINED: AtomicBool = AtomicBool::new(false);

/// The OS store answered a call in this run (it returned, kept or removed a
/// secret, or said it holds none).
static REACHED: AtomicBool = AtomicBool::new(false);

#[cfg_attr(target_os = "android", allow(dead_code))]
/// The store answered a call; see [`answered`].
pub(super) fn note_reached() {
    REACHED.store(true, Ordering::Relaxed);
}

/// Whether the OS store answered a call in this run. The Android Keystore
/// raises no prompt and is always taken as answering.
pub(super) fn answered() -> bool {
    cfg!(target_os = "android") || REACHED.load(Ordering::Relaxed)
}

#[cfg_attr(target_os = "android", allow(dead_code))]
/// The store refused access (a dismissed unlock prompt, a closed wallet).
pub(super) fn note_declined() {
    DECLINED.store(true, Ordering::Relaxed);
}

#[cfg_attr(target_os = "android", allow(dead_code))]
/// The store returned or kept a secret, so it is open again.
pub(super) fn note_answered() {
    DECLINED.store(false, Ordering::Relaxed);
    note_reached();
}

pub(super) fn declined() -> bool {
    DECLINED.load(Ordering::Relaxed)
}

/// Whether a write of `account` goes to the fallback file without trying the
/// OS store: only pending-message queues, only while the store refuses
/// access. Other secrets are written rarely and on a user's action, where an
/// unlock prompt is expected.
pub(super) fn skips_keyring(account: &str, declined: bool) -> bool {
    declined && account.starts_with(PENDING_MESSAGES_PREFIX)
}

/// Whether "no Secret Service on the bus" means this machine has no OS store:
/// only while no provider ever held a secret for this install (`seen`), and
/// the bus confirms none is running or activatable (`provider_absent`).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn service_unknown_is_no_store(
    seen: impl FnOnce() -> bool,
    provider_absent: impl FnOnce() -> bool,
) -> bool {
    !seen() && provider_absent()
}

/// The marker's file name in the app data dir.
#[cfg(target_os = "linux")]
const SEEN_MARKER: &str = "os-keyring-seen";

/// The marker is never removed by the app, so a positive answer is cached.
#[cfg(target_os = "linux")]
static SEEN: AtomicBool = AtomicBool::new(false);

/// Whether a provider ever held a secret for the install in `dir`. Any doubt
/// (no data dir, an unreadable one) reads as seen: the cost is a read error
/// instead of an empty answer, never a replaced secret.
#[cfg(target_os = "linux")]
pub(super) fn keyring_seen(dir: Option<&std::path::Path>) -> bool {
    if SEEN.load(Ordering::Relaxed) {
        return true;
    }
    let Some(dir) = dir else {
        return true;
    };
    match dir.join(SEEN_MARKER).try_exists() {
        Ok(true) => {
            SEEN.store(true, Ordering::Relaxed);
            true
        }
        Ok(false) => false,
        Err(_) => true,
    }
}

/// Record that a provider held a secret for the install in `dir`.
#[cfg(target_os = "linux")]
pub(super) fn note_keyring_seen(dir: Option<&std::path::Path>) {
    if SEEN.load(Ordering::Relaxed) {
        return;
    }
    let Some(dir) = dir else {
        return;
    };
    let path = dir.join(SEEN_MARKER);
    if path.exists() {
        SEEN.store(true, Ordering::Relaxed);
        return;
    }
    match crate::json_store::write_atomic(&path, b"") {
        Ok(()) => SEEN.store(true, Ordering::Relaxed),
        Err(e) => log::warn!("credential store: could not record the OS keyring marker: {e}"),
    }
}

#[cfg_attr(target_os = "android", allow(dead_code))]
/// Which store answered the last OS-store call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(super) enum StoreState {
    /// The OS store read or wrote a secret.
    InUse = 1,
    /// There is no OS store on this machine; the fallback file is the store.
    NoStore = 2,
    /// The OS store exists but did not answer (locked, closed, refused).
    Unavailable = 3,
}

#[cfg_attr(target_os = "android", allow(dead_code))]
static REPORTED: AtomicU8 = AtomicU8::new(0);

#[cfg_attr(target_os = "android", allow(dead_code))]
/// Whether `state` differs from the one `last` holds, recording it.
fn changed(last: &AtomicU8, state: StoreState) -> bool {
    last.swap(state as u8, Ordering::Relaxed) != state as u8
}

#[cfg_attr(target_os = "android", allow(dead_code))]
/// Log which store is in use, once per change in a run. `detail` is the OS
/// store's error for the two states that have one.
pub(super) fn report(state: StoreState, detail: &str) {
    if !changed(&REPORTED, state) {
        return;
    }
    match state {
        StoreState::InUse => log::info!("credential store: OS keyring in use"),
        StoreState::NoStore => log::info!(
            "credential store: no OS keyring on this desktop ({detail}); secrets are kept in \
             the encrypted fallback file"
        ),
        StoreState::Unavailable => log::warn!(
            "credential store: OS keyring not answering ({detail}); secrets it cannot \
             return or take are kept in the encrypted fallback file"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret_store::{delete_routed, get_with, set_with, Backend, FALLBACK_BACKEND};

    // -- set_with / get_with: a refused keyring is not asked on every send --

    #[test]
    fn pending_queues_skip_a_keyring_that_refused_access_until_it_answers_again() {
        use std::cell::{Cell, RefCell};
        let account = format!("{PENDING_MESSAGES_PREFIX}abc");
        let declined = Cell::new(false);
        let keyring_writes = Cell::new(0);
        let fallback = RefCell::new(Vec::new());
        let send = |secret: &str| {
            set_with(
                &account,
                secret,
                || declined.get(),
                |_, _| {
                    keyring_writes.set(keyring_writes.get() + 1);
                    declined.set(true); // what note_refusal does on NoStorageAccess
                    Err("prompt dismissed".to_string())
                },
                |_| panic!("no read-back after a failed write"),
                |_| Ok(()),
                |_, s| {
                    fallback.borrow_mut().push(s.to_string());
                    Ok(())
                },
                |_| Ok(()),
            )
        };
        assert_eq!(send("one"), Ok(FALLBACK_BACKEND));
        assert_eq!(send("two"), Ok(FALLBACK_BACKEND));
        assert_eq!(keyring_writes.get(), 1, "one prompt, not one per send");
        assert_eq!(*fallback.borrow(), vec!["one", "two"]);
        declined.set(false); // a later keyring read answered (note_answered)
        assert_eq!(send("three"), Ok(FALLBACK_BACKEND));
        assert_eq!(
            keyring_writes.get(),
            2,
            "an answering keyring is tried again"
        );
    }

    #[test]
    fn a_refused_pending_write_does_not_ask_the_keyring_again_to_purge() {
        use std::cell::Cell;
        let pending = format!("{PENDING_MESSAGES_PREFIX}abc");
        let declined = Cell::new(false);
        let result = set_with(
            &pending,
            "queue",
            || declined.get(),
            |_, _| {
                declined.set(true); // what note_refusal does on NoStorageAccess
                Err("prompt dismissed".to_string())
            },
            |_| panic!("no read-back after a failed write"),
            |_| panic!("a purge would raise the unlock prompt a second time"),
            |_, _| Ok(()),
            |_| Ok(()),
        );
        assert_eq!(result, Ok(FALLBACK_BACKEND));
        // Any other account still purges its stale keyring copy.
        let purged = Cell::new(false);
        let result = set_with(
            "identity:7@chat.example.com",
            "key",
            || true,
            |_, _| Err("prompt dismissed".to_string()),
            |_| panic!("no read-back after a failed write"),
            |_| {
                purged.set(true);
                Ok(())
            },
            |_, _| Ok(()),
            |_| Ok(()),
        );
        assert_eq!(result, Ok(FALLBACK_BACKEND));
        assert!(purged.get());
    }

    #[test]
    fn a_pending_queue_fallback_copy_that_cannot_be_removed_is_overwritten() {
        use std::cell::RefCell;
        let pending = format!("{PENDING_MESSAGES_PREFIX}abc");
        let write = |account: &str, fallback_ok: bool| {
            let written = RefCell::new(None);
            let result = set_with(
                account,
                "newest",
                || false,
                |_, _| Ok(()),
                |_| Ok(Some("newest".to_string())),
                |_| panic!("round-tripped"),
                |_, value| {
                    *written.borrow_mut() = Some(value.to_string());
                    if fallback_ok {
                        Ok(())
                    } else {
                        Err("disk full".to_string())
                    }
                },
                |_| Err("disk full".to_string()),
            );
            (result, written.into_inner())
        };
        // The older fallback queue, read first, must not outlive this write.
        assert_eq!(
            write(&pending, true),
            (Ok(Backend::Keyring), Some("newest".to_string()))
        );
        let (result, _) = write(&pending, false);
        assert!(result.is_err(), "an older queue left in place is reported");
        // Other accounts read the keyring first, so a leftover copy is only logged.
        assert_eq!(
            write("identity:7@chat.example.com", true),
            (Ok(Backend::Keyring), None)
        );
    }

    #[test]
    fn other_secrets_still_try_a_keyring_that_refused_access() {
        let result = set_with(
            "identity:7@chat.example",
            "key",
            || true,
            |_, _| Ok(()),
            |_| Ok(Some("key".to_string())),
            |_| panic!("round-tripped"),
            |_, _| panic!("round-tripped"),
            |_| Ok(()),
        );
        assert_eq!(result, Ok(Backend::Keyring));
    }

    #[test]
    fn an_emptied_pending_queue_shadows_the_keyring_copy_while_it_refuses_access() {
        use std::cell::RefCell;
        let account = format!("{PENDING_MESSAGES_PREFIX}abc");
        let parked = RefCell::new(None);
        let result = delete_routed(
            &account,
            true,
            |_| panic!("removing the keyring copy would prompt again"),
            |_| panic!("the fallback must keep an empty queue, not nothing"),
            |_, value| {
                *parked.borrow_mut() = Some(value.to_string());
                Ok(())
            },
        );
        assert_eq!(result, Ok(()));
        assert_eq!(parked.borrow().as_deref(), Some(EMPTY_PENDING_QUEUE));
        // Other accounts, or an answering keyring: a real delete of both.
        for (acct, declined) in [("chat.example.com", true), (account.as_str(), false)] {
            let result = delete_routed(
                acct,
                declined,
                |_| Ok(()),
                |_| Ok(()),
                |_, _| panic!("a real delete"),
            );
            assert_eq!(result, Ok(()));
        }
    }

    #[test]
    fn a_pending_queue_reads_its_newer_fallback_copy_first() {
        let account = format!("{PENDING_MESSAGES_PREFIX}abc");
        let result = get_with(
            &account,
            |_| panic!("the fallback copy is the newest write"),
            |_| Ok(Some("newer".to_string())),
        );
        assert_eq!(result, Ok(Some("newer".to_string())));
        let result = get_with(&account, |_| Ok(Some("keyring".to_string())), |_| Ok(None));
        assert_eq!(result, Ok(Some("keyring".to_string())));
        // An unreadable fallback copy is an error, not an empty one.
        let result = get_with(
            &account,
            |_| panic!("an older keyring copy must not stand in"),
            |_| Err("unreadable".to_string()),
        );
        assert_eq!(result, Err("unreadable".to_string()));
        // Every other account keeps the keyring first.
        let result = get_with(
            "identity:7@chat.example",
            |_| Ok(Some("keyring".to_string())),
            |_| Ok(Some("fallback".to_string())),
        );
        assert_eq!(result, Ok(Some("keyring".to_string())));
    }

    #[test]
    fn only_pending_message_queues_skip_a_declining_keyring() {
        let pending = format!("{PENDING_MESSAGES_PREFIX}abc");
        assert!(skips_keyring(&pending, true));
        assert!(!skips_keyring(&pending, false));
        assert!(!skips_keyring("identity:7@chat.example", true));
        assert!(!skips_keyring("chat.example", true));
    }

    #[test]
    fn a_missing_provider_is_no_store_only_before_one_ever_held_a_secret() {
        assert!(service_unknown_is_no_store(|| false, || true));
        assert!(!service_unknown_is_no_store(|| false, || false));
        assert!(
            !service_unknown_is_no_store(|| true, || panic!("no bus check once seen")),
            "a provider that held secrets here and is closed now is a failure, not no store"
        );
    }

    #[test]
    fn each_store_state_is_reported_once_per_change() {
        let last = AtomicU8::new(0);
        assert!(changed(&last, StoreState::InUse));
        assert!(!changed(&last, StoreState::InUse));
        assert!(changed(&last, StoreState::Unavailable));
        assert!(!changed(&last, StoreState::Unavailable));
        assert!(changed(&last, StoreState::InUse));
        assert!(changed(&last, StoreState::NoStore));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_marker_records_a_provider_for_the_install() {
        // Nothing else in the test binary writes the marker, so the cache
        // is still empty here and the write really happens.
        let dir = std::env::temp_dir().join(format!("oc-keyring-seen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!dir.join(SEEN_MARKER).exists());
        note_keyring_seen(Some(&dir));
        assert!(dir.join(SEEN_MARKER).exists());
        assert!(keyring_seen(Some(&dir)));
        assert!(keyring_seen(None), "no data dir reads as seen");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
