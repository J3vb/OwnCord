use owncord_parse::pins::{identity_pin_key, merge_identity_pin_slots, validate_identity_pin_args};
use serde_json::Value;

use crate::constants::{CERTS_STORE, IDENTITY_PINS_STORE, SETTINGS_STORE};

/// Maximum length for a settings key to prevent denial-of-service.
const MAX_SETTINGS_KEY_LEN: usize = 128;

/// Allowed key prefixes and exact keys for the settings store.
/// Keys must either match an exact entry or start with an allowed prefix.
const ALLOWED_SETTINGS_PREFIXES: &[&str] = &[
    "owncord:",    // owncord:profiles, owncord:settings:*, owncord:recent-emoji
    "userVolume_", // per-user volume: userVolume_{userId}
];

const ALLOWED_SETTINGS_EXACT: &[&str] = &["windowState"];

fn is_settings_key_allowed(key: &str) -> bool {
    if key.len() > MAX_SETTINGS_KEY_LEN || key.is_empty() {
        return false;
    }
    if ALLOWED_SETTINGS_EXACT.contains(&key) {
        return true;
    }
    ALLOWED_SETTINGS_PREFIXES
        .iter()
        .any(|prefix| key.starts_with(prefix))
}

// ---------------------------------------------------------------------------
// Settings commands
// ---------------------------------------------------------------------------
//
// Every command here is `#[tauri::command(async)]` (as in `credentials.rs`):
// a plain sync command runs on the main thread, and these touch the JSON
// stores — the first open reads the file and a save is a write,
// fsync and rename. None takes a window or webview handle, so none needs the
// main thread. `JsonStore` serializes its own writes behind a mutex.

#[tauri::command(async)]
pub fn get_settings(app: tauri::AppHandle) -> Result<Value, String> {
    let store = crate::json_store::open(&app, SETTINGS_STORE)
        .map_err(|e| format!("failed to open settings store: {e}"))?;

    let keys = store.keys();
    let mut map = serde_json::Map::new();
    for key in keys {
        if let Some(val) = store.get(&key) {
            map.insert(key, val);
        }
    }
    Ok(Value::Object(map))
}

/// Log a command failure Rust-side — so it lands in the retrievable log file —
/// and return the same message unchanged to the JS caller.
fn log_cmd_err(cmd: &str, msg: String) -> String {
    log::warn!("{cmd}: {msg}");
    msg
}

#[tauri::command(async)]
pub fn save_settings(app: tauri::AppHandle, key: String, value: Value) -> Result<(), String> {
    if !is_settings_key_allowed(&key) {
        return Err(format!("unknown settings key: {key}"));
    }

    let store = crate::json_store::open(&app, SETTINGS_STORE).map_err(|e| {
        log_cmd_err(
            "save_settings",
            format!("failed to open settings store: {e}"),
        )
    })?;

    store.set(&key, value);
    store
        .save()
        .map_err(|e| log_cmd_err("save_settings", format!("failed to persist settings: {e}")))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Certificate fingerprint commands
// ---------------------------------------------------------------------------

#[tauri::command(async)]
pub fn get_cert_fingerprint(app: tauri::AppHandle, host: String) -> Result<Option<String>, String> {
    read_cert_pin(&app, &host)
}

/// The pinned fingerprint for `host`, read under the normalized cert-store key
/// (the one `accept_cert_fingerprint` writes), so any spelling of the same
/// server finds its pin.
fn read_cert_pin<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    host: &str,
) -> Result<Option<String>, String> {
    if host.is_empty() {
        return Err("host must not be empty".into());
    }

    let store = crate::json_store::open(app, CERTS_STORE)
        .map_err(|e| format!("failed to open certs store: {e}"))?;

    let value = store.get(crate::tofu::cert_store_key(host)).and_then(|v| {
        if let Value::String(s) = v {
            Some(s)
        } else {
            None
        }
    });

    Ok(value)
}

