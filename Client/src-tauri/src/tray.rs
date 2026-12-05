use tauri::{
    menu::{Menu, MenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, Runtime,
};

use crate::text;
#[cfg(target_os = "linux")]
use std::time::{Duration, Instant};

/// The tray icon's id, so `unread_badge` can reach it to set the tooltip.
pub const TRAY_ID: &str = "main";

const SHOW_HIDE_ID: &str = "show_hide";
const STATUS_ONLINE_ID: &str = "status_online";
const STATUS_IDLE_ID: &str = "status_idle";
const STATUS_DND_ID: &str = "status_dnd";
const STATUS_OFFLINE_ID: &str = "status_offline";
const OPEN_LOGS_ID: &str = "open_logs";
const MUTE_ID: &str = "voice_mute";
const DEAFEN_ID: &str = "voice_deafen";
const QUIT_ID: &str = "quit";

/// One menu item: its event id and its label from the text table.
type Item = (&'static str, &'static str);

/// The tray's menu, top to bottom, and its tooltip. `create_tray` builds
/// exactly this, so every label it shows comes from `text.rs`.
struct TrayMenu {
    show_hide: Item,
    status: &'static str,
    statuses: [Item; 4],
    /// U6: toggle the microphone and the call audio without focusing the app.
    /// Every platform gets these; the global Ctrl+Shift+M/Ctrl+Shift+D path is a separate,
    /// display-server-dependent extra.
    voice: [Item; 2],
    open_logs: Item,
    quit: Item,
    tooltip: &'static str,
}

fn tray_menu() -> TrayMenu {
    TrayMenu {
        show_hide: (SHOW_HIDE_ID, text::TRAY_SHOW_HIDE),
        status: text::TRAY_STATUS,
        statuses: [
            (STATUS_ONLINE_ID, text::TRAY_STATUS_ONLINE),
            (STATUS_IDLE_ID, text::TRAY_STATUS_IDLE),
            (STATUS_DND_ID, text::TRAY_STATUS_DND),
            (STATUS_OFFLINE_ID, text::TRAY_STATUS_OFFLINE),
        ],
        voice: [(MUTE_ID, text::TRAY_MUTE), (DEAFEN_ID, text::TRAY_DEAFEN)],
        open_logs: (OPEN_LOGS_ID, text::TRAY_OPEN_LOGS),
        quit: (QUIT_ID, text::TRAY_QUIT),
        tooltip: text::TRAY_TOOLTIP,
    }
}

pub fn create_tray<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), tauri::Error> {
    let spec = tray_menu();
    let item = |(id, label): Item| MenuItem::with_id(app, id, label, true, None::<&str>);

    let show_hide = item(spec.show_hide)?;
    let [online, idle, dnd, offline] = spec.statuses.map(item);
    let status_submenu = Submenu::with_items(
        app,
        spec.status,
        true,
        &[&online?, &idle?, &dnd?, &offline?],
    )?;
    let open_logs = item(spec.open_logs)?;
    let [mute, deafen] = spec.voice.map(item);
    let quit = item(spec.quit)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_hide,
            &status_submenu,
            &mute?,
            &deafen?,
            &open_logs,
            &quit,
        ],
    )?;

    let app_handle = app.clone();
    let app_handle_menu = app.clone();

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(
            app.default_window_icon()
                .cloned()
                .unwrap_or_else(|| tauri::image::Image::new(&[], 1, 1)),
        )
        .menu(&menu)
        .tooltip(spec.tooltip)
        .on_tray_icon_event(move |_tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window_visibility(&app_handle);
            }
        })
        .on_menu_event(move |_tray, event| {
            handle_menu_event(&app_handle_menu, event.id().as_ref());
        })
        .build(app)?;

    Ok(())
}

fn toggle_window_visibility<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        let (wayland, in_use) = (
            crate::shortcuts::wayland_now(),
            recently_in_use(
                window.is_focused().unwrap_or(false),
                *crate::sync::lock(&FOCUS_LOST_AT),
                Instant::now(),
            ),
        );
        #[cfg(not(target_os = "linux"))]
        let (wayland, in_use) = (false, true);
        let choice = toggle_choice(
            wayland,
            window.is_visible().unwrap_or(false),
            window.is_minimized().unwrap_or(false),
            in_use,
        );
        if choice == Toggle::Hide {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// What Show/Hide does with the main window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Toggle {
    Hide,
    Restore,
}

