use super::super::apk_cache::{UPDATES_DIR, UPDATE_APK};
use super::super::tests::{apk_fixtures, FIXTURE_PAYLOAD, FIXTURE_PUBKEY};
use super::*;

const NOT_THIS_MACHINE: &str = "signed update artifact is not built for this machine";

struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "owncord-apk-stage-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        Self(dir)
    }
    fn updates(&self) -> PathBuf {
        self.0.join(UPDATES_DIR)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The release key and the two signatures from `apk-fixtures.json`.
struct Signed {
    pubkey: String,
    apk: String,
    appimage: String,
}

fn signed() -> Signed {
    let fixtures = apk_fixtures();
    let field = |name: &str| fixtures[name].as_str().unwrap().to_owned();
    Signed {
        pubkey: field("pubkey"),
        apk: field("apk"),
        appimage: field("appimage"),
    }
}

fn entry(signature: &str) -> CachedApk {
    CachedApk {
        version: "99.0.0".into(),
        signature: signature.into(),
    }
}

#[test]
fn a_verified_download_is_cached_and_reused_on_retry() {
    let s = signed();
    let tmp = TempDir::new("store");
    let dir = tmp.updates();
    let path = store_verified_apk(&dir, &entry(&s.apk), FIXTURE_PAYLOAD, &s.pubkey).unwrap();
    assert_eq!(path, dir.join(UPDATE_APK));
    assert_eq!(std::fs::read(&path).unwrap(), FIXTURE_PAYLOAD);
    assert_eq!(
        reuse_verified_apk(&dir, "99.0.0", &s.apk, &s.pubkey),
        Some(path)
    );
}

#[test]
fn a_download_that_fails_verification_is_never_cached() {
    let s = signed();
    for (case, bytes, signature, pubkey, reason) in [
        (
            "built for another machine",
            FIXTURE_PAYLOAD,
            s.appimage.as_str(),
            s.pubkey.as_str(),
            Some(NOT_THIS_MACHINE),
        ),
        (
            "bytes changed in transit",
            b"changed payload".as_slice(),
            s.apk.as_str(),
            s.pubkey.as_str(),
            None,
        ),
        (
            "signed by another key",
            FIXTURE_PAYLOAD,
            s.apk.as_str(),
            FIXTURE_PUBKEY,
            None,
        ),
    ] {
        let tmp = TempDir::new("refuse");
        let dir = tmp.updates();
        let err = store_verified_apk(&dir, &entry(signature), bytes, pubkey).unwrap_err();
        assert!(
            err.starts_with("download/install failed: "),
            "{case}: unexpected error {err:?}"
        );
        if let Some(reason) = reason {
            assert_eq!(err, format!("download/install failed: {reason}"), "{case}");
        }
        assert!(!dir.exists(), "{case}: refused bytes were written");
    }
}

#[test]
fn a_cached_apk_that_no_longer_verifies_is_dropped_not_reused() {
    let s = signed();
    // Each case caches bytes under a marker that matches the offer, the
    // way only a damaged or planted file could, and checks them against
    // the real signature on retry.
    for (case, bytes, signature, pubkey) in [
        (
            "bytes changed on disk",
            b"changed payload".as_slice(),
            s.apk.as_str(),
            s.pubkey.as_str(),
        ),
        (
            "built for another machine",
            FIXTURE_PAYLOAD,
            s.appimage.as_str(),
            s.pubkey.as_str(),
        ),
        (
            "signed by another key",
            FIXTURE_PAYLOAD,
            s.apk.as_str(),
            FIXTURE_PUBKEY,
        ),
    ] {
        let tmp = TempDir::new("stale");
        let dir = tmp.updates();
        apk_cache::store(&dir, &entry(signature), bytes).unwrap();
        assert_eq!(
            reuse_verified_apk(&dir, "99.0.0", signature, pubkey),
            None,
            "{case}"
        );
        assert!(!dir.exists(), "{case}: unverified APK left in the cache");
    }
}

#[test]
fn installer_status_strings_match_the_kotlin_plugin() {
    for (raw, status) in [
        ("installer_opened", InstallerStatus::InstallerOpened),
        ("permission_needed", InstallerStatus::PermissionNeeded),
        ("allowed", InstallerStatus::Allowed),
    ] {
        let json = format!(r#"{{"status":"{raw}"}}"#);
        let response: InstallerResponse = serde_json::from_str(&json).unwrap();
        assert_eq!(response.status, status, "{raw}");
    }
    for raw in ["InstallerOpened", "opened", ""] {
        let json = format!(r#"{{"status":"{raw}"}}"#);
        assert!(
            serde_json::from_str::<InstallerResponse>(&json).is_err(),
            "{raw:?} must not parse"
        );
    }
}

#[test]
fn only_an_opened_installer_counts_as_installing() {
    assert_eq!(
        installer_opened_result(InstallerStatus::InstallerOpened),
        Ok(())
    );
    for status in [InstallerStatus::PermissionNeeded, InstallerStatus::Allowed] {
        assert_eq!(
            installer_opened_result(status),
            Err(text::UPDATE_INSTALL_PERMISSION.to_string())
        );
    }
}

#[test]
fn only_an_allowed_permission_lets_the_download_start() {
    assert_eq!(install_permission_result(InstallerStatus::Allowed), Ok(()));
    for status in [
        InstallerStatus::PermissionNeeded,
        InstallerStatus::InstallerOpened,
    ] {
        assert_eq!(
            install_permission_result(status),
            Err(text::UPDATE_INSTALL_PERMISSION.to_string())
        );
    }
}
