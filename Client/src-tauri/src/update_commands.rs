use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Emitter;
use tauri_plugin_updater::UpdaterExt;

use crate::tofu::{cert_store_key, load_stored_fingerprint, HostScopedVerifier};

#[cfg(target_os = "android")]
pub(crate) mod android;
#[cfg(any(test, target_os = "android"))]
mod apk_cache;
#[cfg(desktop)]
mod handoff;

const UPDATE_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPDATE_READ_TIMEOUT: Duration = Duration::from_secs(30);

// The native operation outlives a webview notifier and server switches. Keep
// its ownership here so a remount (or another invoke) cannot start a second
// installer against the same executable.
static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

// Set once the download is done and `install()` is about to be called. The
// app's pre-exit step (`handoff.rs`) hides the window and the tray icon but
// keeps the single-instance lock, so while `ShellExecuteW` waits for the
// installer a new launch (shortcut click, owncord:// link, autostart) is
// handed to this process instead of starting a second copy. The
// single-instance callback must then not restore the old window: that puts the
// old UI back for the whole gap. A failed launch clears the flag and brings the
// window and tray back itself.
#[cfg(desktop)]
static INSTALLER_LAUNCHING: AtomicBool = AtomicBool::new(false);

/// True while `install()` runs (on Windows, until the process exits). Read by the
/// single-instance callback (`lib.rs`) to ignore forwarded launches.
#[cfg(desktop)]
pub(crate) fn installer_launching() -> bool {
    INSTALLER_LAUNCHING.load(Ordering::SeqCst)
}

/// True for the whole download+install operation; logged by the single-instance
/// callback so a report shows whether a forwarded launch landed mid-update.
#[cfg(desktop)]
pub(crate) fn update_in_progress() -> bool {
    UPDATE_IN_PROGRESS.load(Ordering::SeqCst)
}

pub(crate) struct InstallGuard<'a> {
    active: &'a AtomicBool,
    installed: bool,
}

impl<'a> InstallGuard<'a> {
    pub(crate) fn acquire(active: &'a AtomicBool) -> Result<Self, String> {
        active
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| "an update is already in progress or waiting for restart".to_string())?;
        Ok(Self {
            active,
            installed: false,
        })
    }

    #[cfg(desktop)]
    pub(crate) fn installed(mut self) {
        // Linux returns after replacing the AppImage, before the frontend
        // relaunches. Its running version is still old in that interval, so
        // retain ownership until process exit even if relaunch fails.
        self.installed = true;
    }
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        if !self.installed {
            // Every error and dropped/cancelled future can be retried.
            self.active.store(false, Ordering::Release);
        }
    }
}

#[derive(Serialize)]
pub struct UpdateCheckResult {
    pub available: bool,
    pub version: Option<String>,
    pub body: Option<String>,
    /// True when this install kind cannot update itself at all, so
    /// `available: false` must not be read as "you are up to date".
    pub manual_upgrade: bool,
    /// Set with `manual_upgrade` on a .deb install that is ready to update
    /// itself: the server gave no offer (an older server, one withholding the
    /// release, or a release with no .deb), which is not proof this install
    /// cannot be updated. The banner words it neutrally.
    pub unconfirmed: bool,
}

/// Download progress, emitted to the webview as `update-progress` so the banner
/// can show a percentage/bytes instead of looking hung. `total` is None until
/// the server sends a Content-Length.
#[derive(Clone, Serialize)]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

