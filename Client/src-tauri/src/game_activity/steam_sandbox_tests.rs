//! Steam installed as a Flatpak or a Snap, on a Linux home folder.

// Tests plant fixture files directly: scratch trees, not stores.
#![allow(clippy::disallowed_methods)]

use std::path::{Path, PathBuf};

use super::libraries::{linux_steam_roots, linux_steam_sandboxes, read_steam_sandboxed, Libraries};
use super::tests::{acf, norm, proc_at, write, TempDir};
use super::*;

const FLATPAK: &str = ".var/app/com.valvesoftware.Steam/.local/share/Steam";

fn read_home(home: &Path) -> Libraries {
    read_steam_sandboxed(&linux_steam_roots(home), &linux_steam_sandboxes(home))
}

fn game_at(libs: &Libraries, path: &str) -> Option<String> {
    pick(&[proc_at(path, 7)], libs, &[], &Prefs::default(), "linux")
        .game
        .map(|g| g.name)
}

/// A `libraryfolders.vdf` listing these library folders.
fn library_folders(paths: &[&Path]) -> String {
    let mut vdf = String::from("\"libraryfolders\"\n{\n");
    for (i, path) in paths.iter().enumerate() {
        vdf.push_str(&format!(
            "\t\"{i}\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t}}\n",
            path.display()
        ));
    }
    vdf.push_str("}\n");
    vdf
}

#[test]
fn linux_steam_roots_cover_native_flatpak_and_snap() {
    let roots = linux_steam_roots(Path::new("/home/u"));
    assert_eq!(
        roots,
        [
            PathBuf::from("/home/u/.steam/steam"),
            PathBuf::from("/home/u/.local/share/Steam"),
            PathBuf::from("/home/u/.var/app/com.valvesoftware.Steam/.local/share/Steam"),
            PathBuf::from("/home/u/snap/steam/common/.local/share/Steam"),
        ]
    );
}

#[test]
fn a_flatpak_steam_game_matches_the_path_it_sees_inside_the_sandbox() {
    let tmp = TempDir::new("flatpak-steam");
    let home = tmp.path();
    let root = home.join(FLATPAK);
    write(
        &root.join("steamapps/appmanifest_1145360.acf"),
        &acf(1145360, "Hades", "Hades"),
    );
    // The sandboxed Steam writes its own library under the inside spelling.
    write(
        &root.join("steamapps/libraryfolders.vdf"),
        &library_folders(&[&home.join(".local/share/Steam")]),
    );
    let libs = read_home(home);
    for inside in [".local/share/Steam", ".steam/steam"] {
        let exe = norm(&home.join(inside).join("steamapps/common/Hades/Hades.exe"));
        assert_eq!(game_at(&libs, &exe).as_deref(), Some("Hades"), "{inside}");
    }
    let host = norm(&root.join("steamapps/common/Hades/Hades.exe"));
    assert_eq!(game_at(&libs, &host).as_deref(), Some("Hades"));
}

#[test]
fn a_native_steam_keeps_its_own_folder_beside_a_flatpak_steam() {
    let tmp = TempDir::new("flatpak-and-native-steam");
    let home = tmp.path();
    let native = home.join(".local/share/Steam");
    write(
        &native.join("steamapps/appmanifest_367520.acf"),
        &acf(367520, "Hollow Knight", "Hollow Knight"),
    );
    write(
        &home.join(FLATPAK).join("steamapps/appmanifest_1145360.acf"),
        &acf(1145360, "Hades", "Hades"),
    );
    let libs = read_home(home);
    let native_exe = norm(&native.join("steamapps/common/Hollow Knight/hollow_knight"));
    assert_eq!(
        game_at(&libs, &native_exe).as_deref(),
        Some("Hollow Knight")
    );
    let inside_hades = norm(&native.join("steamapps/common/Hades/Hades.exe"));
    assert_eq!(game_at(&libs, &inside_hades), None);
}

// The Flatpak sandbox mapping is Linux-only: `steam_sandboxes()` returns none
// on other systems. This fixture writes host paths into a VDF, which only
// round-trips as forward-slash Linux paths.
#[cfg(target_os = "linux")]
#[test]
fn a_flatpak_library_named_by_its_inside_spelling_is_read_from_the_host() {
    let tmp = TempDir::new("flatpak-steam-library");
    let home = tmp.path();
    let root = home.join(FLATPAK);
    let inside_library = home.join(".local/share/Steam/extra-library");
    write(
        &root.join("steamapps/libraryfolders.vdf"),
        &library_folders(&[&home.join(".local/share/Steam"), &inside_library]),
    );
    write(
        &root.join("extra-library/steamapps/appmanifest_1245620.acf"),
        &acf(1245620, "ELDEN RING", "ELDEN RING"),
    );
    let libs = read_home(home);
    for base in [root.join("extra-library"), inside_library] {
        let exe = norm(&base.join("steamapps/common/ELDEN RING/eldenring.exe"));
        assert_eq!(game_at(&libs, &exe).as_deref(), Some("ELDEN RING"));
    }
}

#[test]
fn a_snap_steam_game_is_found_under_the_snap_folder() {
    let tmp = TempDir::new("snap-steam");
    let home = tmp.path();
    let root = home.join("snap/steam/common/.local/share/Steam");
    write(
        &root.join("steamapps/appmanifest_1145360.acf"),
        &acf(1145360, "Hades", "Hades"),
    );
    let libs = read_home(home);
    let exe = norm(&root.join("steamapps/common/Hades/Hades.exe"));
    assert_eq!(game_at(&libs, &exe).as_deref(), Some("Hades"));
}
