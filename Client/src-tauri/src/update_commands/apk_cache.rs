//! The verified update APK, kept in the cache `updates/` folder between
//! attempts. A Retry after the user granted the install permission, or after
//! backing out of Android's Install prompt, opens the installer on the file
//! already there instead of downloading it again. A marker next to it names
//! the version and signature it was verified against; the bytes are checked
//! against that signature again before they are reused.
//!
//! The folder is emptied when a different offer replaces it and on the first
//! start of a version at or past the cached one (the update went in).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Shared with `res/xml/file_paths.xml` and `ApkInstallerPlugin.kt`, which
/// open only files in this folder.
pub(crate) const UPDATES_DIR: &str = "updates";
pub(crate) const UPDATE_APK: &str = "owncord-update.apk";
const MARKER: &str = "owncord-update.json";

/// What the cached APK was verified as.
#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub(crate) struct CachedApk {
    pub(crate) version: String,
    pub(crate) signature: String,
}

fn read_marker(dir: &Path) -> Option<CachedApk> {
    let raw = std::fs::read(dir.join(MARKER)).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// Empty the folder. A folder that is already gone is not an error.
pub(crate) fn clear(dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("download/install failed: {e}")),
    }
}

/// The cached APK for exactly this offer, when its bytes still pass `verify`
/// (the signature check the download itself goes through). Anything else in
/// the folder is for another offer, or damaged, and is removed.
pub(crate) fn reusable<V>(dir: &Path, version: &str, signature: &str, verify: V) -> Option<PathBuf>
where
    V: FnOnce(&[u8]) -> Result<(), String>,
{
    let wanted = CachedApk {
        version: version.to_owned(),
        signature: signature.to_owned(),
    };
    let path = dir.join(UPDATE_APK);
    let found = read_marker(dir)
        .filter(|marker| *marker == wanted)
        .and_then(|_| std::fs::read(&path).ok())
        .filter(|bytes| verify(bytes).is_ok());
    if found.is_some() {
        return Some(path);
    }
    if let Err(e) = clear(dir) {
        log::warn!("[update] could not empty the update cache: {e}");
    }
    None
}

/// Replace whatever an earlier attempt left with this verified APK. The APK
/// is written before its marker, each through `write_atomic` (a temporary file
/// renamed into place), so the installer never sees a half-written APK and a
/// marker only ever names a complete one.
pub(crate) fn store(dir: &Path, cached: &CachedApk, bytes: &[u8]) -> Result<PathBuf, String> {
    clear(dir)?;
    let path = dir.join(UPDATE_APK);
    crate::json_store::write_atomic(&path, bytes)
        .map_err(|e| format!("download/install failed: {e}"))?;
    let marker = serde_json::to_vec(cached).map_err(|e| format!("download/install failed: {e}"))?;
    crate::json_store::write_atomic(&dir.join(MARKER), &marker)
        .map_err(|e| format!("download/install failed: {e}"))?;
    Ok(path)
}

/// Whether a cached APK can no longer be installed over `running`: none is
/// named, its version is unreadable, or it is not newer (the update went in,
/// or the user installed something newer another way).
pub(crate) fn is_stale(cached: Option<&CachedApk>, running: &semver::Version) -> bool {
    match cached.map(|c| semver::Version::parse(&c.version)) {
        Some(Ok(version)) => version <= *running,
        _ => true,
    }
}

/// Startup: drop an APK the running version has made useless.
pub(crate) fn prune_on_start(dir: &Path, running: &semver::Version) {
    if !dir.exists() || !is_stale(read_marker(dir).as_ref(), running) {
        return;
    }
    match clear(dir) {
        Ok(()) => log::info!("[update] removed the cached update APK"),
        Err(e) => log::warn!("[update] could not empty the update cache: {e}"),
    }
}