/// Extract the host (with port if non-443) from an https:// URL for cert store lookup.
fn extract_host_for_cert_store(server_url: &str) -> Result<String, String> {
    let parsed =
        url::Url::parse(server_url).map_err(|e| format!("failed to parse server URL: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "server URL has no host".to_string())?;
    let port = parsed.port().unwrap_or(443);
    let raw = if port == 443 {
        host.to_string()
    } else {
        format!("{host}:{port}")
    };
    Ok(cert_store_key(&raw))
}

/// Build a rustls ClientConfig for the updater. When a TOFU fingerprint is
/// stored, the pin is enforced for the OwnCord server's host ONLY — the same
/// HTTP client also downloads the installer from GitHub, whose certificate
/// must pass normal web-PKI validation instead (a client-wide pin would
/// reject it and every install would fail).
fn build_tls_config(
    app: &AppHandle,
    server_url: &str,
) -> Result<Option<rustls::ClientConfig>, String> {
    let store_key = extract_host_for_cert_store(server_url)?;
    let fingerprint = load_stored_fingerprint(app, &store_key)?;
    match fingerprint {
        Some(fp) => {
            let parsed = url::Url::parse(server_url)
                .map_err(|e| format!("failed to parse server URL: {e}"))?;
            let host = parsed
                .host_str()
                .ok_or_else(|| "server URL has no host".to_string())?;
            let verifier = HostScopedVerifier::new(host.to_string(), fp)?;
            let config = rustls::ClientConfig::builder()
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(verifier))
                .with_no_client_auth();
            Ok(Some(config))
        }
        None => {
            // No TOFU fingerprint stored — use system TLS (works for CA-signed certs).
            Ok(None)
        }
    }
}

/// The release suffix of the Android APK, and the updater target that names it
/// (`Server/updater/assets.go` clientAssetSuffixByTarget). Android has no
/// target or bundle type the updater plugin knows, so the app sets the whole
/// target itself and the endpoint carries it as one segment.
#[cfg(any(test, target_os = "android"))]
const ANDROID_APK_SUFFIX: &str = "_arm64.apk";
#[cfg(target_os = "android")]
const ANDROID_UPDATE_TARGET: &str = "android-aarch64-apk";

#[cfg(not(target_os = "android"))]
const ENDPOINT_TARGET: &str = "{{target}}-{{arch}}-{{bundle_type}}";
#[cfg(target_os = "android")]
const ENDPOINT_TARGET: &str = "{{target}}";

/// Tauri updater endpoint on the given server. `{{target}}-{{arch}}-{{bundle_type}}`
/// (expanded by the updater plugin to e.g. "windows-x86_64-nsis") must match
/// the `{os}-{arch}-{installer}` key the plugin looks up FIRST in the response
/// `platforms` map — the server echoes this path segment back as that key.
/// The bundle type matters: a deb-installed client must not be handed the
/// AppImage archive, or its install step rejects every update.
///
/// `deb_opt_in` adds `?deb_install=pkexec`, which a .deb install that can run
/// its root helper sends so the server offers the .deb (and answers 200 even
/// when the client is current). Every other client omits it and keeps the 204
/// the server gives a .deb target by default.
fn build_update_endpoint(server_url: &str, current_version: &str, deb_opt_in: bool) -> String {
    let query = if deb_opt_in {
        "?deb_install=pkexec"
    } else {
        ""
    };
    format!(
        "{}/api/v1/client-update/{}/{}{}",
        server_url.trim_end_matches('/'),
        ENDPOINT_TARGET,
        current_version,
        query,
    )
}

/// An updater plus what one check learned beyond its result.
struct BuiltUpdater {
    updater: tauri_plugin_updater::Updater,
    /// Whether this is a .deb install that can run its root helper, so the
    /// request opted in to being offered the .deb.
    deb_ready: bool,
    /// Set by the version comparator when the server sent a release at all,
    /// even one this client is already at or past.
    answered: Arc<AtomicBool>,
    /// The pre-exit step the Windows installer launch runs, kept so a failed
    /// launch can bring the window and tray back.
    #[cfg(desktop)]
    handoff: Arc<handoff::Handoff<handoff::LiveUi>>,
}

/// Record in `answered` that the server sent a release, and otherwise decide
/// exactly as the plugin's default comparator does: only a newer version is an
/// update. The plugin resolves the platform entry before it compares versions,
/// so reaching the comparator means the server answered with a release.
fn track_offers(
    builder: tauri_plugin_updater::UpdaterBuilder,
    answered: &Arc<AtomicBool>,
) -> tauri_plugin_updater::UpdaterBuilder {
    let seen = Arc::clone(answered);
    builder.version_comparator(move |current, release| {
        seen.store(true, Ordering::SeqCst);
        release.version > current
    })
}

/// Whether this install is a .deb that can update itself in the app.
fn deb_install_ready(bundle: Option<&BundleType>) -> bool {
    #[cfg(target_os = "linux")]
    {
        matches!(bundle, Some(BundleType::Deb)) && crate::deb_install::ready()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = bundle;
        false
    }
}

/// Build an updater wired to the given OwnCord server: dynamic endpoint plus
/// host-scoped TOFU TLS. Shared by check and install so the two paths can
/// never diverge on endpoint format or trust configuration.
fn build_updater(app: &AppHandle, server_url: &str) -> Result<BuiltUpdater, String> {
    validate_server_url(server_url)?;

    let current_version = app
        .config()
        .version
        .clone()
        .unwrap_or_else(|| "0.0.0".to_string());

    let deb_ready = deb_install_ready(bundle_type().as_ref());
    let endpoint = build_update_endpoint(server_url, &current_version, deb_ready);
    let url: url::Url = endpoint
        .parse()
        .map_err(|e: url::ParseError| format!("bad endpoint URL: {e}"))?;

    // Use TOFU-pinned certificate for self-signed servers, or system certs
    // for CA-signed servers. Never blindly accept invalid certs.
    let tls_config = build_tls_config(app, server_url)?;
    let answered = Arc::new(AtomicBool::new(false));
    let builder = app
        .updater_builder()
        .pubkey(updater_public_key(app)?)
        .endpoints(vec![url])
        .map_err(|e| format!("failed to set endpoints: {e}"))?;
    #[cfg(target_os = "android")]
    let builder = android::configure(app, builder)?;
    // Replaces the plugin's default pre-exit step, which also releases the
    // single-instance lock and drops the tray icon (handoff.rs).
    #[cfg(desktop)]
    let handoff = Arc::new(handoff::Handoff::new(handoff::LiveUi(app.clone())));
    #[cfg(desktop)]
    let builder = {
        let step = Arc::clone(&handoff);
        builder.on_before_exit(move || step.before_launch())
    };
    let updater = track_offers(builder, &answered)
        .configure_client(move |client| {
            // This callback applies to both metadata checks and downloads.
            // UpdaterBuilder::timeout only bounds checks through updater 2.13;
            // its returned Update has no timeout. Bound idle reads instead
            // of total download time so slow, progressing downloads finish.
            let client = client
                .connect_timeout(UPDATE_CONNECT_TIMEOUT)
                .read_timeout(UPDATE_READ_TIMEOUT);
            match &tls_config {
                Some(config) => client.use_preconfigured_tls(config.clone()),
                None => client,
            }
        })
        .build()
        .map_err(|e| format!("failed to build updater: {e}"))?;
    Ok(BuiltUpdater {
        updater,
        deb_ready,
        answered,
        #[cfg(desktop)]
        handoff,
    })
}

/// Use one configured trust anchor for the plugin and the artifact-name check.
fn updater_public_key(app: &AppHandle) -> Result<&str, String> {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "updater public key is not configured".to_string())
}

/// Validate that a server URL is safe for the updater to connect to.
fn validate_server_url(server_url: &str) -> Result<(), String> {
    let trimmed = server_url.trim_end_matches('/');
    if !trimmed.starts_with("https://") {
        return Err("server_url must use https:// scheme".into());
    }
    // Reject URLs with userinfo (e.g. "https://evil@host")
    if let Ok(parsed) = url::Url::parse(trimmed) {
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("server_url must not contain userinfo".into());
        }
    }
    Ok(())
}

/// Whether an install packaged this way cannot update itself from an OwnCord
/// server, so `available: false` must not be read as "you are up to date".
///
/// The release publishes signed updater artifacts for the appimage and nsis
/// targets, and for the .deb on request (`?deb_install=pkexec`, sent only when
/// `deb_ready`: pkexec and the root helper are present). Otherwise the server
/// answers 204 (`Server/updater/assets.go`, `TestClientUpdate_DebTargetNoContent`),
/// which for a .deb or .rpm client is indistinguishable from an up-to-date one.
/// `bundle_type()` is the type the bundler patched into this binary, i.e. how
/// it was packaged, which is what decides whether any updater artifact exists
/// for it. An unpatched or tarball binary reports no type and stays silent
/// rather than guessing.
///
/// A ready .deb install is the one case that can tell the two apart: the server
/// answers it with a release (200) even when it is current, so `answered`
/// means "the server can serve me, and there is nothing newer". Without that
/// answer (an older server, one withholding the release, a release with no
/// .deb) the old rule stands: no claim of being up to date.
fn manual_upgrade_for(bundle: Option<&BundleType>, deb_ready: bool, answered: bool) -> bool {
    match bundle {
        Some(BundleType::Rpm) => true,
        Some(BundleType::Deb) => !(deb_ready && answered),
        _ => false,
    }
}

/// A ready .deb install the server gave no answer to. `manual_upgrade` is true
/// for it too, but the cause is unknown (see `UpdateCheckResult::unconfirmed`).
fn upgrade_unconfirmed(bundle: Option<&BundleType>, deb_ready: bool, answered: bool) -> bool {
    matches!(bundle, Some(BundleType::Deb)) && deb_ready && !answered
}

