//! The D3D11 pieces: a device on the GPU that drives the captured monitor,
//! the video processor pass that scales a captured frame and converts it
//! (BGRA to NV12 for the stream, BGRA to small BGRA for thumbnails), and the
//! CPU-readable copies of its output.

use std::collections::HashMap;

use windows::core::Interface as _;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D,
    ID3D11VideoContext, ID3D11VideoDevice, ID3D11VideoProcessor, ID3D11VideoProcessorEnumerator,
    ID3D11VideoProcessorInputView, ID3D11VideoProcessorOutputView, D3D11_BIND_RENDER_TARGET,
    D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
    D3D11_SDK_VERSION, D3D11_TEX2D_VPIV, D3D11_TEX2D_VPOV, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
    D3D11_VIDEO_PROCESSOR_COLOR_SPACE, D3D11_VIDEO_PROCESSOR_CONTENT_DESC,
    D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT, D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC,
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC,
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_STREAM,
    D3D11_VIDEO_USAGE_PLAYBACK_NORMAL, D3D11_VPIV_DIMENSION_TEXTURE2D,
    D3D11_VPOV_DIMENSION_TEXTURE2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIDevice, IDXGIFactory1,
};
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::WinRT::Direct3D11::CreateDirect3D11DeviceFromDXGIDevice;

/// COM (and with it WinRT) entered as MTA for the current thread; left again
/// on drop when this call entered it.
pub struct ComScope(bool);

impl ComScope {
    pub fn enter() -> Self {
        // SAFETY: plain COM initialisation of the current thread.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComScope {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: balances the successful CoInitializeEx in `enter`.
            unsafe { CoUninitialize() };
        }
    }
}

/// A D3D11 device, its immediate context and the WinRT wrapper Windows
/// Graphics Capture takes.
pub struct Gpu {
    pub device: ID3D11Device,
    pub context: ID3D11DeviceContext,
    pub winrt: IDirect3DDevice,
}

/// The adapter whose output is `monitor`, so captured frames are not copied
/// between GPUs (a desktop with a graphics card and the CPU's own GPU).
fn adapter_for(monitor: Option<HMONITOR>) -> Option<IDXGIAdapter> {
    let monitor = monitor?;
    // SAFETY: plain DXGI enumeration; every returned object is owned.
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        let mut a = 0;
        while let Ok(adapter) = factory.EnumAdapters1(a) {
            let mut o = 0;
            while let Ok(output) = adapter.EnumOutputs(o) {
                if output.GetDesc().is_ok_and(|d| d.Monitor == monitor) {
                    return adapter.cast().ok();
                }
                o += 1;
            }
            a += 1;
        }
    }
    None
}

impl Gpu {
    /// A device on the GPU that drives `monitor` (the default GPU when it
    /// cannot be told).
    pub fn new(monitor: Option<HMONITOR>) -> Result<Self, String> {
        let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
        let adapter = adapter_for(monitor);
        let mut device = None;
        let mut context = None;
        // SAFETY: out pointers are live locals; the adapter, when given, is owned.
        let made = unsafe {
            match adapter.as_ref() {
                Some(a) => D3D11CreateDevice(
                    a,
                    D3D_DRIVER_TYPE_UNKNOWN,
                    HMODULE::default(),
                    flags,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                ),
                None => D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    HMODULE::default(),
                    flags,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                ),
            }
        };
        made.map_err(|e| format!("d3d11 device: {e}"))?;
        let (Some(device), Some(context)) = (device, context) else {
            return Err("d3d11 device: none".into());
        };
        // Windows Graphics Capture uses the device from its own threads.
        if let Ok(mt) = device.cast::<ID3D11Multithread>() {
            // SAFETY: a flag on the device's own interface.
            unsafe {
                let _ = mt.SetMultithreadProtected(true);
            }
        }
        let dxgi: IDXGIDevice = device.cast().map_err(|e| format!("dxgi device: {e}"))?;
        // SAFETY: wraps the live DXGI device for WinRT.
        let winrt = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }
            .and_then(|i| i.cast::<IDirect3DDevice>())
            .map_err(|e| format!("winrt device: {e}"))?;
        Ok(Self {
            device,
            context,
            winrt,
        })
    }

    pub fn texture(
        &self,
        width: u32,
        height: u32,
        format: DXGI_FORMAT,
        staging: bool,
    ) -> Result<ID3D11Texture2D, String> {
        create_texture(&self.device, width, height, format, staging)
    }
}

