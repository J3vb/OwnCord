use super::*;
use crate::native_voice::video::pack_i420;

/// The capture count is process-wide: tests that start captures take
/// turns.
static SERIAL: Mutex<()> = Mutex::new(());

/// What the start loop reports for a grab source, driven until it
/// returns or a stop 300 ms in; `None` when it sent nothing.
fn start_result(
    mut grab: fn() -> Grab,
    first_frame_timeout: Option<Duration>,
    failed: &str,
) -> Option<Result<(u32, u32), String>> {
    let shared = Shared {
        options: Mutex::new(CaptureOptions {
            fps: 30.0,
            max_width: 0,
            max_height: 0,
        }),
        raw: Mutex::new(None),
        source: Mutex::new(None),
        preview: Mutex::new(Arc::new(watch::channel(None).0)),
        pool: Mutex::new(FramePool::default()),
    };
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        let _ = stop_tx.send(());
    });
    let (ready_tx, mut ready_rx) = oneshot::channel();
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    run_loop(
        &mut grab,
        &shared,
        &stop_rx,
        &mut Some(ready_tx),
        first_frame_timeout,
        failed,
        || {},
    );
    stopper.join().unwrap();
    rt.block_on(&mut ready_rx).ok()
}

/// 120 fps is the share's top rate: the loop must keep the 8.3 ms grid
/// rather than drift to a slower rate. The bound is loose enough for a
/// busy CI runner.
#[test]
fn a_120_fps_capture_paces_near_one_frame_per_8_ms() {
    let shared = Shared {
        options: Mutex::new(CaptureOptions {
            fps: 120.0,
            max_width: 0,
            max_height: 0,
        }),
        raw: Mutex::new(None),
        source: Mutex::new(None),
        preview: Mutex::new(Arc::new(watch::channel(None).0)),
        pool: Mutex::new(FramePool::default()),
    };
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        let _ = stop_tx.send(());
    });
    let mut frames = 0usize;
    let mut grab = || {
        frames += 1;
        Grab::Frame(bars(64, 36, frames))
    };
    let (ready_tx, _ready_rx) = oneshot::channel();
    let began = Instant::now();
    run_loop(
        &mut grab,
        &shared,
        &stop_rx,
        &mut Some(ready_tx),
        None,
        FAILED,
        || {},
    );
    let elapsed = began.elapsed().as_secs_f64();
    stopper.join().unwrap();
    let rate = frames as f64 / elapsed;
    assert!(
        (90.0..=125.0).contains(&rate),
        "{frames} frames in {elapsed:.3}s is {rate:.1} fps"
    );
}

/// voice #9: a picked source that never yields a first frame must not
/// spin the start loop forever — the shared enableScreenshare awaits
/// `ready`. The timeout is a failure the user is told about.
#[test]
fn a_capture_that_never_produces_a_first_frame_times_out_as_a_failure() {
    assert_eq!(
        start_result(|| Grab::Pending, Some(Duration::from_millis(20)), FAILED),
        Some(Err(TIMED_OUT.to_string()))
    );
}

/// A portal capture is not bounded: the user may take as long as they
/// like in the portal's dialog, and only a stop ends the wait.
#[test]
fn a_portal_capture_waits_on_its_dialog_until_stopped() {
    let (timeout, failed) = first_frame(Target::Portal);
    assert_eq!(timeout, None);
    assert_eq!(start_result(|| Grab::Pending, timeout, failed), None);
}

/// A picked screen or window whose capturer fails before its first frame
/// is a failure; a portal capture that ends before its first frame
/// reports that the portal did not start.
#[test]
fn a_failure_before_the_first_frame_reports_the_targets_reason() {
    for target in [Target::Portal, Target::Screen(0), Target::Window(1)] {
        let (timeout, failed) = first_frame(target);
        let expected = if target == Target::Portal {
            PORTAL_NOT_STARTED
        } else {
            FAILED
        };
        assert_eq!(
            start_result(|| Grab::Failed, timeout, failed),
            Some(Err(expected.to_string())),
            "{target:?}"
        );
    }
}

