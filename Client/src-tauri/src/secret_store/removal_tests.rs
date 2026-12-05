//! A removal or replacement the OS store refused stays in force on later
//! runs, once the store answers again.

use super::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;

/// Both stores in memory, with an OS store that can be made to refuse every
/// call (a dismissed unlock prompt, a closed wallet).
#[derive(Default)]
struct Rig {
    keyring: RefCell<HashMap<String, String>>,
    fallback: RefCell<HashMap<String, String>>,
    refuses: Cell<bool>,
    declined: Cell<bool>,
    fallback_fails: Cell<bool>,
    keyring_calls: Cell<usize>,
}

impl Rig {
    fn with_keyring(account: &str, secret: &str) -> Self {
        let rig = Rig::default();
        rig.keyring
            .borrow_mut()
            .insert(account.to_string(), secret.to_string());
        rig
    }

    fn refuse(&self) -> bool {
        self.keyring_calls.set(self.keyring_calls.get() + 1);
        if self.refuses.get() {
            self.declined.set(true);
        }
        self.refuses.get()
    }

    fn kr_set(&self, account: &str, secret: &str) -> Result<(), String> {
        if self.refuse() {
            return Err("prompt dismissed".to_string());
        }
        self.declined.set(false);
        self.keyring
            .borrow_mut()
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn kr_get(&self, account: &str) -> Result<Option<String>, ReadFailure> {
        if self.refuse() {
            return Err(ReadFailure {
                message: "prompt dismissed".to_string(),
                no_store: false,
            });
        }
        let value = self.keyring.borrow().get(account).cloned();
        if value.is_some() {
            self.declined.set(false);
        }
        Ok(value)
    }

    fn kr_delete(&self, account: &str) -> Result<(), String> {
        if self.refuse() {
            return Err("delete failed: prompt dismissed".to_string());
        }
        self.keyring.borrow_mut().remove(account);
        Ok(())
    }

    fn fb_set(&self, account: &str, secret: &str) -> Result<(), String> {
        if self.fallback_fails.get() {
            return Err("disk full".to_string());
        }
        self.fallback
            .borrow_mut()
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn fb_get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.fallback.borrow().get(account).cloned())
    }

    fn fb_clear(&self, account: &str) -> Result<(), String> {
        if self.fallback_fails.get() {
            return Err("disk full".to_string());
        }
        self.fallback.borrow_mut().remove(account);
        Ok(())
    }

    fn set(&self, account: &str, secret: &str) -> Result<Backend, String> {
        set_with(
            account,
            secret,
            || self.declined.get(),
            |a, s| self.kr_set(a, s),
            |a| self.kr_get(a).map_err(|f| f.message),
            |a| self.kr_delete(a),
            |a, s| self.fb_set(a, s),
            |a| self.fb_clear(a),
        )
    }

    fn get(&self, account: &str) -> Result<Option<String>, String> {
        get_routed(
            account,
            |a| self.kr_get(a),
            |a| self.fb_get(a),
            |mark| {
                parked::settle(
                    account,
                    mark,
                    self.declined.get(),
                    |a| self.kr_delete(a),
                    |a| self.fb_clear(a),
                    |a, s| self.fb_set(a, s),
                )
            },
        )
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        delete_routed(
            account,
            self.declined.get(),
            |a| self.kr_delete(a),
            |a| self.fb_clear(a),
            |a, s| self.fb_set(a, s),
        )
    }
}

const SIGN_IN: &str = "chat.example:8443";
const IDENTITY: &str = "identity:chat.example:8443";

#[test]
fn a_removal_the_keyring_refused_holds_once_it_answers_again() {
    for account in [SIGN_IN, IDENTITY] {
        let rig = Rig::with_keyring(account, "old");
        rig.refuses.set(true);
        assert!(
            rig.delete(account).is_err(),
            "{account}: reported unfinished while the keyring holds its copy"
        );
        assert_eq!(
            rig.fallback.borrow().get(account).map(String::as_str),
            Some(parked::removal(account)),
            "{account}: the removal is recorded"
        );
        assert_eq!(rig.get(account), Ok(None), "{account}: removed in this run");

        // A later run: the keyring is open again and still holds the old copy.
        rig.refuses.set(false);
        rig.declined.set(false);
        assert_eq!(
            rig.get(account),
            Ok(None),
            "{account}: the old copy must not return"
        );
        assert!(
            !rig.keyring.borrow().contains_key(account),
            "{account}: the answering keyring's old copy is removed"
        );
        assert!(
            rig.fallback.borrow().is_empty(),
            "{account}: nothing is left once both stores agree"
        );
        assert_eq!(rig.get(account), Ok(None));
    }
}

#[test]
fn a_secret_replaced_while_the_keyring_refused_stays_replaced() {
    for account in [SIGN_IN, IDENTITY] {
        let rig = Rig::with_keyring(account, "old");
        rig.refuses.set(true);
        assert_eq!(rig.set(account, "new"), Ok(FALLBACK_BACKEND));
        assert_eq!(rig.get(account), Ok(Some("new".to_string())));

        rig.refuses.set(false);
        rig.declined.set(false);
        assert_eq!(
            rig.get(account),
            Ok(Some("new".to_string())),
            "{account}: the older keyring copy must not win once it answers"
        );
        assert!(!rig.keyring.borrow().contains_key(account));
        assert_eq!(rig.get(account), Ok(Some("new".to_string())));
    }
}

#[test]
fn a_keyring_write_after_a_refused_removal_is_read_back() {
    let rig = Rig::with_keyring(SIGN_IN, "old");
    rig.refuses.set(true);
    assert!(rig.delete(SIGN_IN).is_err());
    rig.refuses.set(false);
    rig.declined.set(false);
    assert_eq!(rig.set(SIGN_IN, "fresh"), Ok(Backend::Keyring));
    assert!(rig.fallback.borrow().is_empty());
    assert_eq!(rig.get(SIGN_IN), Ok(Some("fresh".to_string())));
}

