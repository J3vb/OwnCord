//! The Windows side of OwnCord's own share capture: the window and monitor
//! lists, the WebView2 shared buffers, and the capture thread (`capture.rs`,
//! with the GPU work in `gpu.rs` and the picker thumbnails in `thumbs.rs`).
//!
//! Only these calls touch another app: `EnumWindows` and the read-only window
//! queries (title, class, style, size, owning pid), DWM's cloaked flag, and
//! Windows Graphics Capture of the window or monitor the user picked. No
//! process is opened beyond `PROCESS_QUERY_LIMITED_INFORMATION` (for an app's
//! icon), nothing is injected and nothing is read from another process.

mod capture;
mod gpu;
mod thumbs;

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::Arc;

use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17, ICoreWebView2_2,
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
};
use windows::core::{BOOL, HSTRING, PCWSTR};
use windows::Graphics::Capture::{GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, EnumDisplaySettingsW, GetMonitorInfoW, DEVMODEW, ENUM_CURRENT_SETTINGS,
    HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, GWL_EXSTYLE, GW_OWNER,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::frames::{SourceId, SLOTS};
use super::sources::{self, CaptureSource, WindowFacts};
use super::{CaptureParams, Link};

/// One shared buffer as the capture thread writes it: its address in this
/// process and its size. The COM object stays on the UI thread
/// (`BUFFERS`), which closes it only after the capture thread has ended.
pub struct SharedSlot {
    pub ptr: usize,
    pub len: usize,
}

thread_local! {
    /// The shared buffers of each live session, on the UI thread only: WebView2
    /// objects belong to the thread that made them.
    static BUFFERS: RefCell<HashMap<u32, Vec<ICoreWebView2SharedBuffer>>> =
        RefCell::new(HashMap::new());
}

pub fn available() -> bool {
    GraphicsCaptureSession::IsSupported().unwrap_or(false)
}

// -- monitors ----------------------------------------------------------------

/// A monitor as the picker shows it.
pub(super) struct Monitor {
    pub handle: HMONITOR,
    /// Windows' display number ("\\.\DISPLAY2" is 2), or 0 when unreadable.
    pub number: usize,
    pub width: i32,
    pub height: i32,
    pub refresh_hz: Option<u32>,
}

unsafe extern "system" fn collect_monitor(
    handle: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    out: LPARAM,
) -> BOOL {
    // SAFETY: `out` is the Vec `monitors` passed, alive for the enumeration.
    let list = unsafe { &mut *(out.0 as *mut Vec<HMONITOR>) };
    list.push(handle);
    BOOL(1)
}

fn display_number(device: &[u16]) -> usize {
    let name = String::from_utf16_lossy(device);
    let digits: String = name
        .trim_end_matches('\0')
        .chars()
        .rev()
        .take_while(char::is_ascii_digit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    digits.parse().unwrap_or(0)
}

fn describe_monitor(handle: HMONITOR) -> Option<Monitor> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    // SAFETY: `info` is a MONITORINFOEXW with its size set, which
    // GetMonitorInfoW accepts through the MONITORINFO pointer.
    let ok =
        unsafe { GetMonitorInfoW(handle, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO) };
    if !ok.as_bool() {
        return None;
    }
    let r = info.monitorInfo.rcMonitor;
    let mut mode = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    // SAFETY: szDevice is the NUL-terminated name GetMonitorInfoW filled;
    // `mode` has its size set.
    let refresh = unsafe {
        EnumDisplaySettingsW(
            PCWSTR(info.szDevice.as_ptr()),
            ENUM_CURRENT_SETTINGS,
            &mut mode,
        )
    };
    Some(Monitor {
        handle,
        number: display_number(&info.szDevice),
        width: r.right - r.left,
        height: r.bottom - r.top,
        refresh_hz: (refresh.as_bool() && mode.dmDisplayFrequency > 1)
            .then_some(mode.dmDisplayFrequency),
    })
}

pub(super) fn monitors() -> Vec<Monitor> {
    let mut handles: Vec<HMONITOR> = Vec::new();
    // SAFETY: the callback only pushes into `handles`, which outlives the call.
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(collect_monitor),
            LPARAM(&mut handles as *mut Vec<HMONITOR> as isize),
        );
    }
    let mut list: Vec<Monitor> = handles.into_iter().filter_map(describe_monitor).collect();
    list.sort_by_key(|m| (m.number == 0, m.number));
    list
}

// -- windows -----------------------------------------------------------------