/// Hide a window the user can see, bring back any other. Wayland never
/// reports a minimised window (xdg-shell has no such state), so there a
/// visible window counts as seen only while the user is in it (`in_use`);
/// otherwise it is restored, which also brings it in front of other windows.
fn toggle_choice(wayland: bool, visible: bool, minimized: bool, in_use: bool) -> Toggle {
    if !visible || minimized || (wayland && !in_use) {
        Toggle::Restore
    } else {
        Toggle::Hide
    }
}

/// When the main window last lost focus; lib.rs's window events feed it.
#[cfg(target_os = "linux")]
static FOCUS_LOST_AT: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);

/// How long after losing focus the window still counts as the one the user is
/// in. Opening the tray menu can take focus from the window, so a pick made
/// right after is about the window the user just left.
#[cfg(target_os = "linux")]
const MENU_FOCUS_GRACE: Duration = Duration::from_secs(2);

/// Records that the main window lost focus.
#[cfg(target_os = "linux")]
pub(crate) fn note_focus_lost() {
    *crate::sync::lock(&FOCUS_LOST_AT) = Some(Instant::now());
}

/// Whether the user is in the window: it has focus, or had it a moment ago.
#[cfg(target_os = "linux")]
fn recently_in_use(focused: bool, lost_at: Option<Instant>, now: Instant) -> bool {
    focused || lost_at.is_some_and(|at| now.saturating_duration_since(at) < MENU_FOCUS_GRACE)
}

/// What a menu pick does. Kept apart from the side effects so the id → action
/// and id → payload mapping is unit-tested.
#[derive(Debug, PartialEq)]
enum MenuAction {
    ToggleWindow,
    /// The `status-change` payload the renderer accepts.
    Status(&'static str),
    /// The `voice-shortcut` payload.
    Voice(&'static str),
    OpenLogs,
    Quit,
}

fn menu_action(id: &str) -> Option<MenuAction> {
    Some(match id {
        SHOW_HIDE_ID => MenuAction::ToggleWindow,
        STATUS_ONLINE_ID => MenuAction::Status("online"),
        STATUS_IDLE_ID => MenuAction::Status("idle"),
        STATUS_DND_ID => MenuAction::Status("dnd"),
        STATUS_OFFLINE_ID => MenuAction::Status("offline"),
        OPEN_LOGS_ID => MenuAction::OpenLogs,
        MUTE_ID => MenuAction::Voice("mute"),
        DEAFEN_ID => MenuAction::Voice("deafen"),
        QUIT_ID => MenuAction::Quit,
        _ => return None,
    })
}

fn handle_menu_event<R: Runtime>(app_handle: &tauri::AppHandle<R>, id: &str) {
    match menu_action(id) {
        Some(MenuAction::ToggleWindow) => toggle_window_visibility(app_handle),
        Some(MenuAction::Status(status)) => emit_status_change(app_handle, status),
        Some(MenuAction::Voice(action)) => emit_voice_shortcut(app_handle, action),
        Some(MenuAction::OpenLogs) => open_log_folder_from_tray(app_handle),
        Some(MenuAction::Quit) => {
            log::info!("[exit] Quit chosen from the tray menu");
            app_handle.exit(0);
        }
        None => {}
    }
}

/// The directory the Rust log is written to, created if it does not exist yet.
fn prepare_log_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Open the directory the Rust log is written to in the system file manager.
/// Shared by the tray item and the `open_log_folder` command, so both routes
/// reach the same folder and report the same error.
fn open_log_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let dir = prepare_log_dir(app)?;
    crate::external_open::open_path(&dir)
}

/// Open the log folder from the tray, so a user whose window never came up
/// still has a route to the file that explains why.
fn open_log_folder_from_tray<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Err(e) = open_log_dir(app) {
        log::warn!("[tray] cannot open the log folder: {e}");
    }
}