#[test]
fn a_recorded_removal_does_not_ask_a_keyring_that_refused_this_run() {
    let rig = Rig::with_keyring(SIGN_IN, "old");
    rig.refuses.set(true);
    assert!(rig.delete(SIGN_IN).is_err());
    let calls = rig.keyring_calls.get();
    assert_eq!(rig.get(SIGN_IN), Ok(None));
    assert_eq!(
        rig.keyring_calls.get(),
        calls,
        "no second unlock prompt in the run that was refused"
    );
}

#[test]
fn a_refused_removal_that_cannot_be_recorded_is_reported_and_clears_the_fallback() {
    let rig = Rig::with_keyring(SIGN_IN, "old");
    rig.fallback
        .borrow_mut()
        .insert(SIGN_IN.to_string(), "parked".to_string());
    rig.refuses.set(true);
    // The fallback write fails, then its removal works again.
    rig.fallback_fails.set(true);
    let result = delete_with(
        SIGN_IN,
        |a| rig.kr_delete(a),
        |a| {
            rig.fallback_fails.set(false);
            rig.fb_clear(a)
        },
        |a, s| rig.fb_set(a, s),
    );
    assert!(
        result.is_err(),
        "the caller learns the removal did not finish"
    );
    assert!(rig.fallback.borrow().is_empty());
}

impl Rig {
    fn sweep(&self) -> bool {
        let accounts: Vec<String> = self.fallback.borrow().keys().cloned().collect();
        parked::sweep(
            &accounts,
            || self.declined.get(),
            |a| self.fb_get(a),
            |a| self.kr_delete(a),
            |a| self.fb_clear(a),
            |a, s| self.fb_set(a, s),
        )
    }
}

#[test]
fn a_removal_never_read_again_is_settled_once_the_keyring_answers() {
    // A removed server's sign-in: nothing reads it again.
    let rig = Rig::with_keyring(SIGN_IN, "old");
    rig.keyring
        .borrow_mut()
        .insert(IDENTITY.to_string(), "key".to_string());
    rig.fallback
        .borrow_mut()
        .insert("other.example".to_string(), "plain".to_string());
    rig.refuses.set(true);
    assert!(rig.delete(SIGN_IN).is_err());
    assert!(!rig.sweep(), "a store that refuses stops the sweep");
    assert!(rig.keyring.borrow().contains_key(SIGN_IN));

    rig.refuses.set(false);
    rig.declined.set(false);
    assert!(rig.sweep());
    assert!(!rig.keyring.borrow().contains_key(SIGN_IN));
    assert!(!rig.fallback.borrow().contains_key(SIGN_IN));
    assert_eq!(
        rig.keyring.borrow().get(IDENTITY).map(String::as_str),
        Some("key"),
        "an account without a mark is left alone"
    );
    assert_eq!(
        rig.fallback
            .borrow()
            .get("other.example")
            .map(String::as_str),
        Some("plain")
    );
}

#[test]
fn an_unreadable_fallback_entry_does_not_let_the_keyring_copy_through() {
    let rig = Rig::with_keyring(SIGN_IN, "old");
    let result = get_routed(
        SIGN_IN,
        |a| rig.kr_get(a),
        |_| Err("did not open".to_string()),
        |_| panic!("nothing to settle"),
    );
    assert_eq!(result, Err("did not open".to_string()));
}

#[test]
fn a_marked_fallback_copy_that_cannot_be_removed_after_a_keyring_write_is_overwritten() {
    for (marked, fallback_ok) in [(true, true), (true, false), (false, false)] {
        let written = RefCell::new(None);
        let result = set_checked(
            SIGN_IN,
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
            |_| marked,
        );
        match (marked, fallback_ok) {
            (true, true) => {
                assert_eq!(result, Ok(Backend::Keyring));
                assert_eq!(written.into_inner().as_deref(), Some("newest"));
            }
            (true, false) => assert!(result.is_err(), "a mark left in place is reported"),
            _ => {
                assert_eq!(
                    result,
                    Ok(Backend::Keyring),
                    "an unmarked copy is only logged"
                );
                assert_eq!(written.into_inner(), None);
            }
        }
    }
}

#[test]
fn a_mark_whose_removal_fails_to_reach_disk_is_still_replaced() {
    // The fallback file's removal drops the entry from memory, then its
    // write to disk fails: the mark is still on disk for the next run.
    let disk = RefCell::new(HashMap::from([(
        SIGN_IN.to_string(),
        parked::removal(SIGN_IN).to_string(),
    )]));
    let cache = RefCell::new(disk.borrow().clone());
    let result = set_checked(
        SIGN_IN,
        "newest",
        || false,
        |_, _| Ok(()),
        |_| Ok(Some("newest".to_string())),
        |_| panic!("round-tripped"),
        |a, s| {
            cache.borrow_mut().insert(a.to_string(), s.to_string());
            disk.borrow_mut().insert(a.to_string(), s.to_string());
            Ok(())
        },
        |a| {
            cache.borrow_mut().remove(a);
            Err("disk full".to_string())
        },
        |a| {
            cache
                .borrow()
                .get(a)
                .is_some_and(|raw| parked::parse(a, raw).is_some())
        },
    );
    let on_disk = disk.borrow().get(SIGN_IN).cloned();
    assert!(
        result.is_err() || on_disk.as_deref() == Some("newest"),
        "a mark left on disk would undo this write on the next run: {result:?}, {on_disk:?}"
    );
}
