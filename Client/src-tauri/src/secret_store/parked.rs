//! Fallback entries that stand for what an account holds now while the OS
//! store keeps an older copy.
//!
//! A sign-in's or identity key's fallback copy is otherwise read only when
//! the OS store has none ([`super::get_with`]): the OS store's copy wins. When
//! the OS store refuses to remove its copy (a dismissed unlock prompt, a
//! closed wallet), that copy would win again on a later run and bring back a
//! sign-in the user removed or a value since replaced. So the fallback file
//! then records the account's current state, sealed like every entry: a
//! removal, or the newer value marked as newer. A read takes such an entry
//! first and never the OS store's copy while it exists, and the first call
//! the OS store answers removes that copy ([`settle`]). A removal then leaves
//! nothing behind, and a newer value stays as an ordinary fallback copy. A
//! write the OS store keeps replaces the entry, like any fallback copy.
//!
//! A pending-message queue needs no mark: its fallback copy is always read
//! first (`keyring_state`), so its removal is parked as an empty queue.

use super::keyring_state::{EMPTY_PENDING_QUEUE, PENDING_MESSAGES_PREFIX};
use super::SERVICE;
use tauri::AppHandle;

/// A removal. No secret starts with a NUL: sign-ins are JSON objects and
/// identity keys are encoded text.
const REMOVED: &str = "\u{0}owncord:removed";
/// The prefix of a value newer than the OS store's copy.
const NEWER: &str = "\u{0}owncord:newer\u{0}";

/// What a marked fallback entry says the account holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Parked {
    Removed,
    Newer(String),
}

/// Whether `account`'s fallback entries carry marks: every account but a
/// pending-message queue.
pub(super) fn marks(account: &str) -> bool {
    !account.starts_with(PENDING_MESSAGES_PREFIX)
}

/// What the fallback file holds for `account` after the OS store refused to
/// remove its copy.
pub(super) fn removal(account: &str) -> &'static str {
    if marks(account) {
        REMOVED
    } else {
        EMPTY_PENDING_QUEUE
    }
}

/// `secret`, marked as newer than the OS store's copy, for an account whose
/// entries carry marks.
pub(super) fn newer(account: &str, secret: &str) -> Option<String> {
    marks(account).then(|| format!("{NEWER}{secret}"))
}

/// The mark on `account`'s fallback entry `raw`, if it carries one.
pub(super) fn parse(account: &str, raw: &str) -> Option<Parked> {
    if !marks(account) {
        return None;
    }
    if raw == REMOVED {
        return Some(Parked::Removed);
    }
    raw.strip_prefix(NEWER)
        .map(|value| Parked::Newer(value.to_string()))
}

/// The secret a fallback entry stands for: none for a removal.
pub(super) fn value(account: &str, raw: String) -> Option<String> {
    match parse(account, &raw) {
        Some(Parked::Removed) => None,
        Some(Parked::Newer(value)) => Some(value),
        None => Some(raw),
    }
}

/// Bring the OS store in line with a marked entry: remove its older copy,
/// then drop a removal's entry, or keep a newer value as an ordinary fallback
/// copy. Nothing is asked of a store that refused access earlier in this run,
/// so no second unlock prompt is raised; a later run tries again.
pub(super) fn settle(
    account: &str,
    parked: &Parked,
    declined: bool,
    keyring_delete: impl FnOnce(&str) -> Result<(), String>,
    fallback_clear: impl FnOnce(&str) -> Result<(), String>,
    fallback_set: impl FnOnce(&str, &str) -> Result<(), String>,
) {
    if declined {
        return;
    }
    if let Err(e) = keyring_delete(account) {
        log::debug!("{SERVICE}: the older keyring copy of '{account}' stays for now: {e}");
        return;
    }
    let done = match parked {
        Parked::Removed => fallback_clear(account),
        Parked::Newer(value) => fallback_set(account, value),
    };
    if let Err(e) = done {
        log::warn!("{SERVICE}: the fallback entry of '{account}' keeps its mark: {e}");
    }
}

/// Settle every marked entry among `accounts` ([`settle`]), so one that is
/// never read again (a removed server's sign-in) is settled too. Stops once
/// the store refuses; returns whether it went through every account with the
/// store still answering, so the sweep need not run again in this run.
pub(super) fn sweep(
    accounts: &[String],
    declined: impl Fn() -> bool,
    fallback_get: impl Fn(&str) -> Result<Option<String>, String>,
    keyring_delete: impl Fn(&str) -> Result<(), String>,
    fallback_clear: impl Fn(&str) -> Result<(), String>,
    fallback_set: impl Fn(&str, &str) -> Result<(), String>,
) -> bool {
    for account in accounts {
        if declined() {
            return false;
        }
        let Ok(Some(raw)) = fallback_get(account) else {
            continue;
        };
        if let Some(mark) = parse(account, &raw) {
            settle(
                account,
                &mark,
                false,
                &keyring_delete,
                &fallback_clear,
                &fallback_set,
            );
        }
    }
    !declined()
}

/// Whether `account`'s fallback entry carries a mark (`parked`). An entry that
/// cannot be read counts as marked: it may be one.
pub(super) fn fallback_marked(app: &AppHandle, account: &str) -> bool {
    match super::get_fallback(app, account) {
        Ok(Some(raw)) => parse(account, &raw).is_some(),
        Ok(None) => false,
        Err(_) => true,
    }
}

/// Settle every marked fallback entry once per run, on the first store call
/// after the OS store answered ([`sweep`]), so an account that is never
/// read again, such as a removed server's sign-in, is settled too.
pub(super) fn settle_once(app: &AppHandle) {
    static SETTLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering;
    if SETTLED.load(Ordering::Relaxed)
        || !super::keyring_state::answered()
        || super::keyring_state::declined()
    {
        return;
    }
    let accounts = match crate::json_store::open(app, crate::constants::CREDENTIAL_FALLBACK_STORE) {
        Ok(store) => store.keys(),
        Err(e) => {
            log::debug!("{SERVICE}: marked fallback entries not settled yet: {e}");
            return;
        }
    };
    let done = sweep(
        &accounts,
        super::keyring_state::declined,
        |acct| super::get_fallback(app, acct),
        |acct| super::os_delete(app, acct),
        |acct| super::clear_fallback(app, acct),
        |acct, value| super::set_fallback(app, acct, value),
    );
    if done {
        SETTLED.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_marked_entries_of_marked_accounts_parse() {
        let pending = format!("{PENDING_MESSAGES_PREFIX}abc");
        assert_eq!(parse("chat.example", REMOVED), Some(Parked::Removed));
        let marked = newer("identity:chat.example", "key").expect("marked");
        assert_eq!(
            parse("identity:chat.example", &marked),
            Some(Parked::Newer("key".to_string()))
        );
        assert_eq!(parse("chat.example", "{\"token\":\"t\"}"), None);
        assert_eq!(parse(&pending, REMOVED), None);
        assert_eq!(newer(&pending, "[]"), None);
        assert_eq!(removal(&pending), EMPTY_PENDING_QUEUE);
        assert_eq!(value("chat.example", REMOVED.to_string()), None);
        assert_eq!(
            value("chat.example", "plain".to_string()),
            Some("plain".to_string())
        );
    }
}