/// A newer check offered `offered` (or nothing): an APK cached for any other
/// version is not what Retry would install, so it goes.
pub(crate) fn forget_unless(dir: &Path, offered: Option<&str>) {
    if !dir.exists() {
        return;
    }
    let keep = matches!(
        (read_marker(dir), offered),
        (Some(cached), Some(version)) if cached.version == version
    );
    if keep {
        return;
    }
    if let Err(e) = clear(dir) {
        log::warn!("[update] could not empty the update cache: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "owncord-apk-cache-{name}-{}-{:?}",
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

    fn cached(version: &str) -> CachedApk {
        CachedApk {
            version: version.into(),
            signature: "sig".into(),
        }
    }

    fn ok(_: &[u8]) -> Result<(), String> {
        Ok(())
    }

    #[test]
    fn retry_reuses_the_apk_verified_for_the_same_offer() {
        let tmp = TempDir::new("reuse");
        let dir = tmp.updates();
        let stored = store(&dir, &cached("2.0.0"), b"apk").unwrap();
        let mut seen = Vec::new();
        let reused = reusable(&dir, "2.0.0", "sig", |bytes| {
            seen.extend_from_slice(bytes);
            Ok(())
        });
        assert_eq!(reused, Some(stored));
        assert_eq!(seen, b"apk", "the cached bytes are verified again");
    }

    #[test]
    fn another_offer_or_failed_check_downloads_again_and_empties_the_cache() {
        for (version, signature, verdict) in [
            ("2.0.1", "sig", Ok(())),
            ("2.0.0", "other", Ok(())),
            ("2.0.0", "sig", Err("tampered".to_string())),
        ] {
            let tmp = TempDir::new("mismatch");
            let dir = tmp.updates();
            store(&dir, &cached("2.0.0"), b"apk").unwrap();
            assert_eq!(reusable(&dir, version, signature, |_| verdict), None);
            assert!(
                !dir.exists(),
                "{version}/{signature}: stale APK left behind"
            );
        }
    }

    #[test]
    fn an_apk_without_its_marker_is_never_reused() {
        let tmp = TempDir::new("nomarker");
        let dir = tmp.updates();
        crate::json_store::write_atomic(&dir.join(UPDATE_APK), b"apk").unwrap();
        assert_eq!(reusable(&dir, "2.0.0", "sig", ok), None);
        assert!(!dir.exists());
    }

    #[test]
    fn store_replaces_the_previous_offer() {
        let tmp = TempDir::new("replace");
        let dir = tmp.updates();
        store(&dir, &cached("2.0.0"), b"old").unwrap();
        store(&dir, &cached("2.1.0"), b"new").unwrap();
        assert_eq!(std::fs::read(dir.join(UPDATE_APK)).unwrap(), b"new");
        assert_eq!(read_marker(&dir), Some(cached("2.1.0")));
    }

    #[test]
    fn startup_keeps_only_an_apk_newer_than_the_running_version() {
        let running = semver::Version::parse("2.0.0").unwrap();
        assert!(is_stale(None, &running));
        assert!(
            is_stale(Some(&cached("2.0.0")), &running),
            "the update went in"
        );
        assert!(is_stale(Some(&cached("1.9.0")), &running));
        assert!(is_stale(Some(&cached("not a version")), &running));
        assert!(!is_stale(Some(&cached("2.0.1")), &running));

        let tmp = TempDir::new("prune");
        let dir = tmp.updates();
        store(&dir, &cached("2.0.0"), b"apk").unwrap();
        prune_on_start(&dir, &running);
        assert!(!dir.exists());

        store(&dir, &cached("2.1.0"), b"apk").unwrap();
        prune_on_start(&dir, &running);
        assert!(
            dir.join(UPDATE_APK).exists(),
            "a pending newer update stays"
        );
    }

    #[test]
    fn a_newer_offer_drops_the_apk_cached_for_the_old_one() {
        let tmp = TempDir::new("forget");
        let dir = tmp.updates();
        store(&dir, &cached("2.0.0"), b"apk").unwrap();
        forget_unless(&dir, Some("2.0.0"));
        assert!(dir.exists(), "the same offer keeps its APK");
        forget_unless(&dir, Some("2.1.0"));
        assert!(!dir.exists());

        store(&dir, &cached("2.0.0"), b"apk").unwrap();
        forget_unless(&dir, None);
        assert!(!dir.exists(), "no offer at all: nothing to retry");
    }
}
