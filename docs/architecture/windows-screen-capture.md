# Windows screen capture

On Windows, OwnCord's own share dialog lists the screens and windows that can
be shared, with live pictures, and sharing starts from that one pick. The app
captures the pick itself; WebView2's own picker no longer opens. WebView2 gives
the page no way to name a source for `getDisplayMedia`, so the capture lives in
the Rust host (`Client/src-tauri/src/windows_capture/`) and the page builds the
share track from its frames.

It needs Windows 10 version 2004 or later, where the app can also capture the
sound; older Windows keeps Windows' own picker. On Windows 10 the capture
border shows around what is captured, also while the dialog's pictures
refresh; Windows 11 lets the app hide it.

The old path stays: **Settings › Voice & video › Use the Windows share picker**
turns it back on, and a share whose capture cannot start falls back to it with
a notice.

## What runs where

| Step              | Where                                      | How                                                                                     |
| ----------------- | ------------------------------------------ | --------------------------------------------------------------------------------------- |
| List sources      | `windows_capture/win/mod.rs`, `sources.rs` | `EnumDisplayMonitors` and `EnumWindows`; shareable windows only (visible, not cloaked)  |
| Pictures          | `windows_capture/win/thumbs.rs`            | One Windows Graphics Capture frame per source, scaled on the GPU to 320x200, JPEG       |
| Capture           | `windows_capture/win/capture.rs`           | Windows Graphics Capture, free-threaded frame pool; frames over the pace are dropped    |
| Scale and convert | `windows_capture/win/gpu.rs`               | One D3D11 video processor pass: scale plus BGRA to NV12 (BT.709 limited range)          |
| Read back         | `capture.rs`                               | Staging copies mapped without waiting, so the GPU never stalls the capture thread       |
| Hand to the page  | `win/mod.rs`, `mod.rs`                     | Three WebView2 shared buffers per capture, posted once; a loopback socket names a frame |
| Build the track   | `Client/src/lib/voice/hostCaptureTrack.ts` | `VideoFrame` (NV12) into a `MediaStreamTrackGenerator`                                  |
| Publish           | unchanged share code                       | livekit-client publishes it like any share track: same encoder, same E2EE               |

## The frame handshake

Each capture has its own session number, three shared buffers and a loopback
WebSocket (`ws://127.0.0.1:<port>/<token>/screen-capture`, one client, the
token checked as for app audio). Messages are little-endian:

- Host to page, 32 bytes: kind (1 frame, 2 source ended, 3 capture failed),
  slot, session, sequence, width, height, timestamp in microseconds.
- Page to host, 8 bytes: kind (1 ready, 2 release), slot, sequence.

The host writes only into a slot the page has released, and takes a slot back
by itself after two seconds, so a page that stops answering cannot stall the
capture. The page copies each frame into its `VideoFrame` and releases the slot
at once. A frame the encoder has no room for is dropped and released.

## The share track

`openHostCaptureTrack` returns a `MediaStreamTrack` that answers like a browser
share track: `getSettings` reports its size, frame rate and surface,
`applyConstraints` restarts the capture at the new size or frame rate under the
same track (Quality and the GPU H.264 size fit use it), `label` is the source
id, and `stop` ends the capture. When the source goes away the track stops and
fires `ended`, so the share ends as it does when Windows' own bar stops it.

Change source on such a share opens OwnCord's list again and swaps a new host
capture in under the same publication.

Sound follows the pick: a window shares its app's sound and a screen shares all
sound except OwnCord's own, both through the app audio capture
(`windows_app_audio/`). Windows' process loopback counts a process and its
direct children, not grandchildren (measured on Windows 11 build 26200), and
OwnCord's sound comes from WebView2's audio service, a grandchild of OwnCord. So
a shared screen leaves out WebView2's browser process, the audio service's
parent. If that process cannot be read, the share goes out without sound.

An app that shows web pages through WebView2 has the same shape, so capturing
the app alone would send silence. While a window is shared, `follow.rs` looks
once a second whether the capture brought sound. When it did not, and the app's
own WebView2 has a sound stream running, the capture moves to that WebView2
browser process; it moves back the same way. A capture that hears sound stays,
so when the app and its web page play at the same moment only the first is
shared. Capturing both would double the sound on a Windows build that counts
the whole tree. No other program is followed, so an app started from the shared
one stays out. This following is not yet confirmed on a real PC.

## Rules the capture keeps

- Capture only through Windows Graphics Capture and DXGI. No hooks, no code
  injected into other programs, no reads of their memory. Other processes are
  opened only with `PROCESS_QUERY_LIMITED_INFORMATION`, to read an icon or a
  parent. `config_gates.rs` fails the build when a banned process API appears.
- Capture only while a share runs or the dialog is open. Pictures refresh every
  two seconds while the dialog is open and stop when it closes.
- A failed capture (the graphics card reset, or every frame failing for two
  seconds) ends the share; it is not retried in a loop. The host tears it
  down itself once it told the page, and on app exit.
- At most three captures run at once (a share, and the new one of a Change
  source or a Quality change being swapped in).