#[test]
fn picker_ids_parse_and_synthetic_is_unreachable() {
    assert_eq!(Target::parse("portal"), Ok(Target::Portal));
    assert_eq!(Target::parse("screen:0"), Ok(Target::Screen(0)));
    assert_eq!(
        Target::parse("window:81788935"),
        Ok(Target::Window(81_788_935))
    );
    for bad in ["synthetic", "screen", "screen:", "screen:-1", "tab:1", ""] {
        assert!(Target::parse(bad).is_err(), "{bad}");
    }
}

#[test]
fn fit_keeps_aspect_and_even_sizes_within_the_cap() {
    assert_eq!(fit(1920, 1080, 1920, 1080), None);
    assert_eq!(fit(3840, 2160, 0, 0), None, "source preset: no cap");
    assert_eq!(fit(3840, 2160, 1920, 1080), Some((1920, 1080)));
    assert_eq!(fit(2560, 1600, 1280, 720), Some((1152, 720)));
    assert_eq!(fit(1001, 5001, 1280, 720), Some((144, 720)));
}

fn decode(url: &str) -> (png::OutputInfo, Vec<u8>) {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(url.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .unwrap();
    let mut buf = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut buf).unwrap();
    buf.truncate(info.buffer_size());
    (info, buf)
}

#[test]
fn thumbnails_are_downscaled_rgb_pngs() {
    // 4x2 BGRA with a row stride of 20 (4 bytes of padding per row).
    let mut src = vec![0u8; 40];
    for (i, px) in [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]]
        .iter()
        .enumerate()
    {
        src[i * 4..i * 4 + 3].copy_from_slice(px);
    }
    src[20..23].copy_from_slice(&[21, 22, 23]);
    let (info, rgb) = decode(&png_url(&src, 20, 4, 2).unwrap());
    assert_eq!((info.width, info.height), (4, 2));
    assert_eq!(info.color_type, png::ColorType::Rgb);
    assert_eq!(&rgb[..12], &[3, 2, 1, 6, 5, 4, 9, 8, 7, 12, 11, 10]);
    assert_eq!(&rgb[12..15], &[23, 22, 21]);

    // A 4K screen fits the box, keeping its aspect.
    let src = vec![0u8; 3840 * 2160 * 4];
    let (info, _) = decode(&png_url(&src, 3840 * 4, 3840, 2160).unwrap());
    assert_eq!((info.width, info.height), (120, 67));
}

#[test]
fn an_incompressible_thumbnail_stays_within_the_ipc_budget() {
    const MAX_THUMBNAIL: usize = 33 * 1024;
    // Noise that fills the whole box defeats compression: the worst case.
    let (w, h) = (THUMB_WIDTH * 10, THUMB_HEIGHT * 10);
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let src: Vec<u8> = (0..w * h * 4)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state as u8
        })
        .collect();
    let url = png_url(&src, w * 4, w, h).unwrap();
    let (info, _) = decode(&url);
    assert_eq!(
        (info.width as usize, info.height as usize),
        (THUMB_WIDTH, THUMB_HEIGHT)
    );
    assert!(url.len() <= MAX_THUMBNAIL, "{} bytes", url.len());
}

#[test]
fn a_synthetic_capture_starts_previews_and_stops_cleanly() {
    let _serial = lock(&SERIAL);
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let base = active_captures();
    let (capture, started) = ScreenCapture::start(
        Target::Synthetic {
            width: 640,
            height: 360,
        },
        CaptureOptions {
            fps: 30.0,
            max_width: 320,
            max_height: 180,
        },
        || {},
    )
    .unwrap();
    assert_eq!(rt.block_on(started).unwrap(), Ok((320, 180)));
    let mut preview = capture.preview().subscribe();
    rt.block_on(preview.changed()).unwrap();
    let frame = preview.borrow().clone().unwrap();
    assert_eq!(&pack_i420(&frame)[..8], &[64, 1, 0, 0, 180, 0, 0, 0]);
    assert_eq!(active_captures(), base + 1);
    drop(capture);
    assert_eq!(active_captures(), base);
    // The preview ends with the capture.
    assert!(rt.block_on(preview.changed()).is_err());
}

