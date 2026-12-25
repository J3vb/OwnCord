//! A saved value the phone's key store can never open again (its key was
//! lost or replaced): what the credential commands do instead of failing.

use super::parse_credential_blob;
use crate::secret_store;

/// Whether a store read failed because the phone's key store lost the key the
/// value was sealed under, so it can never be read again.
pub(super) fn key_lost(err: &str) -> bool {
    secret_store::is_permanent_key_loss(err)
}

/// A saved sign-in read for use: one whose key is gone reads as none saved,
/// so the connect page asks to sign in again instead of showing the store's
/// error. Every other failure still fails.
pub(super) fn readable_sign_in(
    account: &str,
    read: Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    match read {
        Err(e) if key_lost(&e) => {
            log::warn!("[credentials] '{account}' can no longer be read (its key is gone)");
            Ok(None)
        }
        other => other,
    }
}

/// Saved pending messages read for use: a value whose key is gone reads as
/// none saved, and `true` asks the caller to delete it. Otherwise every later
/// load would fail the same way and the queue could never save again. Every
/// other failure still fails.
pub(super) fn readable_pending_messages(
    account: &str,
    read: Result<Option<String>, String>,
) -> Result<(Option<String>, bool), String> {
    match read {
        Err(e) if key_lost(&e) => {
            log::warn!(
                "[credentials] '{account}' can no longer be read (its key is gone): discarding it"
            );
            Ok((None, true))
        }
        other => other.map(|value| (value, false)),
    }
}

/// The password a stored credential keeps, read only on the preserve path.
///
/// Neither a read failure nor a parse failure may be treated as "no password
/// stored": both mean the password cannot be preserved, and answering `None`
/// would rewrite the blob without it. A malformed blob can still carry a
/// readable password (`parse_credential_blob` also rejects a missing username
/// or token), so discarding it is a real loss, not just a theoretical one.
///
/// The one exception is a value whose Android Keystore key is gone: nothing
/// can ever read it again, so there is no password left to keep, and refusing
/// would leave the phone unable to save a sign-in at all.
///
/// `only_for` keeps only a password saved for that username.
pub(super) fn existing_password(
    account: &str,
    only_for: Option<&str>,
    read: Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    match read {
        Ok(None) => Ok(None),
        Ok(Some(blob)) => parse_credential_blob(&blob)
            .map(|cred| {
                let same =
                    only_for.is_none_or(|name| cred.username.to_lowercase() == name.to_lowercase());
                cred.password.filter(|_| same)
            })
            .map_err(|e| {
                format!("save_credential refused to overwrite an unparseable credential: {e}")
            }),
        Err(e) if key_lost(&e) => {
            log::warn!(
                "[credentials] '{account}' can no longer be read (its key is gone): saving over it"
            );
            Ok(None)
        }
        Err(e) => Err(format!(
            "save_credential refused to overwrite an unreadable credential: {e}"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sign_in_whose_key_is_gone_reads_as_none_saved() {
        let lost = secret_store::android_read_error("secretGet", "secret key missing");
        assert_eq!(readable_sign_in("login:chat.example", Err(lost)), Ok(None));
        let other = secret_store::android_read_error("secretGet", "secret did not open");
        assert!(readable_sign_in("login:chat.example", Err(other)).is_err());
        let blob = Ok(Some("{}".to_string()));
        assert_eq!(readable_sign_in("login:chat.example", blob.clone()), blob);
    }

    #[test]
    fn pending_messages_whose_key_is_gone_read_as_none_and_are_discarded() {
        let account = "pending:abc";
        let lost = secret_store::android_read_error("secretGet", "secret key missing");
        assert_eq!(
            readable_pending_messages(account, Err(lost)),
            Ok((None, true))
        );
        let mismatch = secret_store::android_read_error("secretGet", "secret key mismatch");
        assert_eq!(
            readable_pending_messages(account, Err(mismatch)),
            Ok((None, true))
        );
        let other = secret_store::android_read_error("secretGet", "secret did not open");
        assert!(readable_pending_messages(account, Err(other)).is_err());
        assert!(readable_pending_messages(account, Err("keychain locked".into())).is_err());
        assert_eq!(
            readable_pending_messages(account, Ok(None)),
            Ok((None, false))
        );
        assert_eq!(
            readable_pending_messages(account, Ok(Some("[]".into()))),
            Ok((Some("[]".into()), false))
        );
    }

    #[test]
    fn a_credential_whose_key_is_gone_is_saved_over_but_no_other_failure_is() {
        let lost = secret_store::android_read_error("secretGet", "secret key mismatch");
        assert_eq!(
            existing_password("login:chat.example", Some("anna"), Err(lost)),
            Ok(None)
        );
        let err = existing_password(
            "login:chat.example",
            Some("anna"),
            Err("keychain locked".into()),
        )
        .expect_err("a store that may pass must not be written over");
        assert!(err.contains("unreadable credential"), "{err}");
        let other = secret_store::android_read_error("secretGet", "secret did not open");
        assert!(existing_password("login:chat.example", Some("anna"), Err(other)).is_err());
        let err = existing_password(
            "login:chat.example",
            Some("anna"),
            Ok(Some("not json".into())),
        )
        .expect_err("an unparseable credential must not be written over");
        assert!(err.contains("unparseable credential"), "{err}");
        assert_eq!(
            existing_password("login:chat.example", Some("anna"), Ok(None)),
            Ok(None)
        );
    }

    #[test]
    fn a_password_is_carried_forward_only_for_its_own_account() {
        let read = |only_for: Option<&str>| {
            let blob = r#"{"username":"Anna","token":"t","password":"pw"}"#;
            existing_password("login:chat.example", only_for, Ok(Some(blob.into())))
        };
        assert_eq!(read(Some("anna")), Ok(Some("pw".to_string())));
        assert_eq!(read(Some("bob")), Ok(None));
        assert_eq!(read(None), Ok(Some("pw".to_string())), "a rename");
    }
}
