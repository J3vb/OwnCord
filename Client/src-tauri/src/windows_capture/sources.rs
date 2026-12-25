//! Which windows and monitors the picker lists. The rules are a pure function
//! over facts the Windows side reads (`win.rs`), so they are tested on every
//! target.

use std::collections::HashSet;

use serde::Serialize;

/// One source as the page gets it (`NativeVoiceScreenSource` in TypeScript).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSource {
    /// What `start_host_capture` takes (`frames::SourceId`).
    pub id: String,
    /// `"screen"` or `"window"`.
    pub kind: &'static str,
    pub title: String,
    /// A small JPEG of the source as it looks now, or the window's app icon
    /// when it cannot be captured (minimised), as a data URL.
    pub thumbnail: Option<String>,
    /// Monitor refresh rate; None for windows.
    pub refresh_hz: Option<u32>,
}

/// What Windows says about one top-level window.
#[derive(Debug, Clone, Default)]
pub struct WindowFacts {
    pub hwnd: u64,
    pub pid: u32,
    pub title: String,
    pub class: String,
    pub visible: bool,
    /// DWM hides it (another virtual desktop, a suspended UWP frame).
    pub cloaked: bool,
    pub tool_window: bool,
    pub app_window: bool,
    pub has_owner: bool,
    pub width: i32,
    pub height: i32,
    pub minimized: bool,
}

/// Shell and system windows that look like apps but are not.
const SKIP_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "Windows.Internal.Shell.TabProxyWindow",
    "XamlExplorerHostIslandWindow",
];

/// Whether the picker lists a window: what Alt-Tab would show, minus
/// OwnCord's own windows (`own`: its whole process tree, WebView2 included).
pub fn shareable(w: &WindowFacts, own: &HashSet<u32>) -> bool {
    if !w.visible || w.cloaked || w.title.trim().is_empty() || own.contains(&w.pid) {
        return false;
    }
    if w.tool_window && !w.app_window {
        return false;
    }
    if w.has_owner && !w.app_window {
        return false;
    }
    if SKIP_CLASSES.contains(&w.class.as_str()) {
        return false;
    }
    // A minimised window keeps a tiny rect but is still a real app.
    w.minimized || (w.width > 1 && w.height > 1)
}

/// The windows the picker lists, in Windows' z-order (front first, as the
/// facts arrive from `EnumWindows`).
pub fn shareable_windows(all: Vec<WindowFacts>, own: &HashSet<u32>) -> Vec<WindowFacts> {
    all.into_iter().filter(|w| shareable(w, own)).collect()
}

/// A monitor's title: its number in Windows' order, so it matches "Display 1"
/// in the Windows settings, and its size.
pub fn screen_title(index: usize, width: i32, height: i32) -> String {
    format!(
        "{} {} ({width}x{height})",
        crate::text::CAPTURE_SCREEN,
        index + 1
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(pid: u32, title: &str) -> WindowFacts {
        WindowFacts {
            hwnd: u64::from(pid) * 10,
            pid,
            title: title.into(),
            class: "AppWindow".into(),
            visible: true,
            width: 800,
            height: 600,
            ..WindowFacts::default()
        }
    }

    #[test]
    fn a_plain_app_window_is_listed() {
        assert!(shareable(&app(5, "Notepad"), &HashSet::new()));
    }

    #[test]
    fn hidden_cloaked_untitled_and_own_windows_are_not() {
        let own: HashSet<u32> = [7].into_iter().collect();
        let mut w = app(5, "x");
        w.visible = false;
        assert!(!shareable(&w, &own));
        let mut w = app(5, "x");
        w.cloaked = true;
        assert!(!shareable(&w, &own));
        assert!(!shareable(&app(5, "   "), &own));
        assert!(!shareable(&app(7, "OwnCord"), &own));
    }

    #[test]
    fn tool_and_owned_windows_need_the_app_window_style() {
        let none = HashSet::new();
        let mut w = app(5, "palette");
        w.tool_window = true;
        assert!(!shareable(&w, &none));
        w.app_window = true;
        assert!(shareable(&w, &none));
        let mut w = app(5, "dialog");
        w.has_owner = true;
        assert!(!shareable(&w, &none));
        w.app_window = true;
        assert!(shareable(&w, &none));
    }

    #[test]
    fn shell_windows_and_zero_size_windows_are_skipped() {
        let none = HashSet::new();
        let mut w = app(5, "Program Manager");
        w.class = "Progman".into();
        assert!(!shareable(&w, &none));
        let mut w = app(5, "x");
        w.width = 0;
        assert!(!shareable(&w, &none));
        w.minimized = true;
        assert!(shareable(&w, &none), "a minimised app is still listed");
    }

    #[test]
    fn order_is_kept() {
        let all = vec![app(3, "c"), app(1, ""), app(2, "b")];
        let titles: Vec<_> = shareable_windows(all, &HashSet::new())
            .into_iter()
            .map(|w| w.title)
            .collect();
        assert_eq!(titles, ["c", "b"]);
    }

    #[test]
    fn screens_are_numbered_from_one() {
        assert_eq!(screen_title(0, 2560, 1440), "Screen 1 (2560x1440)");
    }
}
