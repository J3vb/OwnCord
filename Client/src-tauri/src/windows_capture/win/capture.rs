//! The capture thread: Windows Graphics Capture frames in, scaled NV12 frames
//! out into the page's shared buffers.
//!
//! Per frame: drop it if it comes faster than the share's rate; otherwise one
//! video processor pass scales and converts it on the GPU, and a copy goes to
//! one of three CPU-readable textures. Those are mapped without waiting
//! (`DO_NOT_WAIT`): a GPU still busy with a game leaves the copy pending and
//! the thread carries on, so it never stalls behind the GPU the way a blocking
//! read would. A mapped frame is written tightly packed into a slot the page
//! has released and signalled; with no free slot the frame is skipped.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use windows::core::{IInspectable, Interface as _};
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Texture2D, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_FLAG_DO_NOT_WAIT, D3D11_MAP_READ,
};
use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
use windows::Win32::Graphics::Gdi::{MonitorFromWindow, HMONITOR, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;

use super::gpu::{device_lost, texture_size, ComScope, Gpu, Scaler, NV12};
use super::{hwnd_of, item_for, monitors, SharedSlot};
use crate::windows_capture::frames::{fit_size, pack_nv12, Pacer, SourceId};
use crate::windows_capture::{end_kind, CaptureParams, Link};

/// CPU-readable copies in flight; one more than the page's slots would only
/// add delay.
const STAGING: usize = 3;
/// How long the thread sleeps with nothing to do; a frame or a stop wakes it.
const IDLE_WAIT: Duration = Duration::from_millis(100);
/// How often a pending copy is looked at again.
const READBACK_POLL: Duration = Duration::from_millis(2);
/// A capture whose every frame fails for this long ends as failed.
const FAILING_LIMIT: Duration = Duration::from_secs(2);

/// Wakes the capture thread: a frame arrived, or the source closed.
#[derive(Default)]
struct Bell {
    rung: Mutex<bool>,
    cv: Condvar,
}

impl Bell {
    fn ring(&self) {
        *crate::sync::lock(&self.rung) = true;
        self.cv.notify_one();
    }

    fn wait(&self, timeout: Duration) {
        let guard = crate::sync::lock(&self.rung);
        let (mut rung, _) = self
            .cv
            .wait_timeout_while(guard, timeout, |rung| !*rung)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *rung = false;
    }
}

/// A copy waiting to be read: which staging texture, its size and when it was
/// captured.
struct Pending {
    staging: usize,
    width: u32,
    height: u32,
    timestamp_us: u64,
}

enum Outcome {
    Stopped,
    Ended,
    Failed(String),
}

struct Capture {
    gpu: Gpu,
    item: GraphicsCaptureItem,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    pool_size: SizeInt32,
    bell: Arc<Bell>,
    closed: Arc<AtomicBool>,
    scaler: Option<Scaler>,
    staging: Vec<ID3D11Texture2D>,
    pending: VecDeque<Pending>,
    pacer: Pacer,
    params: CaptureParams,
}

fn monitor_of(source: SourceId) -> Option<HMONITOR> {
    match source {
        SourceId::Screen { monitor } => monitors()
            .into_iter()
            .find(|m| m.handle.0 as usize as u64 == monitor)
            .map(|m| m.handle),
        // SAFETY: a read-only query; a dead window gives the nearest monitor.
        SourceId::Window { hwnd, .. } => {
            Some(unsafe { MonitorFromWindow(hwnd_of(hwnd), MONITOR_DEFAULTTONEAREST) })
        }
    }
}

fn win_err(step: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |e| format!("{step}: {e}")
}

impl Capture {
    fn open(params: CaptureParams) -> Result<Self, String> {
        let gpu = Gpu::new(monitor_of(params.source))?;
        let item = item_for(params.source)?;
        let size = item.Size().map_err(win_err("capture size"))?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &gpu.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(win_err("frame pool"))?;
        let bell = Arc::new(Bell::default());
        let closed = Arc::new(AtomicBool::new(false));
        {
            let bell = bell.clone();
            pool.FrameArrived(
                &TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |_, _| {
                    bell.ring();
                    Ok(())
                }),
            )
            .map_err(win_err("frame event"))?;
        }
        {
            let (bell, closed) = (bell.clone(), closed.clone());
            item.Closed(
                &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
                    closed.store(true, Ordering::Release);
                    bell.ring();
                    Ok(())
                }),
            )
            .map_err(win_err("closed event"))?;
        }
        let session = pool
            .CreateCaptureSession(&item)
            .map_err(win_err("capture session"))?;
        // Windows 11 only; older builds keep the yellow frame around the source.
        let _ = session.SetIsBorderRequired(false);
        let _ = session.SetIsCursorCaptureEnabled(params.cursor);
        // Windows 11 24H2: the compositor itself sends no faster than needed.
        let interval = 10_000_000 / i64::from(params.fps.max(1));
        let _ = session.SetMinUpdateInterval(TimeSpan {
            Duration: interval * 9 / 10,
        });
        session.StartCapture().map_err(win_err("start capture"))?;
        Ok(Self {
            gpu,
            item,
            pool,
            session,
            pool_size: size,
            bell,
            closed,
            scaler: None,
            staging: Vec::new(),
            pending: VecDeque::new(),
            pacer: Pacer::new(params.fps),
            params,
        })
    }

    /// A scaler and staging copies for `in_size` -> `out_size`, rebuilt when
    /// either changes (a resized window). Copies still pending for the old size
    /// are dropped.
    fn ensure_pipeline(&mut self, in_size: (u32, u32), out_size: (u32, u32)) -> Result<(), String> {
        if self
            .scaler
            .as_ref()
            .is_some_and(|s| s.in_size == in_size && s.out_size == out_size)
        {
            return Ok(());
        }
        self.pending.clear();
        self.scaler = None;
        self.staging.clear();
        // Built whole before it is kept: a half-built pipeline would match the
        // sizes next frame and drop every frame after.
        let scaler = Scaler::new(&self.gpu, in_size, out_size, NV12, self.params.fps)?;
        let mut staging = Vec::with_capacity(STAGING);
        for _ in 0..STAGING {
            staging.push(self.gpu.texture(out_size.0, out_size.1, NV12, true)?);
        }
        self.scaler = Some(scaler);
        self.staging = staging;
        Ok(())
    }

    fn free_staging(&self) -> Option<usize> {
        (0..self.staging.len()).find(|i| !self.pending.iter().any(|p| p.staging == *i))
    }

    /// Scale one captured frame and start its copy. Returns the size it went
    /// out at, or None when it was dropped.
    fn on_frame(
        &mut self,
        link: &Link,
        frame: &Direct3D11CaptureFrame,
    ) -> Result<Option<(u32, u32)>, String> {
        let time = frame.SystemRelativeTime().map_err(win_err("frame time"))?;
        if !self.pacer.accept(time.Duration) {
            return Ok(None);
        }
        // Check backlog before any D3D11 blit or staging readback work runs so
        // dropped frames consume zero GPU or PCIe bandwidth.
        if self.pending.len() >= STAGING || !link.has_free_slot(Instant::now()) {
            return Ok(None);
        }
        let content = frame.ContentSize().map_err(win_err("frame size"))?;
        let texture: ID3D11Texture2D = frame
            .Surface()
            .and_then(|s| s.cast::<IDirect3DDxgiInterfaceAccess>())
            // SAFETY: the surface of a live frame of our own device.
            .and_then(|a| unsafe { a.GetInterface::<ID3D11Texture2D>() })
            .map_err(win_err("frame texture"))?;
        let tex_size = texture_size(&texture);
        let cw = u32::try_from(content.Width).unwrap_or(0).min(tex_size.0);
        let ch = u32::try_from(content.Height).unwrap_or(0).min(tex_size.1);
        if cw < 2 || ch < 2 {
            return Ok(None);
        }
        let out = fit_size(cw, ch, self.params.max_width, self.params.max_height);
        self.ensure_pipeline(tex_size, out)?;
        let Some(index) = self.free_staging() else {
            return Ok(None);
        };
        let Some(scaler) = self.scaler.as_mut() else {
            return Ok(None);
        };
        scaler.blt(&texture, (cw, ch))?;
        // SAFETY: both textures belong to this device and have the same size
        // and format.
        unsafe {
            self.gpu
                .context
                .CopyResource(&self.staging[index], &scaler.output);
            // Start the GPU on it now, so the copy is done by the next look.
            self.gpu.context.Flush();
        }
        self.pending.push_back(Pending {
            staging: index,
            width: out.0,
            height: out.1,
            timestamp_us: u64::try_from(time.Duration / 10).unwrap_or(0),
        });
        if content != self.pool_size {
            // The window changed size: later frames come at the new size.
            self.pool
                .Recreate(
                    &self.gpu.winrt,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    2,
                    content,
                )
                .map_err(win_err("frame pool resize"))?;
            self.pool_size = content;
        }
        Ok(Some(out))
    }

    fn apply_reconfigure(&mut self, cfg: crate::windows_capture::Reconfigure) {
        let fps_changed = self.params.fps != cfg.fps;
        self.params.max_width = cfg.max_width;
        self.params.max_height = cfg.max_height;
        self.params.fps = cfg.fps;
        self.pacer.set_fps(cfg.fps);
        if fps_changed {
            let interval = 10_000_000 / i64::from(cfg.fps.clamp(1, 240));
            let _ = self.session.SetMinUpdateInterval(TimeSpan {
                Duration: interval * 9 / 10,
            });
        }
        if self.params.cursor != cfg.cursor {
            self.params.cursor = cfg.cursor;
            let _ = self.session.SetIsCursorCaptureEnabled(cfg.cursor);
        }
    }

    /// Hand every finished copy to the page, oldest first, stopping at the
    /// first the GPU has not finished.
    fn flush(&mut self, link: &Link, buffers: &[SharedSlot]) -> Result<(), String> {
        while let Some(p) = self.pending.front() {
            let staging = &self.staging[p.staging];
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            // SAFETY: a staging texture of this device, mapped for reading
            // without waiting; unmapped below on every path that mapped it.
            let map = unsafe {
                self.gpu.context.Map(
                    staging,
                    0,
                    D3D11_MAP_READ,
                    D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32,
                    Some(&mut mapped),
                )
            };
            match map {
                Err(e) if e.code() == DXGI_ERROR_WAS_STILL_DRAWING => return Ok(()),
                Err(e) if device_lost(e.code()) => return Err(format!("device lost: {e}")),
                Err(e) => {
                    log::debug!("[host_capture] a frame copy could not be read: {e}");
                }
                Ok(()) => {
                    deliver(link, buffers, &mapped, p);
                    // SAFETY: mapped just above.
                    unsafe { self.gpu.context.Unmap(staging, 0) };
                }
            }
            self.pending.pop_front();
        }
        Ok(())
    }

    fn pump(
        &mut self,
        link: &Link,
        buffers: &[SharedSlot],
        first: &Sender<Result<(u32, u32), String>>,
    ) -> Outcome {
        let mut announced = false;
        // Since when every frame has failed: a capture that keeps failing ends
        // with a message rather than sending nothing for ever.
        let mut failing_since: Option<Instant> = None;
        loop {
            if link.stopped() {
                return Outcome::Stopped;
            }
            if self.closed.load(Ordering::Acquire) {
                return Outcome::Ended;
            }
            self.bell.wait(if self.pending.is_empty() {
                IDLE_WAIT
            } else {
                READBACK_POLL
            });
            // Drain finished staging readbacks first to free ring slots before
            // evaluating incoming capture frames.
            if let Err(e) = self.flush(link, buffers) {
                return Outcome::Failed(e);
            }
            if let Some(cfg) = link.take_reconfigure() {
                self.apply_reconfigure(cfg);
            }
            // Only the newest frame matters; older ones go back to the pool.
            let mut latest = None;
            while let Ok(frame) = self.pool.TryGetNextFrame() {
                if let Some(old) = latest.replace(frame) {
                    let _ = Direct3D11CaptureFrame::Close(&old);
                }
            }
            if let Some(frame) = latest {
                let result = self.on_frame(link, &frame);
                let _ = frame.Close();
                match result {
                    Ok(Some(size)) => {
                        failing_since = None;
                        if !announced {
                            announced = true;
                            let _ = first.send(Ok(size));
                        }
                    }
                    Ok(None) => {}
                    Err(e) if e.starts_with("unsupported") => return Outcome::Failed(e),
                    Err(e) => {
                        log::debug!("[host_capture] frame skipped: {e}");
                        let since = *failing_since.get_or_insert_with(Instant::now);
                        if since.elapsed() >= FAILING_LIMIT {
                            return Outcome::Failed(format!("every frame failed: {e}"));
                        }
                    }
                }
            }
            // SAFETY: a plain query on our own device.
            if let Err(e) = unsafe { self.gpu.device.GetDeviceRemovedReason() } {
                return Outcome::Failed(format!("device lost: {e}"));
            }
            if let Err(e) = self.flush(link, buffers) {
                return Outcome::Failed(e);
            }
        }
    }

    fn close(&self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
        let _ = &self.item;
    }
}