fn create_texture(
    device: &ID3D11Device,
    width: u32,
    height: u32,
    format: DXGI_FORMAT,
    staging: bool,
) -> Result<ID3D11Texture2D, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: if staging {
            D3D11_USAGE_STAGING
        } else {
            D3D11_USAGE_DEFAULT
        },
        BindFlags: if staging {
            0
        } else {
            D3D11_BIND_RENDER_TARGET.0 as u32
        },
        CPUAccessFlags: if staging {
            D3D11_CPU_ACCESS_READ.0 as u32
        } else {
            0
        },
        MiscFlags: 0,
    };
    let mut texture = None;
    // SAFETY: a valid description and a live out pointer.
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut texture)) }
        .map_err(|e| format!("texture {width}x{height}: {e}"))?;
    texture.ok_or_else(|| "texture: none".to_string())
}

/// The size of a texture.
pub fn texture_size(texture: &ID3D11Texture2D) -> (u32, u32) {
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    // SAFETY: fills a plain description.
    unsafe { texture.GetDesc(&mut desc) };
    (desc.Width, desc.Height)
}

/// Full-range RGB in.
const RGB_FULL: u32 = 0;
/// BT.709 limited-range YCbCr out: YCbCr_Matrix (bit 2) = 709, Nominal_Range
/// (bits 4-5) = 16-235. The page tags its frames the same way.
const YUV_709_LIMITED: u32 = (1 << 2) | (1 << 4);

/// One video processor pass from a `in_size` BGRA texture to an `out_size`
/// texture of `format`, on the GPU. Built for one pair of sizes; a new size
/// builds a new one.
pub struct Scaler {
    device: ID3D11Device,
    video: ID3D11VideoDevice,
    vcontext: ID3D11VideoContext,
    enumerator: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    pub output: ID3D11Texture2D,
    out_view: ID3D11VideoProcessorOutputView,
    pub in_size: (u32, u32),
    pub out_size: (u32, u32),
    /// Input views by texture: a frame pool reuses a few textures.
    inputs: HashMap<usize, ID3D11VideoProcessorInputView>,
    /// Set lazily when a captured texture cannot be read by the video
    /// processor directly: each frame is copied into this texture first.
    staged_input: Option<ID3D11Texture2D>,
    context: ID3D11DeviceContext,
}