/// Whether the artifact a release offers is built for the given machine target
/// (`{os}-{arch}` in the updater plugin's spelling, e.g. `windows-x86_64`).
///
/// Used for both the offered URL and the authenticated artifact name. The URL
/// check is a preflight filter; the signed name is checked again after download
/// and before installation. Names without an OS and architecture fail closed.
fn artifact_matches_target(download_url: &str, machine_target: &str) -> bool {
    let Some((machine_os, machine_arch)) = machine_target.split_once('-') else {
        return false;
    };

    let filename = download_url
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split(['?', '#'])
        .next()
        .unwrap_or("");

    let tokens: Vec<String> = filename
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();

    let mut seen_arch: Option<&'static str> = None;
    let mut seen_os: Option<&'static str> = None;
    for (index, token) in tokens.iter().enumerate() {
        if seen_arch.is_none() {
            let is_x86_64 =
                token == "x86" && tokens.get(index + 1).map(String::as_str) == Some("64");
            seen_arch = plugin_arch(if is_x86_64 { "x86_64" } else { token });
        }
        if seen_os.is_none() {
            seen_os = plugin_os(token);
        }
    }

    match (seen_arch, seen_os) {
        (Some(arch), Some(os)) => arch == machine_arch && os == machine_os,
        _ => false,
    }
}

/// Wrap `artifact_matches_target` for the running machine.
fn artifact_matches_this_machine(download_url: &str) -> bool {
    tauri_plugin_updater::target().is_none_or(|t| artifact_matches_target(download_url, &t))
}

/// Map a file-name token to the updater plugin's architecture spelling.
fn plugin_arch(token: &str) -> Option<&'static str> {
    match token {
        "x86_64" | "x64" | "amd64" => Some("x86_64"),
        "aarch64" | "arm64" => Some("aarch64"),
        "i686" | "i386" | "ia32" | "x86" => Some("i686"),
        "armv7" | "arm" => Some("armv7"),
        "riscv64" => Some("riscv64"),
        _ => None,
    }
}

/// Map a file-name token to the updater plugin's OS spelling. Bare `app` is
/// deliberately absent: it appears in product names and `appimage` is handled
/// separately, so mapping it would misread unrelated names.
fn plugin_os(token: &str) -> Option<&'static str> {
    match token {
        "windows" | "win" | "nsis" | "msi" | "exe" => Some("windows"),
        "linux" | "appimage" | "deb" | "rpm" => Some("linux"),
        "darwin" | "macos" | "dmg" => Some("darwin"),
        _ => None,
    }
}

/// Check for a client update using the given server URL to build the endpoint
/// dynamically. This is required because OwnCord is self-hosted and the
/// server address varies per user.
#[tauri::command]
pub async fn check_client_update(
    app: AppHandle,
    server_url: String,
) -> Result<UpdateCheckResult, String> {
    let built = build_updater(&app, &server_url)?;

    let update = built
        .updater
        .check()
        .await
        .map_err(|e| format!("update check failed: {e}"))?;
    // An APK kept for a Retry of another offer (or of none) is no longer
    // what an install would open.
    #[cfg(target_os = "android")]
    android::forget_cached_apk_unless(&app, update.as_ref().map(|u| u.version.as_str()));

    match update {
        Some(u) if artifact_matches_this_machine(u.download_url.as_str()) => {
            Ok(UpdateCheckResult {
                available: true,
                version: Some(u.version.clone()),
                body: Some(u.body.clone().unwrap_or_default()),
                manual_upgrade: false,
                unconfirmed: false,
            })
        }
        // An offered file built for another OS or processor is not an update
        // this machine can take, so it must not raise the banner. The install
        // path refuses it too; this keeps the two commands from disagreeing.
        Some(u) => {
            log::warn!(
                "[update] ignoring version {}: offered artifact is not for this machine",
                u.version
            );
            Ok(UpdateCheckResult {
                available: false,
                version: None,
                body: None,
                manual_upgrade: false,
                unconfirmed: false,
            })
        }
        None => {
            let bundle = bundle_type();
            let answered = built.answered.load(Ordering::SeqCst);
            Ok(UpdateCheckResult {
                available: false,
                version: None,
                body: None,
                manual_upgrade: manual_upgrade_for(bundle.as_ref(), built.deb_ready, answered),
                unconfirmed: upgrade_unconfirmed(bundle.as_ref(), built.deb_ready, answered),
            })
        }
    }
}

/// Whether a signed artifact name is one bare file name. Tauri's signer writes
/// the artifact's `file_name()`, which keeps spaces and punctuation (an NSIS
/// artifact is named after `productName` verbatim, e.g. `OwnCord E2E_...`), so
/// this rejects only what would make the field ambiguous — a directory, URL or
/// control character — not every non-alphanumeric byte.
fn is_bare_artifact_name(name: &str) -> bool {
    !name.is_empty()
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '?' | '#'))
}

/// The artifact name the signature authenticates. The plugin exposes the
/// encoded signature, but not its verified trusted comment, so use its verifier
/// and trust anchor again, including the global signature.
fn signed_artifact_name(bytes: &[u8], signature: &str, pubkey: &str) -> Result<String, String> {
    let decode = |encoded: &str| -> Result<String, String> {
        let decoded = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
        String::from_utf8(decoded).map_err(|e| e.to_string())
    };
    let key = minisign_verify::PublicKey::decode(&decode(pubkey)?).map_err(|e| e.to_string())?;
    let signature =
        minisign_verify::Signature::decode(&decode(signature)?).map_err(|e| e.to_string())?;
    key.verify(bytes, &signature, true)
        .map_err(|e| e.to_string())?;

    let mut files = signature
        .trusted_comment()
        .split('\t')
        .filter_map(|field| field.strip_prefix("file:"));
    let filename = files
        .next()
        .ok_or_else(|| "signed update has no artifact name".to_string())?;
    // A file field is a single basename, never a URL or path. Reject ambiguous
    // fields instead of reinterpreting them with the URL preflight parser.
    if files.next().is_some() || !is_bare_artifact_name(filename) {
        return Err("signed update has an invalid artifact name".into());
    }
    Ok(filename.to_string())
}

/// Authenticate the signed name before interpreting its target.
#[cfg(desktop)]
fn verify_artifact_target(
    bytes: &[u8],
    signature: &str,
    pubkey: &str,
    target: &str,
    bundle: &BundleType,
) -> Result<(), String> {
    let filename = signed_artifact_name(bytes, signature, pubkey)?;
    let lower = filename.to_ascii_lowercase();
    let matches_bundle = match bundle {
        BundleType::AppImage => lower.ends_with(".appimage.tar.gz"),
        BundleType::Nsis => lower.ends_with(".nsis.zip") || lower.ends_with("-setup.exe"),
        // The .deb is signed by release.yml and installed by the root helper
        // (deb_install.rs), never by the plugin.
        BundleType::Deb => lower.ends_with(".deb"),
        // OwnCord publishes no updater artifact for any other bundle.
        _ => false,
    };
    if !matches_bundle || !artifact_matches_target(&filename, target) {
        return Err("signed update artifact is not built for this machine".into());
    }
    Ok(())
}