/// Settings > Diagnostics & logs "Open log folder": the same folder as the tray item, for
/// desktops with no tray (stock GNOME). The error text reaches the webview.
#[tauri::command]
pub fn open_log_folder<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    open_log_dir(&app).inspect_err(|e| log::warn!("[settings] cannot open the log folder: {e}"))
}

fn emit_status_change<R: Runtime>(app: &tauri::AppHandle<R>, status: &str) {
    let _ = app.emit("status-change", status);
}

/// U6: a tray Mute/Deafen pick. The renderer toggles the matching control; it
/// is the same event the global voice-shortcut poller emits, so both paths run
/// one handler.
fn emit_voice_shortcut<R: Runtime>(app: &tauri::AppHandle<R>, action: &str) {
    let _ = app.emit("voice-shortcut", action);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_and_tooltip_come_from_the_text_table() {
        let menu = tray_menu();
        assert_eq!(menu.show_hide, (SHOW_HIDE_ID, text::TRAY_SHOW_HIDE));
        assert_eq!(menu.status, text::TRAY_STATUS);
        assert_eq!(
            menu.statuses,
            [
                (STATUS_ONLINE_ID, text::TRAY_STATUS_ONLINE),
                (STATUS_IDLE_ID, text::TRAY_STATUS_IDLE),
                (STATUS_DND_ID, text::TRAY_STATUS_DND),
                (STATUS_OFFLINE_ID, text::TRAY_STATUS_OFFLINE),
            ]
        );
        assert_eq!(menu.open_logs, (OPEN_LOGS_ID, text::TRAY_OPEN_LOGS));
        assert_eq!(
            menu.voice,
            [(MUTE_ID, text::TRAY_MUTE), (DEAFEN_ID, text::TRAY_DEAFEN)]
        );
        assert_eq!(menu.quit, (QUIT_ID, text::TRAY_QUIT));
        assert_eq!(menu.tooltip, text::TRAY_TOOLTIP);
    }

    #[test]
    fn every_status_item_maps_to_the_renderer_payload() {
        let payloads = ["online", "idle", "dnd", "offline"];
        for ((id, _), payload) in tray_menu().statuses.into_iter().zip(payloads) {
            assert_eq!(menu_action(id), Some(MenuAction::Status(payload)), "{id}");
        }
    }

    #[test]
    fn other_items_map_to_their_actions() {
        assert_eq!(menu_action("voice_mute"), Some(MenuAction::Voice("mute")));
        assert_eq!(
            menu_action("voice_deafen"),
            Some(MenuAction::Voice("deafen"))
        );
        assert_eq!(menu_action("show_hide"), Some(MenuAction::ToggleWindow));
        assert_eq!(menu_action("open_logs"), Some(MenuAction::OpenLogs));
        assert_eq!(menu_action("quit"), Some(MenuAction::Quit));
        assert_eq!(menu_action("nope"), None);
    }

    #[test]
    fn show_hide_restores_a_window_the_user_cannot_see() {
        for wayland in [false, true] {
            assert_eq!(toggle_choice(wayland, false, false, true), Toggle::Restore);
            assert_eq!(toggle_choice(wayland, true, true, true), Toggle::Restore);
            assert_eq!(toggle_choice(wayland, true, false, true), Toggle::Hide);
        }
        // X11 and Windows report minimised windows, so focus does not matter.
        assert_eq!(toggle_choice(false, true, false, false), Toggle::Hide);
        // Wayland never reports one: a window the user is not in is restored.
        assert_eq!(toggle_choice(true, true, false, false), Toggle::Restore);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_window_left_for_the_tray_menu_still_counts_as_in_use() {
        let now = Instant::now();
        let just_now = now.checked_sub(Duration::from_millis(500));
        let long_ago = now.checked_sub(Duration::from_secs(30));
        assert!(recently_in_use(true, None, now));
        assert!(recently_in_use(false, just_now, now));
        assert!(!recently_in_use(false, long_ago, now));
        assert!(!recently_in_use(false, None, now));
    }

    #[test]
    fn log_dir_is_created_and_reused() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let handle = app.handle();
        let first = prepare_log_dir(handle).expect("log dir is created");
        assert!(first.is_dir());
        assert_eq!(prepare_log_dir(handle), Ok(first));
    }
}