// ---------------------------------------------------------------------------
// Voice E2EE identity-key pin commands (TOFU)
// ---------------------------------------------------------------------------
//
// Near-verbatim mirror of the cert-fingerprint commands above, but the store is
// keyed on `{host}:{userId}` and the value is a peer's base64 identity public
// key (opaque here — the JS side parses it) instead of a SHA-256 fingerprint.

fn find_matching_pin_keys(
    keys: impl IntoIterator<Item = String>,
    canonical_host: &str,
    user_id: &str,
    canonical_key: &str,
) -> Vec<String> {
    keys.into_iter()
        .filter(|k| {
            if k == canonical_key {
                return false;
            }
            let Some((stored_host, stored_user)) = k.rsplit_once(':') else {
                return false;
            };
            stored_user == user_id && crate::tofu::cert_store_key(stored_host) == canonical_host
        })
        .collect()
}

fn store_pin_in_store(
    store: &crate::json_store::JsonStore,
    host: &str,
    user_id: &str,
    pin: String,
) -> Result<(), String> {
    let canonical_host = crate::tofu::cert_store_key(host);
    let store_key = identity_pin_key(host, user_id);
    // Capture old state so a failed save restores all modified keys cleanly.
    let old_value = store.get(&store_key);
    let legacy_keys = find_matching_pin_keys(store.keys(), &canonical_host, user_id, &store_key);
    let old_legacy: Vec<(String, Option<Value>)> = legacy_keys
        .iter()
        .map(|k| (k.clone(), store.get(k)))
        .collect();

    store.set(&store_key, Value::String(pin));
    for k in &legacy_keys {
        let _ = store.delete(k);
    }
    if let Err(e) = store.save() {
        // Restore previous in-memory state so a failed save during a re-pin
        // doesn't silently drop the previously trusted identity key.
        match old_value {
            Some(v) => {
                store.set(&store_key, v);
            }
            None => {
                let _ = store.delete(&store_key);
            }
        }
        for (k, v) in old_legacy {
            if let Some(val) = v {
                store.set(&k, val);
            }
        }
        return Err(format!("failed to persist identity pin: {e}"));
    }
    Ok(())
}

fn read_pin_from_store(
    store: &crate::json_store::JsonStore,
    host: &str,
    user_id: &str,
) -> Option<String> {
    let canonical_key = identity_pin_key(host, user_id);
    // Every spelling of this host may hold keys, also when the canonical slot
    // already exists. The next write migrates the read value to the canonical
    // key and deletes the legacy ones, so the read is their union (canonical
    // first, then the raw spelling), within the per-peer key cap and the slot
    // length limit.
    let raw_legacy = format!("{host}:{user_id}");
    let canonical_host = crate::tofu::cert_store_key(host);
    let mut matches =
        find_matching_pin_keys(store.keys(), &canonical_host, user_id, &canonical_key);
    matches.sort();
    matches.retain(|k| *k != raw_legacy);
    if raw_legacy != canonical_key {
        matches.insert(0, raw_legacy);
    }
    matches.insert(0, canonical_key);
    let slots: Vec<String> = matches
        .iter()
        .filter_map(|k| match store.get(k) {
            Some(Value::String(s)) => Some(s),
            _ => None,
        })
        .collect();
    merge_identity_pin_slots(slots.iter().map(String::as_str))
}

#[tauri::command(async)]
pub fn store_identity_pin(
    app: tauri::AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    user_id: String,
    pin: String,
) -> Result<(), String> {
    // Never pre-session: peer pins are written during an authenticated voice
    // session. Only its host's pins may be written.
    session.ensure(&host, false)?;
    validate_identity_pin_args(&host, &user_id, &pin)?;

    let store = crate::json_store::open(&app, IDENTITY_PINS_STORE)
        .map_err(|e| format!("failed to open identity pins store: {e}"))?;

    store_pin_in_store(&store, &host, &user_id, pin)
}

