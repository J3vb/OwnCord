use super::*;

/// [`set_checked`] for a fallback file whose entries carry no mark.
#[allow(clippy::too_many_arguments)]
pub(super) fn set_with(
    account: &str,
    secret: &str,
    declined: impl Fn() -> bool,
    keyring_set: impl Fn(&str, &str) -> Result<(), String>,
    keyring_get: impl Fn(&str) -> Result<Option<String>, String>,
    keyring_delete: impl Fn(&str) -> Result<(), String>,
    fallback_set: impl Fn(&str, &str) -> Result<(), String>,
    fallback_clear: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Backend, String> {
    set_checked(
        account,
        secret,
        declined,
        keyring_set,
        keyring_get,
        keyring_delete,
        fallback_set,
        fallback_clear,
        |_| false,
    )
}

// -- set_with: finding "a failed keyring write must not leave a stale entry" --

#[test]
fn set_with_deletes_any_stale_keyring_entry_when_the_write_fails() {
    // The bug: a write failure with an older secret already sitting in
    // the keyring from a prior successful write must not leave that
    // stale entry in place — get() reads the keyring first, so it would
    // shadow the fresh secret parked in the fallback below forever.
    use std::cell::Cell;
    let delete_called = Cell::new(false);
    let result = set_with(
        "acct",
        "new-secret",
        || false,
        |_, _| Err("write failed".to_string()),
        |_| panic!("keyring_get must not run after a failed write"),
        |_| {
            delete_called.set(true);
            Ok(())
        },
        |_, _| Ok(()),
        |_| Ok(()),
    );
    assert_eq!(result, Ok(FALLBACK_BACKEND));
    assert!(
        delete_called.get(),
        "a failed keyring write must delete any stale prior entry before falling back"
    );
}

#[test]
fn set_with_keeps_the_stale_keyring_entry_when_the_write_and_fallback_both_fail() {
    // The bug: a failed keyring write must not delete the existing
    // keyring entry before the fallback write it is handing off to has
    // actually committed. If the fallback write also fails, deleting
    // first destroys the only good copy of the secret and the caller
    // (e.g. save_identity_key) gets an Err with nothing left anywhere —
    // the next get() then returns Ok(None), indistinguishable from
    // first login.
    use std::cell::Cell;
    let delete_called = Cell::new(false);
    let result = set_with(
        "acct",
        "new-secret",
        || false,
        |_, _| Err("write failed".to_string()),
        |_| panic!("keyring_get must not run after a failed write"),
        |_| {
            delete_called.set(true);
            Ok(())
        },
        |_, _| Err("fallback failed too".to_string()),
        |_| Ok(()),
    );
    assert!(result.is_err());
    assert!(
        !delete_called.get(),
        "a failed keyring write must not delete the existing entry until the fallback \
         write has actually committed a replacement copy"
    );
}

#[test]
fn set_with_keeps_the_mismatched_keyring_entry_when_the_fallback_also_fails() {
    // The bug: a mismatched read-back must not delete the existing
    // keyring entry before the fallback write it is handing off to has
    // actually committed — same ordering invariant as the write-failure
    // arm's mirror test above. If the fallback write also fails,
    // deleting first destroys the only good copy of the secret.
    use std::cell::Cell;
    let delete_called = Cell::new(false);
    let result = set_with(
        "acct",
        "mine",
        || false,
        |_, _| Ok(()),
        |_| Ok(Some("someone-elses-secret".to_string())),
        |_| {
            delete_called.set(true);
            Ok(())
        },
        |_, _| Err("fallback failed too".to_string()),
        |_| Ok(()),
    );
    assert!(result.is_err());
    assert!(
        !delete_called.get(),
        "a mismatched read-back must not delete the existing entry until the fallback \
         write has actually committed a replacement copy"
    );
}

#[test]
fn set_with_returns_keyring_backend_when_the_write_round_trips() {
    use std::cell::Cell;
    let cleared = Cell::new(false);
    let result = set_with(
        "acct",
        "secret",
        || false,
        |_, s| {
            assert_eq!(s, "secret");
            Ok(())
        },
        |_| Ok(Some("secret".to_string())),
        |_| panic!("must not delete a keyring entry that round-tripped"),
        |_, _| panic!("must not touch the fallback on a successful round trip"),
        |_| {
            cleared.set(true);
            Ok(())
        },
    );
    assert_eq!(result, Ok(Backend::Keyring));
    assert!(
        cleared.get(),
        "a recovered machine must clear any stale fallback copy"
    );
}

#[test]
fn set_with_purges_the_keyring_entry_when_the_read_back_returns_a_different_secret() {
    // The bug: get() reads the keyring first, so a foreign value left in
    // place would shadow the fallback copy written below — handing the
    // caller an identity key whose public half was never published.
    use std::cell::Cell;
    let deleted = Cell::new(false);
    let fallback_written = Cell::new(false);
    let result = set_with(
        "acct",
        "mine",
        || false,
        |_, _| Ok(()),
        |_| Ok(Some("someone-elses-secret".to_string())),
        |_| {
            deleted.set(true);
            Ok(())
        },
        |_, s| {
            assert_eq!(s, "mine");
            fallback_written.set(true);
            Ok(())
        },
        |_| panic!("must not clear the fallback copy it just wrote"),
    );
    assert_eq!(result, Ok(FALLBACK_BACKEND));
    assert!(
        deleted.get(),
        "a mismatched keyring entry must be purged, not left to shadow the fallback"
    );
    assert!(
        fallback_written.get(),
        "the secret must still land in the fallback"
    );
}

#[test]
fn set_with_falls_back_when_the_read_back_reports_no_entry() {
    // The shipped keyring-mock defect: set_password returns Ok(()) and the
    // very next get_password returns nothing. A write that does not read
    // back is not a write.
    use std::cell::Cell;
    let fallback_written = Cell::new(false);
    let result = set_with(
        "acct",
        "secret",
        || false,
        |_, _| Ok(()),
        |_| Ok(None),
        |_| panic!("nothing round-tripped, so there is no entry to delete"),
        |_, s| {
            assert_eq!(s, "secret");
            fallback_written.set(true);
            Ok(())
        },
        |_| panic!("must not clear the fallback copy it just wrote"),
    );
    assert_eq!(result, Ok(FALLBACK_BACKEND));
    assert!(
        fallback_written.get(),
        "a write that does not read back must land in the fallback"
    );
}
