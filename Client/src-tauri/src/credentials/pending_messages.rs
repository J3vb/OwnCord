//! Saved pending messages: the store entry each one belongs to, its limits,
//! and how a load reads it.

use super::key_loss;
use crate::secret_store;

const PENDING_MESSAGE_MAX_BYTES: usize = 128 * 1024;

pub(super) fn pending_messages_account(host: &str, user_id: u64) -> Result<String, String> {
    if host.is_empty() || host.len() > 2048 || user_id == 0 {
        return Err("invalid pending message owner".to_string());
    }
    let owner = serde_json::to_vec(&(host, user_id)).map_err(|e| e.to_string())?;
    let digest = ring::digest::digest(&ring::digest::SHA256, &owner);
    let digest = digest
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(format!("{}{digest}", secret_store::PENDING_MESSAGES_PREFIX))
}

pub(super) fn validate_pending_messages(value: &str) -> Result<(), String> {
    if value.len() > PENDING_MESSAGE_MAX_BYTES {
        return Err("pending message storage limit exceeded".to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(value).map_err(|_| "invalid pending message data".to_string())?;
    match parsed.as_array() {
        Some(entries) if entries.len() <= 64 => Ok(()),
        _ => Err("invalid pending message count".to_string()),
    }
}

/// Saved pending messages as `load_pending_messages` answers them, from the
/// store's `read`. An entry whose key is gone is deleted with `delete` and
/// reads as none saved; a delete that fails is only logged, since the next
/// save of the queue writes over the entry anyway.
pub(super) fn pending_messages_from(
    account: &str,
    read: Result<Option<String>, String>,
    delete: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    let (value, discard) = key_loss::readable_pending_messages(account, read)?;
    if discard {
        if let Err(e) = delete() {
            log::warn!("[credentials] could not discard unreadable pending messages: {e}");
        }
    }
    if let Some(ref value) = value {
        validate_pending_messages(value)?;
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_messages_are_partitioned_by_host_port_and_account() {
        let first = pending_messages_account("chat.example:55000", 1).unwrap();
        assert_ne!(
            first,
            pending_messages_account("chat.example:55000", 2).unwrap()
        );
        assert_ne!(
            first,
            pending_messages_account("chat.example:55001", 1).unwrap()
        );
        assert_ne!(
            first,
            pending_messages_account("other.example:55000", 1).unwrap()
        );
        assert_eq!(
            first,
            pending_messages_account("chat.example:55000", 1).unwrap()
        );
        assert!(!first.contains("chat.example"));
        assert!(pending_messages_account("", 1).is_err());
        assert!(pending_messages_account("chat.example", 0).is_err());
    }

    #[test]
    fn pending_messages_whose_key_is_gone_are_deleted_and_read_as_none() {
        use std::cell::Cell;
        let lost = || {
            Err(crate::secret_store::android_read_error(
                "secretGet",
                "secret key missing",
            ))
        };

        let deleted = Cell::new(0);
        let delete_ok = || {
            deleted.set(deleted.get() + 1);
            Ok(())
        };
        assert_eq!(
            pending_messages_from("pending:a", lost(), delete_ok),
            Ok(None)
        );
        assert_eq!(deleted.get(), 1);

        // A delete that fails still reads as none saved: the next save
        // writes over the entry.
        let delete_fails = || {
            deleted.set(deleted.get() + 1);
            Err("secret was not removed".to_string())
        };
        assert_eq!(
            pending_messages_from("pending:a", lost(), delete_fails),
            Ok(None)
        );
        assert_eq!(deleted.get(), 2);

        // Nothing else deletes: a saved value, none saved, or another failure.
        let never = || -> Result<(), String> { panic!("must not delete") };
        assert_eq!(
            pending_messages_from("pending:a", Ok(Some("[]".into())), never),
            Ok(Some("[]".into()))
        );
        assert_eq!(
            pending_messages_from("pending:a", Ok(None), never),
            Ok(None)
        );
        assert!(pending_messages_from("pending:a", Err("keychain locked".into()), never).is_err());
        assert!(pending_messages_from("pending:a", Ok(Some("{}".into())), never).is_err());
    }

    #[test]
    fn pending_messages_enforce_native_size_and_count_limits() {
        assert!(validate_pending_messages("[]").is_ok());
        assert!(validate_pending_messages("[{}").is_err());
        assert!(validate_pending_messages("{}").is_err());
        let count = serde_json::to_string(&vec![0; 65]).unwrap();
        assert!(validate_pending_messages(&count).is_err());
        let large = serde_json::to_string(&vec!["x".repeat(PENDING_MESSAGE_MAX_BYTES)]).unwrap();
        assert!(validate_pending_messages(&large).is_err());
    }
}