impl Scaler {
    pub fn new(
        gpu: &Gpu,
        in_size: (u32, u32),
        out_size: (u32, u32),
        format: DXGI_FORMAT,
        fps: u32,
    ) -> Result<Self, String> {
        let video: ID3D11VideoDevice = gpu
            .device
            .cast()
            .map_err(|e| format!("video device: {e}"))?;
        let vcontext: ID3D11VideoContext = gpu
            .context
            .cast()
            .map_err(|e| format!("video context: {e}"))?;
        let rate = DXGI_RATIONAL {
            Numerator: fps.max(1),
            Denominator: 1,
        };
        let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate,
            InputWidth: in_size.0,
            InputHeight: in_size.1,
            OutputFrameRate: rate,
            OutputWidth: out_size.0,
            OutputHeight: out_size.1,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        // SAFETY (whole block): D3D11 calls with valid descriptions and live
        // out pointers on interfaces of one device.
        unsafe {
            let enumerator = video
                .CreateVideoProcessorEnumerator(&desc)
                .map_err(|e| format!("video processor: {e}"))?;
            let support = enumerator.CheckVideoProcessorFormat(format).unwrap_or(0);
            if support & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0 as u32 == 0 {
                return Err("unsupported: the GPU cannot convert to this format".into());
            }
            let processor = video
                .CreateVideoProcessor(&enumerator, 0)
                .map_err(|e| format!("video processor: {e}"))?;
            let output = gpu.texture(out_size.0, out_size.1, format, false)?;
            let view_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 {
                    Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 },
                },
            };
            let mut out_view = None;
            video
                .CreateVideoProcessorOutputView(
                    &output,
                    &enumerator,
                    &view_desc,
                    Some(&mut out_view),
                )
                .map_err(|e| format!("output view: {e}"))?;
            let out_view = out_view.ok_or_else(|| "output view: none".to_string())?;
            let out_space = if format == DXGI_FORMAT_NV12 {
                YUV_709_LIMITED
            } else {
                RGB_FULL
            };
            vcontext.VideoProcessorSetOutputColorSpace(
                &processor,
                &D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                    _bitfield: out_space,
                },
            );
            vcontext.VideoProcessorSetStreamColorSpace(
                &processor,
                0,
                &D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                    _bitfield: RGB_FULL,
                },
            );
            vcontext.VideoProcessorSetStreamFrameFormat(
                &processor,
                0,
                D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            );
            // No denoise or edge enhancement on screen content.
            vcontext.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            let full = RECT {
                left: 0,
                top: 0,
                right: out_size.0 as i32,
                bottom: out_size.1 as i32,
            };
            vcontext.VideoProcessorSetOutputTargetRect(&processor, true, Some(&full));
            vcontext.VideoProcessorSetStreamDestRect(&processor, 0, true, Some(&full));
            Ok(Self {
                video,
                vcontext,
                enumerator,
                processor,
                output,
                out_view,
                in_size,
                out_size,
                inputs: HashMap::new(),
                staged_input: None,
                context: gpu.context.clone(),
                device: gpu.device.clone(),
            })
        }
    }

    fn input_view(
        &mut self,
        input: &ID3D11Texture2D,
    ) -> Result<ID3D11VideoProcessorInputView, String> {
        let key = input.as_raw() as usize;
        if let Some(view) = self.inputs.get(&key) {
            return Ok(view.clone());
        }
        let desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
            FourCC: 0,
            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
            Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 {
                Texture2D: D3D11_TEX2D_VPIV {
                    MipSlice: 0,
                    ArraySlice: 0,
                },
            },
        };
        let mut view = None;
        // SAFETY: a texture of this device, a valid description, a live out pointer.
        unsafe {
            self.video.CreateVideoProcessorInputView(
                input,
                &self.enumerator,
                &desc,
                Some(&mut view),
            )
        }
        .map_err(|e| format!("input view: {e}"))?;
        let view = view.ok_or_else(|| "input view: none".to_string())?;
        // A frame pool has two or three textures; a recreated pool brings new ones.
        if self.inputs.len() >= 8 {
            self.inputs.clear();
        }
        self.inputs.insert(key, view.clone());
        Ok(view)
    }

    /// The view to read `input` through: directly when the processor takes
    /// the captured texture, else through a copy into a texture of our own.
    fn readable(
        &mut self,
        input: &ID3D11Texture2D,
    ) -> Result<ID3D11VideoProcessorInputView, String> {
        if self.staged_input.is_none() {
            match self.input_view(input) {
                Ok(view) => return Ok(view),
                Err(e) => {
                    log::info!("[host_capture] reading captured frames through a copy: {e}");
                    self.staged_input = Some(create_texture(
                        &self.device,
                        self.in_size.0,
                        self.in_size.1,
                        BGRA,
                        false,
                    )?);
                }
            }
        }
        let Some(copy) = self.staged_input.clone() else {
            return Err("input view: no copy texture".into());
        };
        // SAFETY: same device, same size and format (the processor was built
        // for the captured texture's size).
        unsafe { self.context.CopyResource(&copy, input) };
        self.input_view(&copy)
    }

    /// Scale the `content` part of `input` into `output`.
    pub fn blt(&mut self, input: &ID3D11Texture2D, content: (u32, u32)) -> Result<(), String> {
        let view = self.readable(input)?;
        let source = RECT {
            left: 0,
            top: 0,
            right: content.0.min(self.in_size.0) as i32,
            bottom: content.1.min(self.in_size.1) as i32,
        };
        let stream = D3D11_VIDEO_PROCESSOR_STREAM {
            Enable: true.into(),
            pInputSurface: std::mem::ManuallyDrop::new(Some(view)),
            ..Default::default()
        };
        let mut streams = [stream];
        // SAFETY: the processor, views and rects all belong to this device;
        // the stream array lives through the call.
        let result = unsafe {
            self.vcontext.VideoProcessorSetStreamSourceRect(
                &self.processor,
                0,
                true,
                Some(&source),
            );
            self.vcontext
                .VideoProcessorBlt(&self.processor, &self.out_view, 0, &streams)
        };
        // The stream held one reference to the view; give it back.
        // SAFETY: the field was set above and is dropped exactly once here.
        unsafe { std::mem::ManuallyDrop::drop(&mut streams[0].pInputSurface) };
        result.map_err(|e| format!("video processor pass: {e}"))
    }
}

/// The DXGI code a device loss reports: the share cannot go on.
pub fn device_lost(code: windows::core::HRESULT) -> bool {
    use windows::Win32::Graphics::Dxgi::{
        DXGI_ERROR_DEVICE_HUNG, DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET,
        DXGI_ERROR_DRIVER_INTERNAL_ERROR,
    };
    code == DXGI_ERROR_DEVICE_REMOVED
        || code == DXGI_ERROR_DEVICE_RESET
        || code == DXGI_ERROR_DEVICE_HUNG
        || code == DXGI_ERROR_DRIVER_INTERNAL_ERROR
}

pub const BGRA: DXGI_FORMAT = DXGI_FORMAT_B8G8R8A8_UNORM;
pub const NV12: DXGI_FORMAT = DXGI_FORMAT_NV12;