fn text_of(hwnd: HWND, class: bool) -> String {
    let mut buf = [0u16; 512];
    // SAFETY: the buffer and its length go together; a dead window gives 0.
    let n = unsafe {
        if class {
            GetClassNameW(hwnd, &mut buf)
        } else {
            GetWindowTextW(hwnd, &mut buf)
        }
    };
    String::from_utf16_lossy(&buf[..usize::try_from(n).unwrap_or(0).min(buf.len())])
}

fn facts_of(hwnd: HWND) -> WindowFacts {
    let mut pid = 0u32;
    let mut rect = RECT::default();
    let mut cloaked = 0u32;
    // SAFETY: read-only queries on a window handle EnumWindows just gave;
    // each out pointer is a live local of the right size.
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let _ = GetWindowRect(hwnd, &mut rect);
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        WindowFacts {
            hwnd: hwnd.0 as u64,
            pid,
            title: text_of(hwnd, false),
            class: text_of(hwnd, true),
            visible: IsWindowVisible(hwnd).as_bool(),
            cloaked: cloaked != 0,
            tool_window: ex & WS_EX_TOOLWINDOW.0 != 0,
            app_window: ex & WS_EX_APPWINDOW.0 != 0,
            has_owner: GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()),
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
            minimized: IsIconic(hwnd).as_bool(),
        }
    }
}

unsafe extern "system" fn collect_window(hwnd: HWND, out: LPARAM) -> BOOL {
    // SAFETY: `out` is the Vec `windows` passed, alive for the enumeration.
    let list = unsafe { &mut *(out.0 as *mut Vec<WindowFacts>) };
    list.push(facts_of(hwnd));
    BOOL(1)
}

pub(super) fn windows() -> Vec<WindowFacts> {
    let mut all: Vec<WindowFacts> = Vec::new();
    // SAFETY: the callback only pushes into `all`, which outlives the call.
    unsafe {
        let _ = EnumWindows(
            Some(collect_window),
            LPARAM(&mut all as *mut Vec<WindowFacts> as isize),
        );
    }
    sources::shareable_windows(all, &crate::windows_app_audio::own_tree())
}

// -- capture items -------------------------------------------------------------

pub(super) fn hwnd_of(raw: u64) -> HWND {
    HWND(raw as usize as *mut c_void)
}

/// The capture item for `source`, after checking it is still what was listed:
/// the window still belongs to the same process, the monitor is still
/// attached.
pub(super) fn item_for(source: SourceId) -> Result<GraphicsCaptureItem, String> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
        .map_err(|e| format!("capture interop: {e}"))?;
    match source {
        SourceId::Window { hwnd, pid } => {
            let hwnd = hwnd_of(hwnd);
            let mut owner = 0u32;
            // SAFETY: read-only checks on a window handle; a dead one fails.
            let alive = unsafe {
                IsWindow(Some(hwnd)).as_bool() && {
                    GetWindowThreadProcessId(hwnd, Some(&mut owner));
                    owner == pid
                }
            };
            // OwnCord's own windows are never shared (the picker lists none).
            if !alive || crate::windows_app_audio::own_tree().contains(&owner) {
                return Err("not_found".into());
            }
            // SAFETY: a live top-level window handle.
            unsafe { interop.CreateForWindow(hwnd) }.map_err(|e| format!("capture item: {e}"))
        }
        SourceId::Screen { monitor } => {
            let handle = monitors()
                .into_iter()
                .find(|m| m.handle.0 as usize as u64 == monitor)
                .ok_or_else(|| "not_found".to_string())?
                .handle;
            // SAFETY: a monitor handle the live enumeration just returned.
            unsafe { interop.CreateForMonitor(handle) }.map_err(|e| format!("capture item: {e}"))
        }
    }
}

pub fn source_size(source: SourceId) -> Result<(u32, u32), String> {
    let _com = gpu::ComScope::enter();
    let size = item_for(source)?
        .Size()
        .map_err(|e| format!("capture size: {e}"))?;
    Ok((
        u32::try_from(size.Width).unwrap_or(0),
        u32::try_from(size.Height).unwrap_or(0),
    ))
}

pub fn list_sources(thumbnails: bool) -> Result<Vec<CaptureSource>, String> {
    let _com = gpu::ComScope::enter();
    let screens = monitors();
    let windows = windows();
    let mut out = Vec::with_capacity(screens.len() + windows.len());
    for (i, m) in screens.iter().enumerate() {
        let number = if m.number == 0 { i } else { m.number - 1 };
        out.push(CaptureSource {
            id: SourceId::Screen {
                monitor: m.handle.0 as usize as u64,
            }
            .format(),
            kind: "screen",
            title: sources::screen_title(number, m.width, m.height),
            thumbnail: None,
            refresh_hz: m.refresh_hz,
        });
    }
    for w in &windows {
        out.push(CaptureSource {
            id: SourceId::Window {
                hwnd: w.hwnd,
                pid: w.pid,
            }
            .format(),
            kind: "window",
            title: w.title.clone(),
            thumbnail: None,
            refresh_hz: None,
        });
    }
    if thumbnails {
        thumbs::fill(&mut out, &windows);
    }
    Ok(out)
}

