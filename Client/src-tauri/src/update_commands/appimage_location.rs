//! An AppImage replaces its own file to update, which needs write access to
//! the folder that holds it. One placed where this user cannot write (a
//! root-owned /opt) would download the whole update and then fail, so the
//! install checks the folder first and stops with a code the webview explains.

use std::ffi::{CString, OsStr};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use tauri::utils::config::BundleType;

use crate::text;

/// Whether this user may create and remove entries in `dir`.
pub(super) fn dir_writable(dir: &Path) -> bool {
    let Ok(path) = CString::new(dir.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: path is a NUL-terminated string that outlives the call, and
    // access(2) only reads it.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

/// Refuses an AppImage update whose folder (`appimage` is `$APPIMAGE`, the
/// running file) cannot be written. Any other install, or an AppImage that
/// does not say where it is, goes ahead: the updater reports its own errors.
pub(super) fn check_with(
    bundle: Option<&BundleType>,
    appimage: Option<&OsStr>,
    writable: impl FnOnce(&Path) -> bool,
) -> Result<(), String> {
    if !matches!(bundle, Some(BundleType::AppImage)) {
        return Ok(());
    }
    let Some(dir) = appimage.and_then(|file| Path::new(file).parent()) else {
        return Ok(());
    };
    if writable(dir) {
        Ok(())
    } else {
        log::warn!(
            "[update] cannot write {}, where the AppImage is; not downloading",
            dir.display()
        );
        Err(text::UPDATE_LOCATION_READONLY.to_string())
    }
}

/// [`check_with`] for this process.
pub(super) fn check(bundle: Option<&BundleType>) -> Result<(), String> {
    check_with(
        bundle,
        std::env::var_os("APPIMAGE").as_deref(),
        dir_writable,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A fresh folder with `mode`, removed (after giving write back) on drop.
    struct Folder(std::path::PathBuf);

    impl Folder {
        fn new(name: &str, mode: u32) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "owncord-appimage-location-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir(&dir).expect("create the test folder");
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode))
                .expect("set the test folder's mode");
            Self(dir)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_folder_without_write_permission_is_not_writable() {
        let open = Folder::new("open", 0o755);
        assert!(dir_writable(&open.0));
        // root may write anywhere, so the closed case means nothing there.
        // SAFETY: geteuid has no preconditions.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let closed = Folder::new("closed", 0o555);
        assert!(!dir_writable(&closed.0));
        assert!(!dir_writable(Path::new("/nonexistent-owncord-folder")));
    }

    #[test]
    fn an_appimage_in_a_folder_it_cannot_write_stops_before_the_download() {
        let file = OsStr::new("/opt/OwnCord.AppImage");
        let appimage = Some(&BundleType::AppImage);
        let mut asked = None;
        let refused = check_with(appimage, Some(file), |dir| {
            asked = Some(dir.to_path_buf());
            false
        });
        assert_eq!(refused, Err(text::UPDATE_LOCATION_READONLY.to_string()));
        assert_eq!(asked.as_deref(), Some(Path::new("/opt")));
        assert_eq!(check_with(appimage, Some(file), |_| true), Ok(()));
    }

    #[test]
    fn other_installs_and_an_unplaced_appimage_are_not_checked() {
        let never = |_: &Path| -> bool { panic!("the folder is not checked") };
        let file = Some(OsStr::new("/opt/OwnCord.AppImage"));
        assert_eq!(check_with(Some(&BundleType::Deb), file, never), Ok(()));
        assert_eq!(check_with(None, file, never), Ok(()));
        assert_eq!(check_with(Some(&BundleType::AppImage), None, never), Ok(()));
    }
}
