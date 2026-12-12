fn main() {
    // The plugins whose Kotlin side sends events: the webview subscribes
    // through these two commands.
    let listener =
        || tauri_build::InlinedPlugin::new().commands(&["register_listener", "remove_listener"]);
    let attributes = tauri_build::Attributes::new()
        .plugin("owncord-metered-network", listener())
        .plugin("owncord-mobile-audio", listener())
        .plugin("owncord-idle", listener())
        .plugin("owncord-push", listener())
        .plugin("owncord-call-service", listener());
    if let Err(error) = tauri_build::try_build(attributes) {
        eprintln!("{error:#}");
        std::process::exit(1);
    }
    embed_test_manifest();
}

/// tauri-build links the app manifest (Common Controls v6) into binaries only,
/// so the lib's unit-test executable imports v6-only comctl32 entry points
/// with no manifest and fails to load (STATUS_ENTRYPOINT_NOT_FOUND). The
/// Windows unit-test steps set OWNCORD_WINDOWS_TEST_MANIFEST=1 to embed the
/// same dependency, as tauri's own build script does for its tests. Never set
/// it for a build that links the app binary: that binary already carries a
/// manifest and would get two.
fn embed_test_manifest() {
    let windows_msvc = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    if !windows_msvc {
        return;
    }
    println!("cargo:rerun-if-env-changed=OWNCORD_WINDOWS_TEST_MANIFEST");
    if std::env::var("OWNCORD_WINDOWS_TEST_MANIFEST").as_deref() != Ok("1") {
        return;
    }
    let manifest =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows-test-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
}