fn idle_capture() -> ScreenCapture {
    ScreenCapture {
        target: Target::Screen(0),
        shared: Arc::new(Shared {
            options: Mutex::new(CaptureOptions {
                fps: 30.0,
                max_width: 0,
                max_height: 0,
            }),
            raw: Mutex::new(None),
            source: Mutex::new(None),
            preview: Mutex::new(Arc::new(watch::channel(None).0)),
            pool: Mutex::new(FramePool::default()),
        }),
        stop: None,
        thread: None,
    }
}

#[test]
fn source_cap_limits_5k_to_4k_and_preserves_4k() {
    assert_eq!(fit(3840, 2160, 0, 0), None);
    assert_eq!(fit(5120, 2880, 0, 0), Some((3840, 2160)));
    assert_eq!(fit(5120, 1440, 0, 0), Some((3840, 1080)));
}

#[test]
fn bgra_to_i420_pooled_pre_downscales_and_reuses_buffers() {
    let (src_w, src_h) = (8u32, 4u32);
    let stride = src_w * 4;
    // Solid bright green in BGRA (B=0, G=255, R=0, A=255).
    let mut bgra = vec![0u8; (stride * src_h) as usize];
    for px in bgra.as_chunks_mut::<4>().0 {
        px.copy_from_slice(&[0, 255, 0, 255]);
    }
    let mut scratch = Vec::new();
    let mut pool = FramePool::default();
    let opts = CaptureOptions {
        fps: 30.0,
        max_width: 4,
        max_height: 2,
    };
    let first = bgra_to_i420_pooled(&bgra, stride, src_w, src_h, opts, &mut scratch, &mut pool)
        .expect("converted frame");
    assert_eq!((first.width(), first.height()), (4, 2));
    assert!(scratch.len() >= 4 * 2 * 4);
    let (y, _, _) = first.data();
    assert!(y.iter().all(|&p| p > 100), "green luma preserved: {y:?}");

    // Recycling the buffer lets the next frame reuse it from the pool.
    pool.recycle(first);
    assert_eq!(pool.buffers.len(), 1);
    let second = bgra_to_i420_pooled(&bgra, stride, src_w, src_h, opts, &mut scratch, &mut pool)
        .expect("reused frame");
    assert_eq!((second.width(), second.height()), (4, 2));
    assert_eq!(pool.buffers.len(), 0);
}

#[test]
fn set_options_before_the_first_frame_returns_none() {
    let capture = idle_capture();
    let options = CaptureOptions {
        fps: 15.0,
        max_width: 1280,
        max_height: 720,
    };
    assert_eq!(capture.set_options(options), None);
    // The loop still picks the options up on its first tick.
    let held = *lock(&capture.shared.options);
    assert_eq!(
        (held.fps, held.max_width, held.max_height),
        (15.0, 1280, 720)
    );
}

#[test]
fn set_options_sizes_the_latest_raw_frame_under_the_new_cap() {
    let capture = idle_capture();
    *lock(&capture.shared.raw) = Some((1920, 1080));
    let capped = |w, h| CaptureOptions {
        fps: 30.0,
        max_width: w,
        max_height: h,
    };
    assert_eq!(capture.set_options(capped(1280, 720)), Some((1280, 720)));
    assert_eq!(capture.set_options(capped(0, 0)), Some((1920, 1080)));
    assert_eq!(capture.set_options(capped(4000, 3000)), Some((1920, 1080)));
    assert_eq!(capture.set_options(capped(640, 640)), Some((640, 360)));
}

