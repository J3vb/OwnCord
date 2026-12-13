//! The picker's thumbnails: one Windows Graphics Capture frame per source,
//! shrunk on the GPU to `THUMB_WIDTH` wide and encoded as a small JPEG with
//! the Windows Imaging Component. Captures for every source start together
//! and get one short shared wait, so a listing costs about that wait however
//! many windows are open. A source that sends no frame in time (a minimised
//! window) shows its app's icon instead.

use std::time::{Duration, Instant};

use windows::core::{IInspectable, GUID};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureSession};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::HGLOBAL;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Texture2D, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR,
    IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CoCreateInstance, CLSCTX_INPROC_SERVER, STREAM_SEEK_END, STREAM_SEEK_SET,
};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;

use super::gpu::{texture_size, Gpu, Scaler, BGRA};
use super::item_for;
use crate::windows_capture::frames::{fit_size, SourceId};
use crate::windows_capture::sources::{CaptureSource, WindowFacts};

const THUMB_WIDTH: u32 = 320;
const THUMB_HEIGHT: u32 = 200;
/// How long the listing waits for every source's first frame.
const FRAME_WAIT: Duration = Duration::from_millis(350);
/// Sources thumbnailed per listing; the rest show their icon.
const MAX_CAPTURES: usize = 32;

struct Probe {
    index: usize,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
}

/// Fill `sources[i].thumbnail` for every source it can. `windows` are the
/// listed windows' facts, in the same order as the window entries.
pub fn fill(sources: &mut [CaptureSource], windows: &[WindowFacts]) {
    let gpu = match Gpu::new(None) {
        Ok(gpu) => gpu,
        Err(e) => {
            log::warn!("[host_capture] no thumbnails: {e}");
            return;
        }
    };
    let probes: Vec<Probe> = sources
        .iter()
        .enumerate()
        .filter(|(_, s)| {
            // A minimised window sends no frames until it is restored.
            !windows.iter().any(|w| {
                w.minimized
                    && SourceId::Window {
                        hwnd: w.hwnd,
                        pid: w.pid,
                    }
                    .format()
                        == s.id
            })
        })
        .take(MAX_CAPTURES)
        .filter_map(|(index, s)| start_probe(&gpu, index, &s.id))
        .collect();
    let deadline = Instant::now() + FRAME_WAIT;
    let mut left: Vec<Probe> = probes;
    while !left.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(15));
        left.retain(|probe| match probe.pool.TryGetNextFrame() {
            Ok(frame) => {
                sources[probe.index].thumbnail = thumbnail(&gpu, &frame);
                let _ = frame.Close();
                let _ = probe.session.Close();
                let _ = probe.pool.Close();
                false
            }
            Err(_) => true,
        });
    }
    for probe in left {
        let _ = probe.session.Close();
        let _ = probe.pool.Close();
    }
    for w in windows {
        let id = SourceId::Window {
            hwnd: w.hwnd,
            pid: w.pid,
        }
        .format();
        if let Some(source) = sources
            .iter_mut()
            .find(|s| s.id == id && s.thumbnail.is_none())
        {
            source.thumbnail = crate::windows_app_audio::exe_icon_url(w.pid);
        }
    }
}

fn start_probe(gpu: &Gpu, index: usize, id: &str) -> Option<Probe> {
    let source = SourceId::parse(id)?;
    let item = item_for(source).ok()?;
    let size = item.Size().ok()?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &gpu.winrt,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        1,
        size,
    )
    .ok()?;
    let _ = pool.FrameArrived(
        &TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(|_, _| Ok(())),
    );
    let session = pool.CreateCaptureSession(&item).ok()?;
    let _ = session.SetIsBorderRequired(false);
    let _ = session.SetIsCursorCaptureEnabled(false);
    session.StartCapture().ok()?;
    Some(Probe {
        index,
        pool,
        session,
    })
}

fn thumbnail(
    gpu: &Gpu,
    frame: &windows::Graphics::Capture::Direct3D11CaptureFrame,
) -> Option<String> {
    let texture: ID3D11Texture2D = frame
        .Surface()
        .and_then(|s| windows::core::Interface::cast::<IDirect3DDxgiInterfaceAccess>(&s))
        // SAFETY: the surface of a live frame of our own device.
        .and_then(|a| unsafe { a.GetInterface::<ID3D11Texture2D>() })
        .ok()?;
    let content = frame.ContentSize().ok()?;
    let in_size = texture_size(&texture);
    let cw = u32::try_from(content.Width).ok()?.min(in_size.0);
    let ch = u32::try_from(content.Height).ok()?.min(in_size.1);
    let out = fit_size(cw, ch, THUMB_WIDTH, THUMB_HEIGHT);
    let mut scaler = Scaler::new(gpu, in_size, out, BGRA, 1).ok()?;
    scaler.blt(&texture, (cw, ch)).ok()?;
    let staging = gpu.texture(out.0, out.1, BGRA, true).ok()?;
    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    // SAFETY: copy between two textures of this device with the same size
    // and format, then a blocking map of the staging copy, unmapped below.
    let bgr = unsafe {
        gpu.context.CopyResource(&staging, &scaler.output);
        gpu.context
            .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .ok()?;
        let pitch = mapped.RowPitch as usize;
        let src = std::slice::from_raw_parts(mapped.pData as *const u8, pitch * out.1 as usize);
        let bgr = bgra_to_bgr(src, pitch, out.0, out.1);
        gpu.context.Unmap(&staging, 0);
        bgr
    };
    jpeg_data_url(&bgr, out.0, out.1)
}

/// Tightly packed 24-bit BGR from rows of `pitch` bytes of BGRA.
fn bgra_to_bgr(src: &[u8], pitch: usize, width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let mut out = Vec::with_capacity(w * h * 3);
    for row in 0..h {
        let line = &src[row * pitch..row * pitch + w * 4];
        for px in line.as_chunks::<4>().0 {
            out.extend_from_slice(&px[..3]);
        }
    }
    out
}

fn jpeg_data_url(bgr: &[u8], width: u32, height: u32) -> Option<String> {
    // SAFETY (whole block): WIC and stream calls with live objects, valid
    // GUID pointers and buffers whose lengths are passed with them.
    unsafe {
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true).ok()?;
        let encoder = factory
            .CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())
            .ok()?;
        encoder.Initialize(&stream, WICBitmapEncoderNoCache).ok()?;
        let mut frame = None;
        let mut options = None;
        encoder.CreateNewFrame(&mut frame, &mut options).ok()?;
        let frame = frame?;
        frame.Initialize(options.as_ref()).ok()?;
        frame.SetSize(width, height).ok()?;
        let mut format: GUID = GUID_WICPixelFormat24bppBGR;
        frame.SetPixelFormat(&mut format).ok()?;
        if format != GUID_WICPixelFormat24bppBGR {
            return None;
        }
        frame.WritePixels(height, width * 3, bgr).ok()?;
        frame.Commit().ok()?;
        encoder.Commit().ok()?;
        let mut size = 0u64;
        stream.Seek(0, STREAM_SEEK_END, Some(&mut size)).ok()?;
        stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
        let mut bytes = vec![0u8; usize::try_from(size).ok()?];
        let mut read = 0u32;
        stream
            .Read(
                bytes.as_mut_ptr().cast(),
                u32::try_from(bytes.len()).ok()?,
                Some(&mut read),
            )
            .ok()
            .ok()?;
        bytes.truncate(read as usize);
        Some(format!(
            "data:image/jpeg;base64,{}",
            crate::windows_app_audio::base64_encode(&bytes)
        ))
    }
}