/// The Android twin of `verify_artifact_target`: only the signed arm64 APK may
/// reach the package installer.
#[cfg(any(test, target_os = "android"))]
fn verify_apk_artifact(bytes: &[u8], signature: &str, pubkey: &str) -> Result<(), String> {
    let filename = signed_artifact_name(bytes, signature, pubkey)?;
    if !filename.to_ascii_lowercase().ends_with(ANDROID_APK_SUFFIX) {
        return Err("signed update artifact is not built for this machine".into());
    }
    Ok(())
}

/// Keep the plugin's signature/version checks before the authenticated target
/// check, and return bytes to the installer only after both checks succeed.
#[cfg(desktop)]
async fn download_for_target<C: FnMut(usize, Option<u64>)>(
    update: &tauri_plugin_updater::Update,
    pubkey: &str,
    target: &str,
    bundle: &BundleType,
    on_chunk: C,
) -> Result<Vec<u8>, String> {
    let bytes = update
        .download(on_chunk, || {})
        .await
        .map_err(|e| format!("download/install failed: {e}"))?;
    verify_artifact_target(&bytes, &update.signature, pubkey, target, bundle)
        .map_err(|e| format!("download/install failed: {e}"))?;
    Ok(bytes)
}

/// Refuse an offer the user was not shown: a release published between the
/// banner's check and the click would otherwise install without its notes.
/// No announced version (an older webview) accepts any offer.
pub(crate) fn check_announced(announced: Option<&str>, offered: &str) -> Result<(), String> {
    if announced.is_none_or(|announced| announced == offered) {
        return Ok(());
    }
    log::warn!(
        "[update] refusing version {offered}: the banner announced {}",
        announced.unwrap_or_default()
    );
    Err(crate::text::UPDATE_VERSION_CHANGED.into())
}