// -- shared buffers ------------------------------------------------------------

/// Make `SLOTS` shared buffers of `capacity` bytes on the UI thread and post
/// each to the page with `{"ownCordCapture":<session>,"slot":k}`. The page
/// keeps them until the session's socket closes.
pub async fn post_buffers(
    window: &WebviewWindow,
    session: u32,
    capacity: usize,
) -> Result<Vec<SharedSlot>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<Vec<SharedSlot>, String>>();
    let sent = window.with_webview(move |webview| {
        // SAFETY: COM calls on the live controller, on the webview's own
        // thread, which is where the buffers are stored and later closed.
        let made = unsafe { make_buffers(&webview.controller(), session, capacity) };
        let _ = tx.send(made);
    });
    if let Err(e) = sent {
        return Err(format!("shared buffers: {e}"));
    }
    rx.await
        .map_err(|_| "shared buffers: the page went away".to_string())?
}

unsafe fn make_buffers(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    session: u32,
    capacity: usize,
) -> Result<Vec<SharedSlot>, String> {
    let fail = |step: &str, e: windows::core::Error| format!("shared buffers ({step}): {e}");
    // SAFETY (whole block): COM calls on interfaces of the live webview,
    // made on its own thread; `Buffer` gives the mapping's address in this
    // process, valid until the buffer is closed.
    unsafe {
        let core = controller.CoreWebView2().map_err(|e| fail("core", e))?;
        let env: ICoreWebView2Environment12 = core
            .cast::<ICoreWebView2_2>()
            .and_then(|c| c.Environment())
            .and_then(|env| env.cast())
            .map_err(|e| fail("environment", e))?;
        let poster: ICoreWebView2_17 = core.cast().map_err(|e| fail("post", e))?;
        let mut made = Vec::with_capacity(SLOTS);
        let mut slots = Vec::with_capacity(SLOTS);
        for k in 0..SLOTS {
            let buffer = env
                .CreateSharedBuffer(capacity as u64)
                .map_err(|e| fail("create", e))?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            buffer.Buffer(&mut ptr).map_err(|e| fail("map", e))?;
            if ptr.is_null() {
                return Err("shared buffers: no mapping".into());
            }
            let json = HSTRING::from(format!(r#"{{"ownCordCapture":{session},"slot":{k}}}"#));
            made.push(buffer);
            slots.push(SharedSlot {
                ptr: ptr as usize,
                len: capacity,
            });
            poster
                .PostSharedBufferToScript(
                    made.last(),
                    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                    PCWSTR(json.as_ptr()),
                )
                .map_err(|e| fail("post", e))?;
        }
        BUFFERS.with(|b| b.borrow_mut().insert(session, made));
        Ok(slots)
    }
}

/// At exit: drop the sessions' buffers without closing them. The process is
/// ending and WebView2 may already be torn down, so no COM call is made on
/// them, here or in the thread-local's destructor.
pub fn forget_buffers() {
    let all = BUFFERS.with(|b| std::mem::take(&mut *b.borrow_mut()));
    std::mem::forget(all);
}

/// Close session `session`'s buffers on the UI thread. The capture thread
/// has ended by now, so nothing writes into them any more.
pub fn close_buffers(window: &WebviewWindow, session: u32) {
    let closed = window.with_webview(move |_| {
        let buffers = BUFFERS.with(|b| b.borrow_mut().remove(&session));
        for buffer in buffers.into_iter().flatten() {
            // SAFETY: the buffer was made on this thread and nothing in this
            // process uses its mapping any more.
            if let Err(e) = unsafe { buffer.Close() } {
                log::debug!("[host_capture] closing a shared buffer: {e}");
            }
        }
    });
    if let Err(e) = closed {
        log::warn!("[host_capture] shared buffers of session {session} not closed: {e}");
    }
}

pub fn spawn_capture(
    params: CaptureParams,
    link: Arc<Link>,
    buffers: Vec<SharedSlot>,
    first: std::sync::mpsc::Sender<Result<(u32, u32), String>>,
) -> Result<std::thread::JoinHandle<()>, String> {
    std::thread::Builder::new()
        .name("screen-capture".into())
        .spawn(move || capture::run(params, &link, &buffers, &first))
        .map_err(|e| format!("capture thread: {e}"))
}

use windows::core::Interface as _;
