//! Android update install. The updater plugin checks and downloads with the
//! same endpoint, TLS pin and signing key as the desktop app, but it cannot
//! install on Android. The verified APK goes to the cache `updates/` folder and
//! Android's package installer opens on it. An app installed outside a store
//! cannot skip that prompt: the user confirms with Install, and Android keeps
//! the app's data. The APK stays cached for a Retry (`apk_cache.rs`).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::plugin::{Builder, PluginApi, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};

use super::apk_cache::{self, CachedApk, UPDATES_DIR, UPDATE_APK};
use super::{
    build_updater, updater_public_key, verify_apk_artifact, DownloadProgress, InstallGuard,
    ANDROID_UPDATE_TARGET, UPDATE_IN_PROGRESS,
};
use crate::text;

struct ApkInstaller(PluginHandle<Wry>);

/// Registers `ApkInstallerPlugin.kt`, the Kotlin half that opens the installer.
/// On start it drops an APK the running version has made useless (the update
/// went in), so it does not sit in the app's cache until the next release.
pub(crate) fn init() -> TauriPlugin<Wry> {
    Builder::new("owncord-apk-installer")
        .setup(|app, api: PluginApi<Wry, ()>| {
            if let Ok(dir) = updates_dir(app) {
                apk_cache::prune_on_start(&dir, &app.package_info().version);
            }
            let handle = api.register_android_plugin("com.owncord.client", "ApkInstallerPlugin")?;
            app.manage(ApkInstaller(handle));
            Ok(())
        })
        .build()
}

fn updates_dir<R: Runtime, M: Manager<R>>(app: &M) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("download/install failed: {e}"))?
        .join(UPDATES_DIR))
}

/// A check found `offered` (or nothing): drop an APK cached for anything else.
/// Left alone while an install runs, which may be about to open it.
pub(super) fn forget_cached_apk_unless(app: &AppHandle, offered: Option<&str>) {
    if UPDATE_IN_PROGRESS.load(Ordering::SeqCst) {
        return;
    }
    if let Ok(dir) = updates_dir(app) {
        apk_cache::forget_unless(&dir, offered);
    }
}

/// Android's half of `build_updater`: ask for the APK by its whole target, and
/// give the plugin an executable path, since it resolves an install folder
/// from one that Android never uses.
pub(super) fn configure(
    app: &AppHandle,
    builder: tauri_plugin_updater::UpdaterBuilder,
) -> Result<tauri_plugin_updater::UpdaterBuilder, String> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("failed to set up the updater: {e}"))?;
    Ok(builder
        .target(ANDROID_UPDATE_TARGET)
        .executable_path(cache.join(UPDATES_DIR).join(UPDATE_APK)))
}

#[derive(Serialize)]
struct InstallArgs {
    path: String,
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
enum InstallerStatus {
    InstallerOpened,
    PermissionNeeded,
    /// `checkInstallPermission` only: OwnCord may install apps.
    Allowed,
}

#[derive(Deserialize)]
struct InstallerResponse {
    status: InstallerStatus,
}

/// Ask before downloading whether OwnCord may install apps. When it may not,
/// the Kotlin side opens that settings page (once OwnCord is on screen) and
/// this returns `text::UPDATE_INSTALL_PERMISSION`, so nothing is downloaded
/// until the user has allowed it and tapped Retry.
async fn ensure_install_permission(installer: &ApkInstaller) -> Result<(), String> {
    let response: InstallerResponse = installer
        .0
        .run_mobile_plugin_async("checkInstallPermission", ())
        .await
        .map_err(|e| format!("download/install failed: {e}"))?;
    match response.status {
        InstallerStatus::Allowed => Ok(()),
        _ => Err(text::UPDATE_INSTALL_PERMISSION.into()),
    }
}

/// Download the offered APK (or reuse the one a previous attempt verified for
/// the same offer), check it, and open Android's installer on it. Returns once
/// the installer is showing; Android replaces the running app after the user
/// taps Install. The Kotlin side waits until OwnCord is on screen before it
/// opens the installer, so a download that ends in the background does not
/// claim a prompt nobody can see.
#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    server_url: String,
    expected_version: Option<String>,
) -> Result<(), String> {
    // Released when this returns: the user can cancel Android's prompt, and
    // the next tap must be able to start again.
    let _guard = InstallGuard::acquire(&UPDATE_IN_PROGRESS)?;
    let updater = build_updater(&app, &server_url)?.updater;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("update check failed: {e}"))?
        .ok_or_else(|| "no update available".to_string())?;
    super::check_announced(expected_version.as_deref(), &update.version)?;

    let installer = app.state::<ApkInstaller>();
    ensure_install_permission(&installer).await?;

    let dir = updates_dir(&app)?;
    let signature = update.signature.clone();
    let pubkey = updater_public_key(&app)?.to_owned();
    let cached = {
        let (dir, version, signature, pubkey) = (
            dir.clone(),
            update.version.clone(),
            signature.clone(),
            pubkey.clone(),
        );
        tauri::async_runtime::spawn_blocking(move || {
            apk_cache::reusable(&dir, &version, &signature, |bytes| {
                verify_apk_artifact(bytes, &signature, &pubkey)
            })
        })
        .await
        .map_err(|e| {
            log::warn!("[update] cache check task ended early: {e}");
            "download/install failed".to_string()
        })?
    };
    let path = match cached {
        Some(path) => {
            log::info!(
                "[update] reusing the verified APK for version {}",
                update.version
            );
            path
        }
        None => download_verified(&app, &update, dir, signature, pubkey).await?,
    };

    // The APK is ready; the installer opens next (at once, or when OwnCord is
    // back on screen).
    let _ = app.emit("update-installing", ());
    let response: InstallerResponse = installer
        .0
        .run_mobile_plugin_async(
            "installApk",
            InstallArgs {
                path: path.to_string_lossy().into_owned(),
            },
        )
        .await
        .map_err(|e| format!("download/install failed: {e}"))?;
    match response.status {
        InstallerStatus::InstallerOpened => {
            log::info!(
                "[update] Android installer opened for version {}",
                update.version
            );
            // Tells the webview not to relaunch: Android restarts the app
            // itself once the user taps Install.
            let _ = app.emit("update-installer-opened", ());
            Ok(())
        }
        InstallerStatus::PermissionNeeded | InstallerStatus::Allowed => {
            Err(text::UPDATE_INSTALL_PERMISSION.into())
        }
    }
}

/// Download the APK, verify it is the signed arm64 build, and cache it.
async fn download_verified(
    app: &AppHandle,
    update: &tauri_plugin_updater::Update,
    dir: PathBuf,
    signature: String,
    pubkey: String,
) -> Result<PathBuf, String> {
    let progress_app = app.clone();
    let mut received: u64 = 0;
    let bytes = update
        .download(
            move |chunk_len, total| {
                received += chunk_len as u64;
                let _ = progress_app.emit("update-progress", DownloadProgress { received, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("download/install failed: {e}"))?;
    let byte_len = bytes.len();
    let entry = CachedApk {
        version: update.version.clone(),
        signature: signature.clone(),
    };
    let path = tauri::async_runtime::spawn_blocking(move || {
        verify_apk_artifact(&bytes, &signature, &pubkey)
            .map_err(|e| format!("download/install failed: {e}"))?;
        apk_cache::store(&dir, &entry, &bytes)
    })
    .await
    .map_err(|e| {
        log::warn!("[update] verify/write task ended early: {e}");
        "download/install failed".to_string()
    })??;
    log::info!(
        "[update] APK verified and written ({} bytes) for version {}",
        byte_len,
        update.version
    );
    Ok(path)
}
