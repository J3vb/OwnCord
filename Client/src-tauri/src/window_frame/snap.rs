//! Windows 11's layout menu for the page's maximize button.
//!
//! Windows shows the menu only over a window that answers `WM_NCHITTEST` with
//! `HTMAXBUTTON`, and the webview covers the whole client area, so no page
//! code can. This puts a small child window of our own over the button,
//! above the webview, that answers so. It draws nothing. A click on it
//! maximizes or restores the window here, and its hover and press go to the
//! page (`window-frame://snap`) so the button under it still lights up.
//!
//! Everything runs on the main thread: [`set_target`] hops there, and window
//! procedures run there, so the state is a thread-local, not a lock.

use std::cell::RefCell;

use tauri::{Emitter, WebviewWindow};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{BeginPaint, EndPaint, PAINTSTRUCT};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, IsZoomed, LoadCursorW, PostMessageW, RegisterClassExW,
    SetWindowPos, ShowWindow, HTMAXBUTTON, HWND_TOP, IDC_ARROW, SC_MAXIMIZE, SC_RESTORE,
    SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WM_ERASEBKGND, WM_NCDESTROY, WM_NCHITTEST,
    WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE,
    WM_NCRBUTTONUP, WM_PAINT, WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS,
    WS_EX_NOACTIVATE,
};

use super::SnapRect;

/// The page listens for this; the payload is "enter", "leave", "down" or "up".
pub const SNAP_EVENT: &str = "window-frame://snap";

struct Overlay {
    parent: HWND,
    hwnd: HWND,
    window: WebviewWindow,
    hovering: bool,
    pressing: bool,
}

thread_local! {
    static OVERLAY: RefCell<Option<Overlay>> = const { RefCell::new(None) };
}

fn class_name() -> Vec<u16> {
    "OwnCordSnapTarget\0".encode_utf16().collect()
}

pub fn set_target(window: &WebviewWindow, rect: Option<SnapRect>) -> Result<(), String> {
    let parent = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let owner = window.clone();
    window
        .run_on_main_thread(move || place(parent as HWND, owner, rect))
        .map_err(|e| e.to_string())
}

fn place(parent: HWND, window: WebviewWindow, rect: Option<SnapRect>) {
    let hwnd = match OVERLAY.with_borrow(|o| o.as_ref().map(|o| o.hwnd)) {
        Some(hwnd) => hwnd,
        None if rect.is_none() => return,
        None => match create(parent) {
            Some(hwnd) => {
                OVERLAY.with_borrow_mut(|o| {
                    *o = Some(Overlay {
                        parent,
                        hwnd,
                        window,
                        hovering: false,
                        pressing: false,
                    });
                });
                hwnd
            }
            None => {
                log::warn!("[window-frame] the layout-menu target could not be created");
                return;
            }
        },
    };
    // SAFETY: `hwnd` is our own live child window; these calls only move it.
    unsafe {
        match rect {
            Some(r) if r.width > 0 && r.height > 0 => {
                // HWND_TOP each time: the webview must never end up above it.
                SetWindowPos(
                    hwnd,
                    HWND_TOP,
                    r.x,
                    r.y,
                    r.width,
                    r.height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
            _ => {
                ShowWindow(hwnd, SW_HIDE);
                // A hidden target gets no leave message: the button must not stay lit.
                release_pointer();
            }
        }
    }
}

fn release_pointer() {
    let window = OVERLAY.with_borrow_mut(|o| {
        let overlay = o.as_mut()?;
        let was_on = overlay.hovering || overlay.pressing;
        overlay.hovering = false;
        overlay.pressing = false;
        was_on.then(|| overlay.window.clone())
    });
    if let Some(window) = window {
        emit(&window, "leave");
    }
}

fn create(parent: HWND) -> Option<HWND> {
    let class = class_name();
    // SAFETY: plain Win32 class registration and child creation on the main
    // thread. Registering twice fails harmlessly with ERROR_CLASS_ALREADY_EXISTS.
    unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: instance,
            hIcon: std::ptr::null_mut(),
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        RegisterClassExW(&wc);
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE,
            class.as_ptr(),
            std::ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            parent,
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        );
        (!hwnd.is_null()).then_some(hwnd)
    }
}

fn emit(window: &WebviewWindow, what: &str) {
    if let Err(e) = window.emit_to(window.label(), SNAP_EVENT, what) {
        log::debug!("[window-frame] snap event not sent: {e}");
    }
}

/// Hover, press and click on the target. Returns the event to send, if any,
/// and whether the click is complete (button released after a press on it).
fn on_pointer(msg: u32, overlay: &mut Overlay) -> (Option<&'static str>, bool) {
    match msg {
        WM_NCMOUSEMOVE if !overlay.hovering => {
            overlay.hovering = true;
            (Some("enter"), false)
        }
        WM_NCMOUSELEAVE => {
            overlay.hovering = false;
            overlay.pressing = false;
            (Some("leave"), false)
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            overlay.pressing = true;
            (Some("down"), false)
        }
        WM_NCLBUTTONUP => {
            let click = overlay.pressing;
            overlay.pressing = false;
            (Some("up"), click)
        }
        _ => (None, false),
    }
}

fn track_leave(hwnd: HWND) {
    let mut track = TRACKMOUSEEVENT {
        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
        dwFlags: TME_LEAVE | TME_NONCLIENT,
        hwndTrack: hwnd,
        dwHoverTime: 0,
    };
    // SAFETY: `track` is a valid struct for the duration of the call.
    unsafe {
        TrackMouseEvent(&mut track);
    }
}

fn toggle_maximize(parent: HWND) {
    // SAFETY: the parent is the live main window; posting keeps this window
    // procedure from re-entering through the resize.
    unsafe {
        let command = if IsZoomed(parent) != 0 {
            SC_RESTORE
        } else {
            SC_MAXIMIZE
        };
        PostMessageW(parent, WM_SYSCOMMAND, command as WPARAM, 0);
    }
}

fn handle_pointer(hwnd: HWND, msg: u32) {
    let outcome = OVERLAY.with_borrow_mut(|o| {
        let overlay = o.as_mut().filter(|o| o.hwnd == hwnd)?;
        let (event, click) = on_pointer(msg, overlay);
        Some((event, click, overlay.window.clone(), overlay.parent))
    });
    let Some((event, click, window, parent)) = outcome else {
        return;
    };
    if msg == WM_NCMOUSEMOVE {
        track_leave(hwnd);
    }
    if let Some(event) = event {
        emit(&window, event);
    }
    if click {
        toggle_maximize(parent);
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTMAXBUTTON as LRESULT,
        WM_NCMOUSEMOVE | WM_NCMOUSELEAVE | WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK
        | WM_NCLBUTTONUP => {
            handle_pointer(hwnd, msg);
            0
        }
        // No system menu from a right click on the button.
        WM_NCRBUTTONUP => 0,
        // Draws nothing: the webview's button is what shows.
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            // SAFETY: the BeginPaint/EndPaint pair only validates the region.
            unsafe {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                BeginPaint(hwnd, &mut ps);
                EndPaint(hwnd, &ps);
            }
            0
        }
        WM_NCDESTROY => {
            OVERLAY.with_borrow_mut(|o| {
                if o.as_ref().is_some_and(|o| o.hwnd == hwnd) {
                    *o = None;
                }
            });
            // SAFETY: forwarding to the default procedure of our own window.
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        // SAFETY: forwarding to the default procedure of our own window.
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}