#[tauri::command(async)]
pub fn get_identity_pin(
    app: tauri::AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    user_id: String,
) -> Result<Option<String>, String> {
    // Never pre-session, and only the active host's pins may be read
    // (mirrors store_identity_pin).
    session.ensure(&host, false)?;
    if host.is_empty() {
        return Err("host must not be empty".into());
    }
    if user_id.is_empty() {
        return Err("user_id must not be empty".into());
    }

    let store = crate::json_store::open(&app, IDENTITY_PINS_STORE)
        .map_err(|e| format!("failed to open identity pins store: {e}"))?;

    Ok(read_pin_from_store(&store, &host, &user_id))
}

// ---------------------------------------------------------------------------
// DevTools command
// ---------------------------------------------------------------------------

#[cfg(feature = "devtools")]
#[tauri::command]
pub fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cert_pin_written_under_one_host_form_is_read_under_another() {
        let app = tauri::test::mock_builder()
            .manage(crate::json_store::JsonStores::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let handle = app.handle();
        let fp = "aa:bb:cc:dd";
        // accept_cert_fingerprint writes under the normalized key.
        let store = crate::json_store::open(handle, CERTS_STORE).expect("store");
        store.set(
            crate::tofu::cert_store_key("Host.Example.COM:443"),
            Value::String(fp.into()),
        );

        for host in [
            "host.example.com",
            "Host.Example.COM:443",
            "HOST.example.com",
        ] {
            assert_eq!(read_cert_pin(handle, host).unwrap().as_deref(), Some(fp));
        }
        assert_eq!(read_cert_pin(handle, "other.example.com").unwrap(), None);
        assert!(read_cert_pin(handle, "").is_err());
    }

    #[test]
    fn allowed_key_owncord_prefix() {
        assert!(is_settings_key_allowed("owncord:profiles"));
        assert!(is_settings_key_allowed("owncord:settings:theme"));
        assert!(is_settings_key_allowed("owncord:recent-emoji"));
    }

    #[test]
    fn allowed_key_user_volume_prefix() {
        assert!(is_settings_key_allowed("userVolume_42"));
        assert!(is_settings_key_allowed("userVolume_0"));
    }

    #[test]
    fn allowed_key_exact_match() {
        assert!(is_settings_key_allowed("windowState"));
    }

    #[test]
    fn rejected_key_empty() {
        assert!(!is_settings_key_allowed(""));
    }

    #[test]
    fn rejected_key_too_long() {
        let long_key = "owncord:".to_owned() + &"x".repeat(MAX_SETTINGS_KEY_LEN);
        assert!(!is_settings_key_allowed(&long_key));
    }

    #[test]
    fn rejected_key_unknown_prefix() {
        assert!(!is_settings_key_allowed("unknown:key"));
        assert!(!is_settings_key_allowed("admin:secret"));
    }

    #[test]
    fn rejected_key_partial_prefix_match() {
        // "owncord" without colon should not match "owncord:" prefix
        assert!(!is_settings_key_allowed("owncordNOCOLON"));
    }

    #[test]
    fn identity_pin_key_combines_host_and_user() {
        assert_eq!(
            identity_pin_key("chat.example.com", "42"),
            "chat.example.com:42"
        );
        assert_eq!(
            identity_pin_key("192.168.1.10:8443", "u_7"),
            "192.168.1.10:8443:u_7"
        );
        assert_eq!(
            identity_pin_key("Chat.Example.COM:443", "42"),
            "chat.example.com:42"
        );
        assert_eq!(identity_pin_key("fd00::443", "42"), "fd00::443:42");
        assert_eq!(identity_pin_key("[fd00::443]:443", "42"), "fd00::443:42");
        assert_eq!(
            identity_pin_key("[fd00::443]:8443", "42"),
            "[fd00::443]:8443:42"
        );
    }

    #[test]
    fn identity_pin_migration_keeps_every_legacy_spellings_keys() {
        let dir = std::env::temp_dir().join(format!(
            "owncord_id_pin_union_test_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let path = dir.join("identity_pins.json");
        crate::json_store::write_atomic(
            &path,
            br#"{"Chat.Example.COM:443:42":"KA==_-KB==","CHAT.example.com:42":"KB==_KC==","chat.example.com:443:42":"KD=="}"#,
        )
        .expect("write seed");
        let store = crate::json_store::load(&path, true).expect("load store");

        // The read is the union of the three legacy spellings: KB stays flagged
        // unacknowledged because one spelling holds it so.
        let read = read_pin_from_store(&store, "chat.example.com", "42").expect("legacy pins");
        assert_eq!(read, "-KB==_KC==_KA==_KD==");

        // The webview appends a key to what it read and writes it back: no
        // legacy spelling's key is lost, and the legacy entries are gone.
        store_pin_in_store(&store, "chat.example.com", "42", format!("{read}_KE=="))
            .expect("store pin");
        assert_eq!(
            read_pin_from_store(&store, "chat.example.com", "42").as_deref(),
            Some("-KB==_KC==_KA==_KD==_KE==")
        );
        for legacy in [
            "Chat.Example.COM:443:42",
            "CHAT.example.com:42",
            "chat.example.com:443:42",
        ] {
            assert!(
                store.get(legacy).is_none(),
                "{legacy} survived the migration"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn identity_pin_read_merges_legacy_keys_next_to_the_canonical_slot() {
        let dir = std::env::temp_dir().join(format!(
            "owncord_id_pin_canon_union_test_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let path = dir.join("identity_pins.json");
        crate::json_store::write_atomic(
            &path,
            br#"{"chat.example.com:42":"KA==","chat.example.com:443:42":"KB=="}"#,
        )
        .expect("write seed");
        let store = crate::json_store::load(&path, true).expect("load store");

        let read = read_pin_from_store(&store, "chat.example.com", "42").expect("pins");
        assert_eq!(read, "KA==_KB==");

        store_pin_in_store(&store, "chat.example.com", "42", format!("{read}_KC=="))
            .expect("store pin");
        assert!(store.get("chat.example.com:443:42").is_none());
        assert_eq!(
            read_pin_from_store(&store, "chat.example.com:443", "42").as_deref(),
            Some("KA==_KB==_KC==")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn identity_pin_store_cross_spelling_and_legacy_migration() {
        let dir = std::env::temp_dir().join(format!(
            "owncord_id_pin_test_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let path = dir.join("identity_pins.json");
        crate::json_store::write_atomic(
            &path,
            br#"{"Chat.Example.COM:443:42":"K1==","fd00::443:9":"Kipv6==","[fd00::443]:8443:9":"Kport=="}"#,
        )
        .expect("write seed");

        let store = crate::json_store::load(&path, true).expect("load store");
        // Cross-spelling TOFU read finds legacy uppercase/:443 pin under canonical host.
        assert_eq!(
            read_pin_from_store(&store, "chat.example.com", "42").as_deref(),
            Some("K1==")
        );
        // Bare IPv6 ending in :443 matches "[fd00::443]:443", while :8443 stays isolated.
        assert_eq!(
            read_pin_from_store(&store, "[fd00::443]:443", "9").as_deref(),
            Some("Kipv6==")
        );
        assert_eq!(
            read_pin_from_store(&store, "[fd00::443]:8443", "9").as_deref(),
            Some("Kport==")
        );

        // Storing canonicalizes and deletes superseded legacy spelling without disturbing :8443.
        store_pin_in_store(&store, "chat.example.com", "42", "K1==_K2==".to_string())
            .expect("store pin");
        assert!(store.get("Chat.Example.COM:443:42").is_none());
        assert_eq!(
            store
                .get("chat.example.com:42")
                .and_then(|v| v.as_str().map(str::to_string))
                .as_deref(),
            Some("K1==_K2==")
        );
        assert_eq!(
            read_pin_from_store(&store, "CHAT.EXAMPLE.COM:443", "42").as_deref(),
            Some("K1==_K2==")
        );
        assert_eq!(
            read_pin_from_store(&store, "[fd00::443]:8443", "9").as_deref(),
            Some("Kport==")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
