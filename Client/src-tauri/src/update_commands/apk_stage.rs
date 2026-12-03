//! The decisions of the Android update install that need no Android: which
//! APK reaches the installer, and what the installer's answer means. Kept out
//! of `android.rs`, which only builds for Android, so the tests run anywhere.

use serde::Deserialize;
use std::path::{Path, PathBuf};

use super::apk_cache::{self, CachedApk};
use super::verify_apk_artifact;
use crate::text;

/// What `ApkInstallerPlugin.kt` resolves with, as `{"status": "..."}`.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum InstallerStatus {
    InstallerOpened,
    PermissionNeeded,
    /// `checkInstallPermission` only: OwnCord may install apps.
    Allowed,
}

#[derive(Deserialize)]
pub(super) struct InstallerResponse {
    pub(super) status: InstallerStatus,
}

/// The APK an earlier attempt cached for exactly this offer, when its bytes
/// still pass the same signature and target check as a fresh download.
/// Anything else in `dir` is removed and the caller downloads again.
pub(super) fn reuse_verified_apk(
    dir: &Path,
    version: &str,
    signature: &str,
    pubkey: &str,
) -> Option<PathBuf> {
    apk_cache::reusable(dir, version, signature, |bytes| {
        verify_apk_artifact(bytes, signature, pubkey)
    })
}

/// Cache downloaded bytes for the installer, but only once they verify as the
/// signed arm64 APK for `entry.signature`. Bytes that fail are never written.
pub(super) fn store_verified_apk(
    dir: &Path,
    entry: &CachedApk,
    bytes: &[u8],
    pubkey: &str,
) -> Result<PathBuf, String> {
    verify_apk_artifact(bytes, &entry.signature, pubkey)
        .map_err(|e| format!("download/install failed: {e}"))?;
    apk_cache::store(dir, entry, bytes)
}

/// The answer to `checkInstallPermission`: anything but `allowed` means the
/// settings page opened instead, and nothing may be downloaded yet.
pub(super) fn install_permission_result(status: InstallerStatus) -> Result<(), String> {
    match status {
        InstallerStatus::Allowed => Ok(()),
        _ => Err(text::UPDATE_INSTALL_PERMISSION.into()),
    }
}

/// The answer to `installApk`: only `installer_opened` means Android's
/// installer is showing; otherwise the permission page opened in its place.
pub(super) fn installer_opened_result(status: InstallerStatus) -> Result<(), String> {
    match status {
        InstallerStatus::InstallerOpened => Ok(()),
        InstallerStatus::PermissionNeeded | InstallerStatus::Allowed => {
            Err(text::UPDATE_INSTALL_PERMISSION.into())
        }
    }
}

#[cfg(test)]
#[path = "apk_stage_tests.rs"]
mod tests;