#[test]
fn set_options_changes_size_and_pace_of_a_running_capture() {
    let _serial = lock(&SERIAL);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let (capture, started) = ScreenCapture::start(
        Target::Synthetic {
            width: 1280,
            height: 720,
        },
        CaptureOptions {
            fps: 1.0,
            max_width: 0,
            max_height: 0,
        },
        || {},
    )
    .unwrap();
    assert_eq!(rt.block_on(started).unwrap(), Ok((1280, 720)));
    let mut preview = capture.preview().subscribe();
    let size = |frame: &I420Buffer| (frame.width(), frame.height());
    // A stall fails the test instead of hanging it.
    let next = |preview: &mut watch::Receiver<Option<Arc<I420Buffer>>>| {
        // The timer must be created inside the runtime.
        rt.block_on(async {
            tokio::time::timeout(Duration::from_secs(3), preview.changed()).await
        })
        .expect("no preview frame within 3 s")
        .unwrap();
        preview.borrow_and_update().as_deref().map(size)
    };
    assert_eq!(next(&mut preview), Some((1280, 720)));

    let resized = capture.set_options(CaptureOptions {
        fps: 100.0,
        max_width: 640,
        max_height: 360,
    });
    assert_eq!(resized, Some((640, 360)));
    let begun = Instant::now();
    // At most one frame already in flight at the old size.
    let mut last = None;
    for _ in 0..3 {
        last = next(&mut preview);
        if last == Some((640, 360)) {
            break;
        }
    }
    assert_eq!(last, Some((640, 360)));
    for _ in 0..10 {
        assert_eq!(next(&mut preview), Some((640, 360)));
    }
    // The current 1 s wait ends first; ten frames at the old 1 s
    // interval would take another ten seconds.
    assert!(begun.elapsed() < Duration::from_secs(4));
    drop(capture);
}

#[test]
fn a_taken_over_preview_keeps_playing_the_new_capture() {
    let _serial = lock(&SERIAL);
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let synthetic = |width, height| {
        ScreenCapture::start(
            Target::Synthetic { width, height },
            CaptureOptions {
                fps: 30.0,
                max_width: 0,
                max_height: 0,
            },
            || {},
        )
        .unwrap()
    };
    let (old, started) = synthetic(320, 180);
    assert_eq!(rt.block_on(started).unwrap(), Ok((320, 180)));
    // What the frame socket holds for the live share.
    let socket = old.preview();
    let mut preview = socket.subscribe();
    let (new, started) = synthetic(160, 90);
    assert_eq!(rt.block_on(started).unwrap(), Ok((160, 90)));
    new.take_over(&old);
    assert!(Arc::ptr_eq(&new.preview(), &socket));
    drop(old);
    // The socket's preview outlives the old capture and now carries the
    // new one's frames.
    let size = |frame: &I420Buffer| (frame.width(), frame.height());
    let mut last = None;
    for _ in 0..10 {
        rt.block_on(preview.changed()).unwrap();
        last = preview.borrow_and_update().as_deref().map(size);
        if last == Some((160, 90)) {
            break;
        }
    }
    assert_eq!(last, Some((160, 90)));
    drop(new);
    drop(socket);
    assert!(rt.block_on(preview.changed()).is_err());
}

/// The real X11 path: `xvfb-run cargo test -- --ignored x11` (CI has no
/// display, and a portal needs a real Wayland desktop).
#[test]
#[ignore = "needs an X display"]
fn x11_lists_sources_with_thumbnails_and_captures_one() {
    let _serial = lock(&SERIAL);
    let fds = || std::fs::read_dir("/proc/self/fd").unwrap().count();
    let before = fds();
    let sources = list_sources();
    assert!(!sources.portal);
    for s in &sources.sources {
        println!(
            "{} {:?} thumbnail={}",
            s.id,
            s.title,
            s.thumbnail.as_ref().map_or(0, String::len)
        );
    }
    let screen = sources
        .sources
        .iter()
        .find(|s| s.kind == "screen")
        .expect("a screen");
    assert!(screen
        .thumbnail
        .as_ref()
        .is_some_and(|t| t.starts_with("data:image/png;base64,iVBOR")));
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    for source in &sources.sources {
        let (capture, started) = ScreenCapture::start(
            Target::parse(&source.id).unwrap(),
            CaptureOptions {
                fps: 30.0,
                max_width: 1280,
                max_height: 720,
            },
            || {},
        )
        .unwrap();
        let size = rt.block_on(started).unwrap();
        println!("{} first frame {size:?}", source.id);
        assert!(size.is_ok());
        drop(capture);
    }
    // Every X connection a listing or capture opened is closed again.
    assert_eq!(fds(), before);
}

#[test]
fn a_capture_that_cannot_start_reports_why() {
    let _serial = lock(&SERIAL);
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let (capture, started) = ScreenCapture::start(
        Target::Window(u64::MAX),
        CaptureOptions {
            fps: 30.0,
            max_width: 0,
            max_height: 0,
        },
        || {},
    )
    .unwrap();
    assert!(rt.block_on(started).unwrap().is_err());
    drop(capture);
}
