//! The app's own title bar on Windows and Linux.
//!
//! The main window is built without the system frame there (`lib.rs`), and the
//! page draws the title bar: the drag area (Tauri's `data-tauri-drag-region`,
//! which also maximizes on a double click), the window buttons, and, on
//! Windows, the native target over the maximize button that brings up
//! Windows 11's layout menu (`window_frame/snap.rs`). Resizing at the edges of
//! a frameless window is Tauri's own. The page asks [`window_frame_info`]
//! whether to draw the bar at all, so the host is the one place that decides.

use serde::{Deserialize, Serialize};
#[cfg(desktop)]
use tauri_plugin_window_state::StateFlags;

/// Whether this build turns the system frame off on the main window.
pub const FRAMELESS: bool = cfg!(any(windows, target_os = "linux"));

/// What the window-state plugin saves on exit and restores at the next launch.
///
/// Not `DECORATIONS`: [`FRAMELESS`] alone decides the system frame. The plugin
/// restores after the window is built, so a file saved while the window still
/// had the frame would bring it back above the page's own title bar.
///
/// Not `VISIBLE`: the app can quit while the window is hidden in the tray, and
/// restoring "hidden" at the next launch would start it with no window.
#[cfg(desktop)]
pub fn saved_state_flags() -> StateFlags {
    StateFlags::all() - StateFlags::DECORATIONS - StateFlags::VISIBLE
}

/// Window managers that tile: they place and size windows themselves, so
/// Minimize and Maximize buttons would do nothing there.
const TILING_DESKTOPS: &[&str] = &[
    "hyprland",
    "sway",
    "i3",
    "bspwm",
    "awesome",
    "qtile",
    "river",
    "niri",
    "dwm",
    "xmonad",
    "herbstluftwm",
    "leftwm",
    "spectrwm",
];

/// True when `XDG_CURRENT_DESKTOP` names a tiling window manager, or one of
/// the sockets only Hyprland, Sway or i3 set is present.
pub fn is_tiling_desktop(current_desktop: Option<&str>, tiling_socket: bool) -> bool {
    tiling_socket
        || current_desktop.is_some_and(|value| {
            value
                .split(':')
                .any(|name| TILING_DESKTOPS.contains(&name.trim().to_ascii_lowercase().as_str()))
        })
}

fn tiling_now() -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    let socket = ["HYPRLAND_INSTANCE_SIGNATURE", "SWAYSOCK", "I3SOCK"]
        .iter()
        .any(|key| std::env::var_os(key).is_some_and(|v| !v.is_empty()));
    is_tiling_desktop(std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(), socket)
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FrameInfo {
    /// The page draws the title bar.
    pub frameless: bool,
    /// A tiling window manager: only Close is drawn.
    pub tiling: bool,
}

#[tauri::command]
pub fn window_frame_info() -> FrameInfo {
    FrameInfo {
        frameless: FRAMELESS,
        tiling: tiling_now(),
    }
}

/// The maximize button's box in the window's client area, physical pixels.
#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
pub struct SnapRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[cfg(windows)]
mod snap;

/// Puts the layout-menu target over the maximize button, or takes it away
/// (`None`). Only Windows has one; elsewhere this does nothing.
#[tauri::command]
pub fn window_frame_snap_target(
    window: tauri::WebviewWindow,
    rect: Option<SnapRect>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        snap::set_target(&window, rect)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, rect);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiling_desktops_are_recognised() {
        assert!(is_tiling_desktop(Some("Hyprland"), false));
        assert!(is_tiling_desktop(Some("sway"), false));
        assert!(is_tiling_desktop(Some("foo:i3"), false));
        assert!(is_tiling_desktop(None, true));
    }

    #[test]
    fn stacking_desktops_are_not_tiling() {
        assert!(!is_tiling_desktop(Some("GNOME"), false));
        assert!(!is_tiling_desktop(Some("KDE"), false));
        assert!(!is_tiling_desktop(Some("ubuntu:GNOME"), false));
        assert!(!is_tiling_desktop(Some(""), false));
        assert!(!is_tiling_desktop(None, false));
    }

    #[test]
    fn the_frame_is_off_on_windows_and_linux_only() {
        assert_eq!(FRAMELESS, cfg!(any(windows, target_os = "linux")));
    }

    #[test]
    fn a_saved_state_never_brings_the_system_frame_back() {
        assert!(!saved_state_flags().contains(StateFlags::DECORATIONS));
    }

    #[test]
    fn size_place_and_mode_are_restored_but_not_a_hidden_window() {
        assert_eq!(
            saved_state_flags().bits(),
            (StateFlags::SIZE
                | StateFlags::POSITION
                | StateFlags::MAXIMIZED
                | StateFlags::FULLSCREEN)
                .bits()
        );
    }
}