/// Download and install a pending update. Windows exits through its installer;
/// on Linux/macOS the frontend must call `relaunch()` after this completes.
/// Android has its own command (`android::download_and_install_update`).
#[cfg(desktop)]
#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    server_url: String,
    expected_version: Option<String>,
) -> Result<(), String> {
    let install_guard = InstallGuard::acquire(&UPDATE_IN_PROGRESS)?;
    let BuiltUpdater {
        updater, handoff, ..
    } = build_updater(&app, &server_url)?;

    let update = updater
        .check()
        .await
        .map_err(|e| format!("update check failed: {e}"))?;

    match update {
        Some(u) if artifact_matches_this_machine(u.download_url.as_str()) => {
            check_announced(expected_version.as_deref(), &u.version)?;
            // Accumulate downloaded bytes and emit progress to the webview.
            // A failed emit must never abort the install, hence `let _ =`.
            let progress_app = app.clone();
            let mut received: u64 = 0;
            let target = tauri_plugin_updater::target()
                .ok_or_else(|| "download/install failed: unknown machine target".to_string())?;
            let bundle = bundle_type()
                .ok_or_else(|| "download/install failed: unknown bundle type".to_string())?;
            let bytes = download_for_target(
                &u,
                updater_public_key(&app)?,
                &target,
                &bundle,
                move |chunk_len, total| {
                    received += chunk_len as u64;
                    let _ =
                        progress_app.emit("update-progress", DownloadProgress { received, total });
                },
            )
            .await?;
            log::info!(
                "[update] download finished ({} bytes) for version {}",
                bytes.len(),
                u.version
            );

            // A .deb is installed by the root helper through pkexec, in a task
            // that owns the guard until pkexec returns. It sets no
            // INSTALLER_LAUNCHING: that flag covers the Windows ShellExecuteW
            // gap, and a password prompt can stay open for minutes.
            #[cfg(target_os = "linux")]
            if matches!(bundle, BundleType::Deb) {
                use tauri::Manager;
                let cache_dir = app
                    .path()
                    .app_cache_dir()
                    .map_err(|e| format!("download/install failed: {e}"))?;
                return crate::deb_install::install_deb_with(
                    install_guard,
                    crate::deb_install::PkexecRunner,
                    crate::deb_install::LiveHooks::new(app.clone()),
                    cache_dir,
                    bytes,
                )
                .await;
            }

            // The split from `download_and_install` exists for this point: from
            // here the old process may still be alive (the pre-exit step hides
            // the window and tray, then the plugin blocks in ShellExecuteW on
            // Windows) while any forwarded launch would otherwise restore the
            // old UI. Set the flag and install.
            INSTALLER_LAUNCHING.store(true, Ordering::SeqCst);
            log::info!(
                "[update] installer launching for version {} (old window will ignore forwarded launches)",
                u.version
            );
            #[cfg(any(target_os = "linux", windows))]
            crate::exit_watch::note_update_handoff();
            // A successful Windows install exits the process and never returns.
            // Any return (an error, or Linux/macOS success awaiting the
            // frontend relaunch) leaves this process serving the user, so clear
            // the flag or every later forwarded launch is swallowed until restart.
            // The restart copies this process's argv; make it show its window.
            #[cfg(desktop)]
            crate::window_prefs::set_show_next_launch(&app, true);
            let installed = u.install(&bytes);
            INSTALLER_LAUNCHING.store(false, Ordering::SeqCst);
            #[cfg(desktop)]
            if installed.is_err() {
                // An installer that did not start leaves this process running:
                // its window and tray come back, and no restart follows.
                handoff.launch_failed();
                crate::window_prefs::set_show_next_launch(&app, false);
            }
            installed.map_err(|e| format!("download/install failed: {e}"))?;
            install_guard.installed();
            Ok(())
        }
        // Refuse a signed artifact built for another OS or processor: its
        // signature is valid, but installing it replaces this install with a
        // binary that cannot start.
        Some(u) => Err(format!(
            "update refused: version {} is not built for this machine",
            u.version
        )),
        None => Err("no update available".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_install_refuses_a_version_the_banner_did_not_show() {
        assert_eq!(check_announced(Some("2.9.0"), "2.9.0"), Ok(()));
        assert_eq!(
            check_announced(Some("2.9.0"), "2.9.1"),
            Err(crate::text::UPDATE_VERSION_CHANGED.to_string())
        );
        // An older webview sends no version: keep its behaviour.
        assert_eq!(check_announced(None, "2.9.1"), Ok(()));
    }

    #[test]
    fn install_guard_allows_only_one_concurrent_installer() {
        use std::sync::{atomic::AtomicUsize, Barrier};

        let active = AtomicBool::new(false);
        let winners = AtomicUsize::new(0);
        let started = Barrier::new(8);
        let attempted = Barrier::new(8);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    started.wait();
                    let guard = InstallGuard::acquire(&active).ok();
                    if guard.is_some() {
                        winners.fetch_add(1, Ordering::Relaxed);
                    }
                    // Keep the winner alive until every contender tried.
                    attempted.wait();
                    drop(guard);
                });
            }
        });

        assert_eq!(winners.load(Ordering::Relaxed), 1);
        assert!(InstallGuard::acquire(&active).is_ok());
    }

    #[test]
    fn failed_install_releases_guard_for_retry() {
        let active = AtomicBool::new(false);
        let attempt = || -> Result<(), String> {
            let _guard = InstallGuard::acquire(&active)?;
            Err("download failed".into())
        };

        assert_eq!(attempt(), Err("download failed".into()));
        assert!(InstallGuard::acquire(&active).is_ok());
    }

    #[tokio::test]
    async fn cancelled_install_releases_guard_for_retry() {
        let active = Arc::new(AtomicBool::new(false));
        let task_active = Arc::clone(&active);
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let _guard = InstallGuard::acquire(&task_active).expect("first install");
            started_tx.send(()).expect("signal acquired guard");
            std::future::pending::<()>().await;
        });

        started_rx.await.expect("install started");
        assert!(InstallGuard::acquire(&active).is_err());
        task.abort();
        assert!(task
            .await
            .expect_err("task should be cancelled")
            .is_cancelled());
        assert!(InstallGuard::acquire(&active).is_ok());
    }

    #[test]
    fn installed_update_remains_guarded_until_restart() {
        let active = AtomicBool::new(false);
        let guard = InstallGuard::acquire(&active).expect("first install");

        guard.installed();

        assert!(InstallGuard::acquire(&active).is_err());
    }

    #[test]
    fn endpoint_includes_target_arch_and_bundle_type_variables() {
        // "{{target}}-{{arch}}-{{bundle_type}}" (e.g. "windows-x86_64-nsis")
        // must match the "{os}-{arch}-{installer}" key the updater plugin
        // looks up first in the response platforms map — the server echoes
        // this path segment back as that key.
        assert_eq!(
            build_update_endpoint("https://chat.example.com/", "1.2.3", false),
            "https://chat.example.com/api/v1/client-update/{{target}}-{{arch}}-{{bundle_type}}/1.2.3"
        );
    }

    #[test]
    fn endpoint_keeps_non_default_port() {
        assert_eq!(
            build_update_endpoint("https://chat.example.com:8443", "0.0.0", false),
            "https://chat.example.com:8443/api/v1/client-update/{{target}}-{{arch}}-{{bundle_type}}/0.0.0"
        );
    }

    #[test]
    fn endpoint_adds_the_deb_opt_in_only_when_asked() {
        let plain = build_update_endpoint("https://chat.example.com", "1.2.3", false);
        let opted = build_update_endpoint("https://chat.example.com", "1.2.3", true);
        assert!(!plain.contains('?'));
        assert_eq!(opted, format!("{plain}?deb_install=pkexec"));
        // The templated path survives URL parsing with the query attached.
        let parsed: url::Url = opted.parse().expect("opted-in endpoint parses");
        assert_eq!(parsed.query(), Some("deb_install=pkexec"));
    }

    #[test]
    fn package_installs_report_they_cannot_self_update() {
        // Without the root helper (deb_ready = false) a deb or rpm gets no
        // updater artifact: "the server has no update for you" rather than
        // "you are current".
        for answered in [false, true] {
            assert!(manual_upgrade_for(Some(&BundleType::Deb), false, answered));
            assert!(manual_upgrade_for(Some(&BundleType::Rpm), false, answered));
        }

        // Everything else — including the two targets the release does
        // publish — must stay quiet, or the banner becomes noise on every
        // install that has simply nothing new to fetch.
        for bundle in [
            Some(BundleType::AppImage),
            Some(BundleType::Nsis),
            Some(BundleType::Msi),
            Some(BundleType::App),
            None,
        ] {
            assert!(
                !manual_upgrade_for(bundle.as_ref(), false, false),
                "{bundle:?} must not ask for a manual upgrade"
            );
        }
    }

    #[test]
    fn ready_deb_is_manual_only_when_the_server_did_not_answer() {
        let deb = Some(&BundleType::Deb);
        // The server sent a release (even one this client already has): the
        // install can update itself and is current.
        assert!(!manual_upgrade_for(deb, true, true));
        assert!(!upgrade_unconfirmed(deb, true, true));
        // No answer (an older server, an epoch withhold, a release with no
        // .deb): keep the banner, worded as "not confirmed" rather than
        // "cannot update itself".
        assert!(manual_upgrade_for(deb, true, false));
        assert!(upgrade_unconfirmed(deb, true, false));
        // Not ready: today's behaviour, and not "unconfirmed" (it never asked).
        assert!(manual_upgrade_for(deb, false, false));
        assert!(!upgrade_unconfirmed(deb, false, false));
        // An rpm never opts in, and nothing else is ever unconfirmed.
        assert!(manual_upgrade_for(Some(&BundleType::Rpm), true, true));
        for bundle in [Some(&BundleType::Rpm), Some(&BundleType::AppImage), None] {
            assert!(!upgrade_unconfirmed(bundle, true, false));
        }
    }

    #[test]
    fn validate_server_url_rejects_unsafe_urls() {
        // build_updater() calls this first, so it is the only guard before the
        // updater downloads and runs an installer from this host.
        let scheme = "server_url must use https:// scheme";
        let userinfo = "server_url must not contain userinfo";
        for (url, want_err) in [
            ("http://chat.example.com", scheme),
            ("ftp://chat.example.com", scheme),
            ("chat.example.com", scheme),
            // Case-sensitive on purpose: anything not literally https:// is out.
            ("HTTPS://chat.example.com", scheme),
            ("https://evil@chat.example.com", userinfo),
            ("https://user:pass@chat.example.com", userinfo),
            ("https://:pass@chat.example.com", userinfo),
        ] {
            assert_eq!(
                validate_server_url(url),
                Err(want_err.to_string()),
                "expected {url} to be rejected"
            );
        }
    }

    // One payload signed three times by an ephemeral test key with
    // `tauri signer sign`: without `--app-version` (the shape of every release
    // signed before the CLI recorded one), with `--app-version 2.0.0`, and with
    // `--app-version 99.0.0`. The private key was discarded.
    const FIXTURE_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEE2RDY3NzVFQkQyNjI4NTgKUldSWUtDYTlYbmZXcHQ2WHJqUXpkNXNMUWdVbFVDM1FiOXhLK2lNUlVwWUsvSm8yQTJzWGF6UHkK";
    const FIXTURE_PAYLOAD: &[u8] = b"owncord update fixture\n";
    const SIG_UNVERSIONED: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSWUtDYTlYbmZXcHZ0RGc4VG1JZkxrOW1xWG85QUczUmg4dlhaMzhlMnRKNVZZMlJnWUxCSVdaNmRuYU9EYnJjWHpTQ0VGdGlyTndhblNxRnVBb0w0Zy9BUVNBT1YzendRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwNzk1ODMxCWZpbGU6YTEKMVJ5YWR0aTlsZDRGa256bGNsS2hjZDg5VTROcys1eDh3a2hVUTRTRXV2bmZmb3VjQk9DU1BOUHY3VVArTkhUK0N2ZU14UnJ1Yjd6eFlXQUg5R24rQWc9PQo=";
    const SIG_V2_0_0: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSWUtDYTlYbmZXcHZnWHdubHBXKzFxSjVWdFpkdkw1enArZDR3NzA4UWRONlhLZXU5dzB3VUFCRklycitzSW1HNVZWcUZqNXRFTU5ETFdsdFZGazBJcFRQZkRiMGs1NkFjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwNzk1ODMxCWZpbGU6YTIJdmVyc2lvbjoyLjAuMAo2cHFWbzZlUFVLTW94NEJ1UlU5SDFIL1RRYnFLb3FleVdlVG5lSG92UFFEd01qcmdVb1FVTVk5S3ZzbXkzczUrTzhUdGNuUUxyZHlROEEreGY5bXNEUT09Cg==";
    const SIG_V99_0_0: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSWUtDYTlYbmZXcG4weWU1Y3JZNWxUbXBoYjVsMnhYV0ZBM3NhT2t2SytacU43c010M3o4M1pSSTBQOHBLenNZNFd5emh5RzlmNE0vcWRoKytmRXpvcVdFeUxOMnNuSUEwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwNzk1ODMxCWZpbGU6YTMJdmVyc2lvbjo5OS4wLjAKWEVreUJhdk9SaHFJblBUbkx3eUZSS2xnZ2o5dkpUMU4xYzJNekFQNlRMalUxSzRwWjczNnFRWG56NWE3bWcyUHpRTFY5eU1mT1Fsb2xXOUxCWFFwQ0E9PQo=";

    /// A stub OwnCord server that answers every update check with `version`,
    /// `signature` and a URL serving FIXTURE_PAYLOAD. Returns its base URL.
    fn serve_update_offer(version: &str, signature: &str) -> String {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub server");
        let base = format!("http://{}", listener.local_addr().expect("stub address"));
        let offer = serde_json::json!({
            "version": version,
            "url": format!("{base}/artifact/OwnCord_99.0.0_amd64.AppImage.tar.gz"),
            "signature": signature,
        })
        .to_string();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let n = stream.read(&mut request).unwrap_or(0);
                let body = if request[..n].starts_with(b"GET /artifact") {
                    FIXTURE_PAYLOAD.to_vec()
                } else {
                    offer.clone().into_bytes()
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        base
    }

    /// Runs the shipped updater configuration (tauri.conf.json) against a stub
    /// server's offer and downloads it. Only the trust anchor is swapped for
    /// the fixture key, and plain http allowed for the loopback stub.
    async fn download_offer(version: &str, signature: &str) -> Result<(), String> {
        download_offer_for_target(version, signature, FIXTURE_PUBKEY, None).await
    }

    async fn download_offer_for_target(
        version: &str,
        signature: &str,
        pubkey: &str,
        target: Option<(&str, &BundleType)>,
    ) -> Result<(), String> {
        let base = serve_update_offer(version, signature);
        let shipped: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let mut updater_config = shipped["plugins"]["updater"].clone();
        updater_config["pubkey"] = pubkey.into();
        updater_config["dangerousInsecureTransportProtocol"] = true.into();

        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), updater_config);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .map_err(|e| e.to_string())?;

        let update = app
            .updater_builder()
            .endpoints(vec![format!("{base}/update").parse().expect("endpoint")])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("no update offered")?;
        if let Some((target, bundle)) = target {
            return download_for_target(&update, pubkey, target, bundle, |_, _| {})
                .await
                .map(|_| ());
        }
        update
            .download(|_, _| {}, || {})
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    // Prehashed minisign fixtures over FIXTURE_PAYLOAD, generated with an
    // ephemeral Ed25519 key. Its private half was discarded. Every fixture
    // binds version 99.0.0; only the authenticated file field varies.
    fn target_fixtures() -> serde_json::Value {
        serde_json::from_str(include_str!("update_commands/target-fixtures.json"))
            .expect("signed target fixtures")
    }

    // Same kind of fixtures as target-fixtures.json for the Android APK: one
    // ephemeral key (private half discarded) signing FIXTURE_PAYLOAD as
    // OwnCord_99.0.0_arm64.apk and as an AppImage archive.
    fn apk_fixtures() -> serde_json::Value {
        serde_json::from_str(include_str!("update_commands/apk-fixtures.json"))
            .expect("signed apk fixtures")
    }

    #[test]
    fn only_the_signed_arm64_apk_reaches_the_android_installer() {
        let fixtures = apk_fixtures();
        let pubkey = fixtures["pubkey"].as_str().unwrap();
        let apk = fixtures["apk"].as_str().unwrap();
        assert_eq!(verify_apk_artifact(FIXTURE_PAYLOAD, apk, pubkey), Ok(()));
        assert_eq!(
            verify_apk_artifact(
                FIXTURE_PAYLOAD,
                fixtures["appimage"].as_str().unwrap(),
                pubkey
            ),
            Err("signed update artifact is not built for this machine".into())
        );
        assert!(verify_apk_artifact(b"changed payload", apk, pubkey).is_err());
        assert!(verify_apk_artifact(FIXTURE_PAYLOAD, apk, FIXTURE_PUBKEY).is_err());

        let renamed = String::from_utf8(STANDARD.decode(apk).unwrap())
            .unwrap()
            .replace("_arm64.apk", "_x64.apk");
        assert!(verify_apk_artifact(FIXTURE_PAYLOAD, &STANDARD.encode(renamed), pubkey).is_err());
    }

    #[tokio::test]
    async fn signed_artifact_for_another_architecture_is_refused() {
        let fixtures = target_fixtures();
        for (name, target, bundle) in [
            ("linux_arm64", "linux-x86_64", BundleType::AppImage),
            ("linux_x64", "linux-aarch64", BundleType::AppImage),
            ("windows_arm64", "windows-x86_64", BundleType::Nsis),
            ("windows_x64", "windows-aarch64", BundleType::Nsis),
        ] {
            let result = download_offer_for_target(
                "99.0.0",
                fixtures[name].as_str().unwrap(),
                fixtures["pubkey"].as_str().unwrap(),
                Some((target, &bundle)),
            )
            .await;
            assert_eq!(
                result,
                Err(
                    "download/install failed: signed update artifact is not built for this machine"
                        .into()
                ),
                "{name} must be refused on {target}",
            );
        }
    }

    #[tokio::test]
    async fn signed_artifact_for_the_running_target_is_accepted() {
        let fixtures = target_fixtures();
        for (name, target, bundle) in [
            ("linux_x64", "linux-x86_64", BundleType::AppImage),
            ("linux_arm64", "linux-aarch64", BundleType::AppImage),
            ("windows_x64", "windows-x86_64", BundleType::Nsis),
            ("windows_arm64", "windows-aarch64", BundleType::Nsis),
        ] {
            assert_eq!(
                download_offer_for_target(
                    "99.0.0",
                    fixtures[name].as_str().unwrap(),
                    fixtures["pubkey"].as_str().unwrap(),
                    Some((target, &bundle)),
                )
                .await,
                Ok(()),
                "{name}"
            );
        }
    }

    #[test]
    fn signed_artifact_target_verifies_the_payload_comment_and_key() {
        let fixtures = target_fixtures();
        let signature = fixtures["linux_x64"].as_str().unwrap();
        let pubkey = fixtures["pubkey"].as_str().unwrap();
        let verify = |bytes: &[u8], signature: &str, pubkey: &str| {
            verify_artifact_target(
                bytes,
                signature,
                pubkey,
                "linux-x86_64",
                &BundleType::AppImage,
            )
        };
        assert_eq!(verify(FIXTURE_PAYLOAD, signature, pubkey), Ok(()));
        assert!(verify(b"changed payload", signature, pubkey).is_err());
        assert!(verify(FIXTURE_PAYLOAD, signature, FIXTURE_PUBKEY).is_err());
        assert!(verify(FIXTURE_PAYLOAD, "invalid base64", pubkey).is_err());

        let arm_signature = String::from_utf8(
            STANDARD
                .decode(fixtures["linux_arm64"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
        let changed_comment = STANDARD.encode(arm_signature.replace("aarch64", "amd64"));
        assert!(verify(FIXTURE_PAYLOAD, &changed_comment, pubkey).is_err());
    }

    #[tokio::test]
    async fn signed_artifact_requires_one_parseable_file_field() {
        let fixtures = target_fixtures();
        for name in [
            "missing",
            "empty",
            "unparseable",
            "duplicate",
            "path",
            "query",
        ] {
            assert!(
                download_offer_for_target(
                    "99.0.0",
                    fixtures[name].as_str().unwrap(),
                    fixtures["pubkey"].as_str().unwrap(),
                    Some(("linux-x86_64", &BundleType::AppImage)),
                )
                .await
                .is_err(),
                "{name} must be refused"
            );
        }
    }

    #[test]
    fn signed_artifact_name_keeps_a_spaced_product_name() {
        // The packaged E2E app is `OwnCord E2E`, and Tauri names the NSIS
        // artifact after productName verbatim, so the signed name carries a
        // space. It is still one bare file name for the running target.
        let name = "OwnCord E2E_1.2.0-alpha.5_x64-setup.nsis.zip";
        assert!(is_bare_artifact_name(name));
        assert!(artifact_matches_target(name, "windows-x86_64"));
        assert!(is_bare_artifact_name(
            "OwnCord_99.0.0_amd64.AppImage.tar.gz"
        ));
    }

    #[test]
    fn signed_artifact_name_refuses_an_ambiguous_field() {
        for name in [
            "",
            "folder/OwnCord_1.0.0_amd64.AppImage.tar.gz",
            r"folder\OwnCord_1.0.0_amd64.AppImage.tar.gz",
            "OwnCord_1.0.0_amd64.AppImage.tar.gz?name=other",
            "OwnCord_1.0.0_amd64.AppImage.tar.gz#frag",
            "OwnCord\t1.0.0_amd64.AppImage.tar.gz",
        ] {
            assert!(!is_bare_artifact_name(name), "{name:?} must be refused");
        }
    }

    #[tokio::test]
    async fn signed_artifact_requires_the_running_os_and_bundle() {
        let fixtures = target_fixtures();
        for (target, bundle) in [
            ("windows-x86_64", BundleType::Nsis),
            ("linux-x86_64", BundleType::Deb),
            ("linux-x86_64", BundleType::Rpm),
        ] {
            assert!(download_offer_for_target(
                "99.0.0",
                fixtures["linux_x64"].as_str().unwrap(),
                fixtures["pubkey"].as_str().unwrap(),
                Some((target, &bundle)),
            )
            .await
            .is_err());
        }
    }

    // Signed like the .deb the release ships: `tauri signer sign` over the same
    // payload, with an ephemeral key whose private half was discarded. The
    // `file:` field is `OwnCord_99.0.0_{amd64,arm64}.deb` bound to 99.0.0, plus
    // `OwnCord_2.0.0_amd64.deb` bound to 2.0.0.
    fn deb_fixtures() -> serde_json::Value {
        serde_json::from_str(include_str!("update_commands/deb-fixtures.json"))
            .expect("signed deb fixtures")
    }

    #[tokio::test]
    async fn signed_deb_artifact_is_accepted_for_a_deb_install() {
        let fixtures = deb_fixtures();
        for (name, target) in [("deb_x64", "linux-x86_64"), ("deb_arm64", "linux-aarch64")] {
            assert_eq!(
                download_offer_for_target(
                    "99.0.0",
                    fixtures[name].as_str().unwrap(),
                    fixtures["pubkey"].as_str().unwrap(),
                    Some((target, &BundleType::Deb)),
                )
                .await,
                Ok(()),
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn signed_appimage_archive_is_refused_for_a_deb_install() {
        let fixtures = target_fixtures();
        assert_eq!(
            download_offer_for_target(
                "99.0.0",
                fixtures["linux_x64"].as_str().unwrap(),
                fixtures["pubkey"].as_str().unwrap(),
                Some(("linux-x86_64", &BundleType::Deb)),
            )
            .await,
            Err(
                "download/install failed: signed update artifact is not built for this machine"
                    .into()
            )
        );
        // And a .deb is not accepted where an AppImage is installed.
        let debs = deb_fixtures();
        assert!(download_offer_for_target(
            "99.0.0",
            debs["deb_x64"].as_str().unwrap(),
            debs["pubkey"].as_str().unwrap(),
            Some(("linux-x86_64", &BundleType::AppImage)),
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn signed_deb_for_another_architecture_is_refused() {
        let fixtures = deb_fixtures();
        for (name, target) in [("deb_arm64", "linux-x86_64"), ("deb_x64", "linux-aarch64")] {
            assert_eq!(
                download_offer_for_target(
                    "99.0.0",
                    fixtures[name].as_str().unwrap(),
                    fixtures["pubkey"].as_str().unwrap(),
                    Some((target, &BundleType::Deb)),
                )
                .await,
                Err(
                    "download/install failed: signed update artifact is not built for this machine"
                        .into()
                ),
                "{name} must be refused on {target}"
            );
        }
    }

    #[tokio::test]
    async fn deb_offer_signed_for_an_older_version_is_refused() {
        // The deb twin of `update_signed_for_an_older_version_is_refused`: a
        // genuine signature for an old package cannot be served as a new
        // version, so the helper is never handed those bytes.
        let fixtures = deb_fixtures();
        let pubkey = fixtures["pubkey"].as_str().unwrap();
        assert!(download_offer_for_target(
            "99.0.0",
            fixtures["deb_v2_0_0"].as_str().unwrap(),
            pubkey,
            Some(("linux-x86_64", &BundleType::Deb)),
        )
        .await
        .is_err());
    }

    /// What one update check against a stub server learned: the offered version
    /// (None when the plugin reported no update) and whether the server sent a
    /// release at all.
    async fn check_stub_server(base: String) -> (Option<String>, bool) {
        let shipped: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let mut updater_config = shipped["plugins"]["updater"].clone();
        updater_config["pubkey"] = FIXTURE_PUBKEY.into();
        updater_config["dangerousInsecureTransportProtocol"] = true.into();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), updater_config);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .expect("mock app");
        let answered = Arc::new(AtomicBool::new(false));
        let update = track_offers(
            app.updater_builder()
                .endpoints(vec![format!("{base}/update").parse().expect("endpoint")])
                .expect("endpoints"),
            &answered,
        )
        .build()
        .expect("updater")
        .check()
        .await
        .expect("check");
        (update.map(|u| u.version), answered.load(Ordering::SeqCst))
    }

    #[tokio::test]
    async fn deb_offer_older_than_running_is_not_an_update() {
        // The mock app runs 0.1.0. An offer at or below it is answered (the
        // server can serve this install) but is not an update, so a signed
        // old package is never offered for install.
        for version in ["0.0.9", "0.1.0"] {
            let (update, answered) =
                check_stub_server(serve_update_offer(version, SIG_UNVERSIONED)).await;
            assert_eq!(update, None, "{version} is not newer than 0.1.0");
            assert!(answered, "{version} still shows the server answered");
        }
        let (update, answered) =
            check_stub_server(serve_update_offer("0.2.0", SIG_UNVERSIONED)).await;
        assert_eq!(update.as_deref(), Some("0.2.0"));
        assert!(answered);
        // With no update the command answers "no update available", which is
        // `download_and_install_update`'s `None` arm.
    }

    #[tokio::test]
    async fn no_content_from_the_server_leaves_the_comparator_unanswered() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub server");
        let base = format!("http://{}", listener.local_addr().expect("stub address"));
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            for mut stream in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
            }
        });
        let (update, answered) = check_stub_server(base).await;
        assert_eq!(update, None);
        assert!(!answered, "a 204 is not an answer the install can rely on");
    }

    #[tokio::test]
    async fn update_signed_for_an_older_version_is_refused() {
        // A signature is valid for the bytes it covers whatever version the
        // server announces next to it, so the offered version must itself be
        // bound by the signature.
        assert!(download_offer("99.0.0", SIG_V2_0_0).await.is_err());
        // Releases signed before versions were recorded carry none at all.
        assert!(download_offer("99.0.0", SIG_UNVERSIONED).await.is_err());
    }

    #[tokio::test]
    async fn update_signed_for_the_offered_version_is_accepted() {
        assert_eq!(download_offer("99.0.0", SIG_V99_0_0).await, Ok(()));
    }

    #[test]
    fn artifact_target_check_accepts_the_running_machines_own_artifacts() {
        // The actual release file names (Client/scripts/stage-release-assets.sh,
        // Server/updater/assets.go clientAssetSuffixByTarget).
        for (target, url) in [
            (
                "windows-x86_64",
                "https://releases.example.com/v1/OwnCord_1.0.0_x64-setup.nsis.zip",
            ),
            (
                "windows-aarch64",
                "https://releases.example.com/v1/OwnCord_1.0.0_arm64-setup.nsis.zip",
            ),
            (
                "linux-x86_64",
                "https://releases.example.com/v1/OwnCord_1.0.0_amd64.AppImage.tar.gz",
            ),
            (
                "linux-aarch64",
                "https://releases.example.com/v1/OwnCord_1.0.0_aarch64.AppImage.tar.gz",
            ),
        ] {
            assert!(
                artifact_matches_target(url, target),
                "{url} must be accepted on {target}"
            );
        }
    }

    #[test]
    fn artifact_target_check_refuses_another_platform_or_architecture() {
        let x64_nsis = "https://releases.example.com/v1/OwnCord_1.0.0_x64-setup.nsis.zip";
        let arm64_nsis = "https://releases.example.com/v1/OwnCord_1.0.0_arm64-setup.nsis.zip";
        let x64_appimage = "https://releases.example.com/v1/OwnCord_1.0.0_amd64.AppImage.tar.gz";
        let arm64_appimage =
            "https://releases.example.com/v1/OwnCord_1.0.0_aarch64.AppImage.tar.gz";

        // Wrong architecture, same OS.
        assert!(!artifact_matches_target(x64_nsis, "windows-aarch64"));
        assert!(!artifact_matches_target(arm64_nsis, "windows-x86_64"));
        assert!(!artifact_matches_target(x64_appimage, "linux-aarch64"));
        assert!(!artifact_matches_target(arm64_appimage, "linux-x86_64"));

        // Wrong OS, same architecture.
        assert!(!artifact_matches_target(x64_nsis, "linux-x86_64"));
        assert!(!artifact_matches_target(x64_appimage, "windows-x86_64"));
    }

    #[test]
    fn artifact_target_check_is_case_insensitive_and_ignores_url_suffixes() {
        assert!(artifact_matches_target(
            "https://example.com/OwnCord_1.0.0_AMD64.AppImage.tar.gz",
            "linux-x86_64",
        ));
        assert!(artifact_matches_target(
            "https://example.com/OwnCord_1.0.0_x64-setup.nsis.zip?token=abc123",
            "windows-x86_64",
        ));
    }

    #[test]
    fn artifact_target_check_reads_the_canonical_x86_64_spelling() {
        // The updater plugin spells the 64-bit x86 architecture `x86_64`
        // (tauri_plugin_updater::target()), so a file carrying that whole
        // spelling must not be misread as the 32-bit `i686` its `x86` prefix
        // would otherwise tokenise to.
        assert!(artifact_matches_target(
            "https://releases.example.com/v1/OwnCord_1.0.0_x86_64-setup.nsis.zip",
            "windows-x86_64",
        ));
        assert!(!artifact_matches_target(
            "https://releases.example.com/v1/OwnCord_1.0.0_x86_64-setup.nsis.zip",
            "windows-i686",
        ));
    }

    #[test]
    fn artifact_target_check_fails_closed_on_an_unrecognised_name() {
        // No architecture in the name: refuse rather than guess, because every
        // signed OwnCord artifact names its own.
        assert!(!artifact_matches_target(
            "https://example.com/OwnCord_1.0.0.zip",
            "linux-x86_64",
        ));
    }

    #[test]
    fn validate_server_url_accepts_plain_https() {
        for url in [
            "https://chat.example.com",
            "https://chat.example.com/",
            "https://chat.example.com:8443/",
        ] {
            assert_eq!(validate_server_url(url), Ok(()), "expected {url} to pass");
        }
    }
}