/// Write one mapped NV12 copy into a free slot and signal it, or skip it when
/// the page holds every slot.
fn deliver(link: &Link, buffers: &[SharedSlot], mapped: &D3D11_MAPPED_SUBRESOURCE, p: &Pending) {
    let Some(slot) = link.take_slot() else {
        return;
    };
    let Some(target) = buffers.get(slot) else {
        link.abandon_slot(slot);
        return;
    };
    let pitch = mapped.RowPitch as usize;
    let rows = p.height as usize * 3 / 2;
    // SAFETY: the mapping holds `rows` rows of `pitch` bytes (NV12: the UV
    // plane follows the Y plane at `pitch * height`). The shared buffer is
    // `target.len` bytes, alive until this thread has ended, and only this
    // thread writes into a slot it took from the ring.
    let written = unsafe {
        let src = std::slice::from_raw_parts(mapped.pData as *const u8, pitch * rows);
        let out = std::slice::from_raw_parts_mut(target.ptr as *mut u8, target.len);
        pack_nv12(src, pitch, p.width, p.height, out)
    };
    if written {
        link.post_frame(slot, p.width, p.height, p.timestamp_us);
    } else {
        link.abandon_slot(slot);
    }
}

/// The capture thread's body. Sends the first frame's size (or why it could
/// not start) on `first`, then runs until stopped or the source ends.
pub fn run(
    params: CaptureParams,
    link: &Link,
    buffers: &[SharedSlot],
    first: &Sender<Result<(u32, u32), String>>,
) {
    let _com = ComScope::enter();
    let mut capture = match Capture::open(params) {
        Ok(capture) => capture,
        Err(e) => {
            log::warn!("[host_capture] session {} did not start: {e}", link.session);
            let _ = first.send(Err(e));
            return;
        }
    };
    let outcome = capture.pump(link, buffers, first);
    capture.close();
    match outcome {
        Outcome::Stopped => {}
        Outcome::Ended => {
            log::info!("[host_capture] session {}: the source closed", link.session);
            link.post_end(end_kind(false));
        }
        Outcome::Failed(e) => {
            log::warn!("[host_capture] session {} failed: {e}", link.session);
            let _ = first.send(Err(e));
            link.post_end(end_kind(true));
        }
    }
}
