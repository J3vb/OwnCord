# Voice and End-to-End Encryption

**Verified against:** `origin/dev` at `ac6ffc4e`, 2026-10-13 (the D6 flow and
the "Supporting pieces" list; the dated measurements below keep their own
dates).

This page explains how voice, video and screen share work, and how they are
end-to-end encrypted (E2EE). Read it before you change the voice state
machine, the key exchange, or the Linux native voice backend. For who can read
what, see [trust-model.md](../trust-model.md).

The short version:

- Voice and video run on LiveKit, a separate media server (an SFU).
- The Go server issues short-lived, scoped LiveKit tokens and relays the E2EE
  key-exchange messages. Media goes between the client and LiveKit; the
  server never has the media key.
- On the client, everything goes through `src/features/voice/livekitSession.ts`, a facade
  over the `src/features/voice/` modules.
- Self-hosted servers often use self-signed certificates. So the LiveKit
  connection goes through a local Rust TLS proxy, pinned to the same TOFU
  fingerprint as the main WebSocket. Like the REST tunnel (`http_proxy.rs`),
  it serves only request paths that start with its own random token, which
  the client puts in front of the LiveKit path.

## D6 — Voice join + E2EE key exchange

```mermaid
sequenceDiagram
    autonumber
    participant UI as Client UI
    participant LKS as livekitSession.ts
    participant RP as Rust livekit_proxy<br/>(loopback TCP→TLS, TOFU-pinned)
    participant WS as App WebSocket (Hub)
    participant SRV as Go server
    participant LK as LiveKit server

    UI->>WS: voice_join {channel_id}
    WS->>SRV: permission check (channel-scoped)
    SRV-->>WS: voice_token (5-min JWT,<br/>CanPublishSources scoped by permission)
    WS-->>LKS: voice_token payload
    LKS->>RP: connect ws://127.0.0.1:{port}
    RP->>LK: TLS (fingerprint-pinned)
    LKS->>LK: LiveKit signaling + media (via tunnel)

    rect rgba(120,160,220,0.15)
        Note over LKS,WS: E2EE key exchange (relayed via app WS)
        LKS->>WS: voice_e2ee_announce {ECDH pubkey}
        WS-->>LKS: voice_e2ee_announce broadcast to channel
        Note over SRV: Hub tracks per-channel key holder<br/>(lowest user ID)
        LKS->>WS: voice_e2ee_offer {wrapped room key, target user}
        WS-->>LKS: voice_e2ee_offer relayed to target
        Note over LKS: unwrap room key → LiveKit<br/>ExternalE2EEKeyProvider
        Note over LKS: on participant leave,<br/>key holder rotates room key
    end
```

**What this shows.** The server never holds the room key. It only relays the
announce and offer messages, and tracks who the key holder is. The key holder
is always the participant with the lowest user ID in the channel.

- Keys are wrapped for each recipient with ECDH.
- When a participant leaves, the key holder rotates the room key, so people
  who left cannot decrypt later media.
- The key also rotates on a timer while the call runs.

Voice permissions are enforced twice: at `voice_join` (the channel permission,
plus the channel's user limit) and inside the LiveKit token itself, where
`CanPublishSources` limits camera and screen share by role permission. A user
who may moderate voice in that channel can join it even when it is full;
everyone else gets `CHANNEL_FULL` (`Server/ws/voice_join_capacity.go`).

**Unencrypted media is refused (webview voice path).** If LiveKit reports a
remote track as not encrypted, the webview voice path never subscribes to it or
plays it, and the call's
security badge shows "Unsecured" for the rest of the session
(`src/features/voice/mediaEncryption.ts`). A participant who republishes with
encryption is subscribed again.

**The speaking ring has two sources.** A client's own ring follows its input
gate (`setLocalGateSpeaking` in `src/stores/voice.store.ts`). While a gate
decides it, the client also reports that ring to the OwnCord server as
`voice_speak`, on every change and again every second while the ring is lit
(`src/features/voice/ringAnnouncer.ts`), and the server relays it to the other
members of the voice channel as `voice_speaking` (`Server/ws/voice_speak.go`;
see `docs/protocol.md`). A listener shows a member's reported ring in place of
the media server's detection for 3 seconds after the last report
(`src/lib/voice/roomSpeakers.ts`), so the others see the ring the speaker sees,
a deafened listener sees it too, and a speaker whose connection drops goes
dark without a word. The server stamps the sender's user id, so a member can
report only its own ring, and a listener never lights a ring for a member who
is not in its room or whose microphone is muted. The report travels over the
OwnCord connection, not the media server, so it works with
`voice.restrict_data_publishing` on, and on the Linux desktop app.

Everyone else's ring comes from LiveKit's speaker detection on the audio that
reaches the SFU (`ActiveSpeakersChanged`, same file): a member on an app that
does not report, every member on a server without the `voice_speaking`
capability, and a microphone with no gate (sensitivity 100, or push-to-talk),
which takes its own ring from that detection too. The detection is tuned by
the `audio:` block of the generated `livekit.yaml`
(`Server/livekitproc/process.go`; `Server/livekit.yaml.example` carries the
same values). `active_level: 60` (0 is the loudest, 127 the softest) lights it
for the soft speech a gate lets through, and `update_interval: 100` with one
smoothing interval lights it within about a tenth of a second. It judges
loudness alone, so for a quiet voice it can light late or blink off in the
middle of a sentence.

**With Enhanced Noise Suppression on, speech models decide what opens the
input gate** on the web path (`public/silero-vad-worker.js`, started by
`src/features/voice/sileroWorker.ts`; the gate itself is
`public/vad-worklet.js`). The worklet sends the worker each 32 ms of the
microphone as it is after Input Volume and before RNNoise, with the gate
threshold. The worker scores every frame with two Silero VAD models, and a
frame is speech when the first scores 0.35 or more or the second clears its
own, stricter bar: 0.9, or 0.95 once the user turns "Let more soft speech
through" off in Settings (the `softSpeech` preference; `sileroWorker.ts` sends
it to the worker at the start and whenever it changes, so the call and the
settings meter of that window follow it at once; the worker names the setting
it runs with in its `ready`, and a worker file from an older release, which
names none, is sent no change). The gate opens after two
speech frames in a row, once the loudest frame of that run has reached the
threshold. It stays open while speech frames keep reaching the level 6 dB
under the threshold, and closes about 0.4 s after the last one. The first
model, v5.1.2, keeps its memory from frame to frame: it follows running
speech, and scores a soft word near zero after seconds of silence or after
typing. The second, v6.2.0, covers that case: after about half a second in
which every 8 ms stays under the gate threshold and under -55 dBFS it rests,
and the sound that ends the quiet is scored from a fixed rest state (the
model's memory after seven silent frames from a cold start) behind the last
quiet frame. From there a soft "hmm" clears the bar while a key, a click or a
thump stays under it. A skipped frame starts both models over. If the worker
cannot start, a model file does not load within six seconds, or a score is
not a number, the worker is stopped and the gate takes RNNoise's speech
probability instead. The Linux native gate never runs the Silero models, with
Enhanced Noise Suppression on or off: it always uses RNNoise's probability, as
the web path does only with Enhanced Noise Suppression off. Its rule is under
"Audio parity: RNNoise and the capture path".

Supporting pieces:

- **Server:** `Server/ws/voice_e2ee.go` (relay + key-holder map),
  `Server/ws/livekit.go` (token minting), `Server/livekitproc/process.go`
  (optional managed `livekit-server` subprocess),
  `Server/ws/livekit_webhook.go` (webhook, checked by its LiveKit JWT and
  limited to `server.livekit_webhook_allowed_cidrs`, which falls back to
  `server.admin_allowed_cidrs`), `Server/api/livekit_proxy.go` (reverse proxy
  for LiveKit signalling).
- **Client:** `src/features/voice/livekitSession.ts` (facade owning the state machine:
  idle/connecting/connected/reconnecting), `src/features/voice/`
  (`joinOrchestration.ts` joins with a monotonic `joinGeneration` to discard
  superseded ones; `roomLifecycle.ts` Room + E2EE worker creation and
  teardown; `mediaControl.ts` mute/deafen/devices; `remoteTracks.ts`;
  `sessionState.ts` state types), `src/features/voice/livekitE2EE.ts` (`E2EEManager`
  facade: key-holder election, join/reconnect key exchange, announce handling,
  rotation-on-leave), its `src/features/voice/e2ee*.ts` modules
  (`e2eeIdentity.ts` identity signing and the ephemeral keypair;
  `e2eeEpoch.ts` room key, epoch and rotation; `e2eePeerState.ts` peer keys
  and TOFU pin verification; `e2eeWorker.ts` key provider write queue;
  `e2eeOffer.ts` room-key offers), `src/lib/net/e2eeCrypto.ts` (ECDH
  primitives, safety-number fingerprints, long-term identity keys),
  `src/features/connection/identity.ts` (OS-keyring identity key + peer identity pins),
  `src/lib/voice/audioPipeline.ts` + `src/lib/voice/noiseSuppression.ts` (RNNoise WASM),
  `src/features/voice/screenShare.ts`, `src/features/voice/videoCodec.ts` (the camera and
  screen-share codec: VP8 by default, H.264, VP9, H.265 (hardware encoder, non-Intel GPU) or Auto by choice on Windows;
  Linux native publishes VP8 or, by choice when its encoder has it, H.264; Auto is VP8), `src/features/voice/codecSwitch.ts`
  (republishes a live VP9 or H.265 camera or share on a codec every viewer decodes when
  a peer that cannot decode it joins, and back once they leave),
  `src/features/voice/audioElements.ts` (per-user
  volume up to 200% and a local Mute per user), `src-tauri/src/livekit_proxy.rs`
  (tunnel), `src-tauri/src/ptt.rs` (push-to-talk key polling).

The wire flow (`voice_e2ee_announce` / `voice_e2ee_offer`)
is specified in [protocol.md](../protocol.md) (Voice End-to-End Encryption
section). Long-term identity: each user publishes an ECDSA identity public key
(`users.identity_public_key`, migration 017); peers pin it on first contact
and, if it later changes, accept the new key once the announce verifies
against it, replacing the pin and showing a persistent notice (see
[ux/voice-and-e2ee.md](ux/voice-and-e2ee.md)).

Each device has its own identity keypair, so the key a peer verifies against
travels with the connection, not the account. The `auth` frame carries the
device's `identity_public_key`; `Server/ws` keeps it on the `Client`
(immutable after the handshake) and on the session row
(`sessions.identity_public_key`, migration 085), and `buildVoiceE2EEAnnounce`
attaches it to each `voice_e2ee_announce`. The first connection of an app
start cannot put the key in its `auth` frame (the user id that scopes it only
arrives in `auth_ok`), so the client also puts the key in its own
`voice_e2ee_announce`, and the server stores that key in preference to the
`auth`-frame one. The key is stored inside the stored
announce (`e2eeAnnounce.identityKey`), so the replay to a late joiner, a
resumed socket and the key holder's re-relay all carry the key of the
connection that made the announce. When a call moves to another device, that
device's own announce replaces the stored one, so later replays carry the new
device's key. A new client verifies an announce against its
`identity_public_key` when present and against the member's published key
otherwise. An older client sends no key and its announces carry none.

**Source of truth:** `Server/ws/voice_e2ee.go`, `Server/ws/livekit.go`,
`Client/src/features/voice/livekitSession.ts`, `Client/src/features/voice/`,
`Client/src/features/voice/livekitE2EE.ts`, `Client/src/lib/net/e2eeCrypto.ts`,
`Client/src-tauri/src/livekit_proxy.rs`.

## Linux: native LiveKit in the Rust backend

No mainstream WebKitGTK build ships WebRTC — the system webview's
`RTCPeerConnection` is `undefined` on Ubuntu, Debian, Fedora, Arch and the
GNOME Flatpak runtime alike — so on Linux the `livekit-client` JS path cannot
run at all. Even a custom WebKitGTK build cannot do LiveKit E2EE, because its
GStreamer encoded-transform backend is a stub.

The fix is to run LiveKit's **Rust SDK** in the Tauri backend on Linux only,
with the webview kept as the UI and driven over IPC behind the same
`livekitSession` facade. The TS E2EE key exchange
(`livekitE2EE.ts` and `features/voice/e2ee*.ts`) stays unchanged; only the
final room key crosses IPC, so the frame format, KDF and cipher remain
byte-compatible with Windows clients. Windows keeps the current webview path
with no behaviour change.

The dependency is Linux-only (`[target.'cfg(target_os = "linux")'.dependencies]`
in `Client/src-tauri/Cargo.toml`); the backend lives in
`Client/src-tauri/src/native_voice/` (`session.rs` is the room, `video.rs`
the frame socket, `mod.rs` the Tauri commands and state). The Linux build
prerequisites — clang >= 21, a prebuilt libwebrtc, and, for the camera, the
GStreamer `-dev` headers — are documented in
[contributing.md](../contributing.md#client-tauri-v2); `Client/scripts/linux-webrtc-toolchain.sh`
installs clang and fetches libwebrtc and the CUDA headers.

The native room connects with separate publish and subscribe peer
connections (`room_options` in `session.rs`). In the SDK's default
single-connection mode, our own camera publish or unpublish renegotiates the
connection the remote videos arrive on, and in the interop video case a
browser camera subscribed just before the camera cycles now and then kept
decoding (the receiver's `framesDecoded` climbing at full rate) while no sink
on the track ever got a frame: a black tile for the rest of the call. That
happened in 5 of 80 single-connection runs and in none of 105 runs with a
separate subscriber connection. The SDK only asks for
stereo Opus in single-connection mode, so the vendored copy adds `stereo=1` to
the subscriber's answer too (`vendor/livekit/OWNCORD-PATCH.md`).

### Phase 1: audio

**Where the switch is.** `lib/hostOs.ts`'s
`isLinuxDesktop()` is the only platform check. `RoomLifecycle.createRoom`
returns a `NativeRoom` (`features/voice/native/nativeRoom.ts`) instead of a
livekit-client `Room` there, and `E2EEWorker.applyRoomKey` hands the key to the
backend instead of the browser key provider. Nothing else in the voice state
machine (`joinOrchestration`, `roomLifecycle`, `mediaControl`,
`roomEventHandlers`, the reconnect loop, `E2EEManager`) knows which backend it
is driving: `NativeRoom` implements the slice of `Room` those modules call —
`connect`/`disconnect`, the event emitter, `state`, the local participant's
microphone toggle, and the remote participants' audio publications for deafen —
over the `NativeVoice` platform contract (`platform/contracts/nativeVoice.ts`,
bound in `platform/desktop/nativeVoice.ts` + `nativeVoiceService.ts`). The
facade's own suite therefore stays the contract; `tests/unit/livekit-session-linux.test.ts`
runs the same facade with the switch on and pins the native command sequence,
and `tests/unit/platform/nativeVoice.suite.ts` pins the host contract.

**Commands and events.** `native_voice_set_key` (install/rotate),
`native_voice_clear_key` (leave), `native_voice_connect` → `{session, identity}`,
`native_voice_disconnect(session)`, `native_voice_set_microphone`,
`native_voice_set_ptt_gated` (push-to-talk's gate: silence from an open capture),
`native_voice_set_subscribed` (deafen), `native_voice_set_video_view` (a
remote video's layer, or none while no tile shows it), `native_voice_set_volume` and
`native_voice_set_screenshare_volume` (per-user and screen-share audio volume,
see Audio parity below), `native_voice_debug_info`. Room events
arrive on one Tauri event, `native-voice`, tagged with the session id; the
adapter maps them onto `RoomEvent`s (`Disconnected`, `ActiveSpeakersChanged`,
`EncryptionError` for a non-`Ok` frame-cryptor state — at once for the local
identity; the backend reports each transition once, so a remote peer's failure
is re-raised every second until its `Ok`, as the web worker does, and the
shared 3 s decrypt grace in `features/voice/roomEventHandlers.ts` decides when it degrades
the call; the grace restarts only when a room key was installed since the
peer's last failure, which `E2EEWorker` reports on both paths — participant
join/leave).
No audio `TrackSubscribed` is raised: there is no browser track. Capture and
playout run in the Rust process on the session's own streams, with
libwebrtc's APM (AEC/NS/AGC from the same preferences the web path uses) and
RNNoise for Enhanced Noise Suppression (Audio parity, below). Phase 1 ran both
through libwebrtc's audio device module (`PlatformAudio`); the audio-parity
work replaced it. Media never crosses IPC.

**E2EE byte-compatibility.** The web path calls
`ExternalE2EEKeyProvider.setKey(base64Text)`, which PBKDF2-derives from the
UTF-8 bytes of the base64 _text_. The backend receives that same text once per
set/rotate and uses its bytes as the shared key (`session::shared_key_material`),
with `ratchet_window_size: 0`, `failure_tolerance: -1`, the default salt and
PBKDF2, `EncryptionType::Gcm`, and key index 0 only (`KEY_INDEX`; rust-sdks
#1280 aborts on an out-of-range index). A wrong key yields silence, not
plaintext: the interop test's negative control asserts it. Keys are never
logged; the backend zeroes its copy on clear.

**Lifecycle (B7-11).** Sessions are numbered so a superseded attempt's
`disconnect()` closes only its own room; the Tauri subscription is registered
per connect and released in `disconnect()` with the late-resolve guard; the key
is forgotten when the E2EE state is cleared on leave, queued on the
`E2EEWorker` key write queue so it can never land after the next join's key.
Mute keeps the microphone publication and mutes it in place (closing the
input stream), so a mute toggle costs no renegotiation and no new frame cryptor.
`getSessionDebugInfo().native` reports open native rooms, registered listeners
and the backend's resource snapshot (rooms, local tracks, open capture
streams, playout readers, frame sockets, process threads); each read requests a fresh `native_voice_debug_info` snapshot, which
the next read reports.

**Interop test (CI).** `Client/tests/e2e/native-voice/interop.spec.ts`, run by
ci.yml's `rust-tests` job: `examples/native_voice_interop.rs` drives the app's
`NativeSession` (a synthetic 440 Hz sine as the microphone, since this test
runs without a sound server) against livekit-client in Chromium, over a local
`livekit-server`, both holding the same key. Measured 2026-09-22 (livekit
0.9.1, libwebrtc 0.3.48, livekit-server 1.13.5): the browser decodes the
native sine at its exact RMS (0.1726) with 0 encryption errors; the native side
decodes Chromium's fake microphone; with a different key the browser measures
RMS 0 and counts decryption errors, and the native side hears silence.

**Known SDK risks, measured.**

- rust-sdks #1408 (a leaked thread per FrameCryptor): 5 join/leave cycles with
  one remote participant grew the process from 17 to 27 threads — **+2 per
  cycle**, idle. The interop test pins that rate as the ceiling. Long sessions
  with many joins accumulate them; a patch or an SDK fix is the follow-up.
  Undeafening and watching a stream again also subscribe anew, so each makes a
  cryptor per track. Mute/unmute creates no cryptor: the interop test's ten mute cycles must
  leave the thread count flat.
- #1187 (bundled BoringSSL vs a dynamic OpenSSL): `cargo tree -i openssl-sys`
  and `-i native-tls` match nothing — the client is rustls-only.
- Not exercised: capture and playout on real hardware. A capture that cannot
  open is handled (listen-only, the existing toast).
  `native_voice/pulse_tests.rs` opens the microphone, plays app sounds beside a
  call and moves a call to another output on a private PulseAudio with virtual
  devices; ci.yml's `rust-tests` job runs it.

### Phase 1b: devices, detection, and what stays out

**Platform detection is by host.** `isLinuxDesktop()` is true only inside the
Tauri app (`__TAURI_INTERNALS__` present) on a Linux, non-Android user agent,
whether or not that WebKitGTK exposes `RTCPeerConnection` — a build with
WebRTC still cannot do LiveKit E2EE. A Linux browser has no Tauri host and
keeps the web path; the browser e2e suites still pin a desktop Chrome user
agent.

**Device selection.** `native_voice_list_devices` enumerates the audio host's
capture and output devices, in or out of a call (see Audio parity, below; in
phase 1b this was the device module's list), and
`native_voice_set_device(session, kind, id)` switches in place; an empty id is
the default (the first device listed). The capture list leaves out
PulseAudio monitor sources (`<sink>.monitor`, the loopback of what a sink
plays), as the phase-1b device module and Chrome do.
`NativeRoom.switchActiveDevice` forwards `audioinput`/`audiooutput`, so the
saved-device switches at join and the settings tab's selectors work unchanged;
`features/voice/native/devices.ts` gives the settings tab and the device
manager the native list on Linux (the host's stable device ids, not the
webview's; an unknown id falls back to the default and reports it) and is null
everywhere else, leaving the web enumeration untouched.
Hot-plug (`devicechange`) still comes from the webview; on Linux it triggers a
re-list through the native backend and re-applies both saved selections, a
saved "System default" included, so a stream on a device that went away or a
default that moved follows (a stream already on the resolved device is left
alone).

**Connect no longer holds the backend lock**: a leave, a key rotation or a
device switch during a slow join proceeds, and a connect that a newer one
superseded closes its own room and reports it.

**Still out, by owner decision (2026-09-22).** Input volume: the phase-1
device-module track was a plain libwebrtc `LocalAudioSource`, which never
hands capture frames to a sink, so it could not be applied there. The
audio-parity capture path (below) now has such a stage, but input volume was
not in its scope: Linux relies on the engine's automatic gain control, and the
settings tab hides the Input Volume control there with a note pointing at the
system mixer. The sensitivity gate has since landed on that stage (below), so
the Input Sensitivity slider shows on Linux too, without a live level in its
bar; the processing toggles, Enhanced Noise Suppression included,
apply live: the session rebuilds its audio processing module and the capture
and the echo canceller's reference swap to it within a few frames, muted or
not (`native_voice_set_audio_processing`). The automatic input sensitivity option and the mic
test in Voice & Audio settings are web-path features and are not offered on
Linux (`features/settings/VoiceAudioTab.ts`). Per-user and output volume
came later (Audio parity, below); camera and remote video are phase 2 (below),
screen share phase 3. rust-sdks #1408
stays a tracked leak: the upstream fix is an 11-line `webrtc-sys` C++ change
(PR livekit/rust-sdks#1408, open, CLA unsigned) that detaches the frame
transformer in `FrameCryptor`'s destructor; carrying it means a vendored
`webrtc-sys` under `[patch.crates-io]`, which is the follow-up if the soak
needs it before upstream lands.

### Phase 2: camera and remote video

**Frames never cross IPC.** On WebKitGTK the invoke path serialises binary as
JSON (one 720p I420 frame took 53 ms, about 19 fps at best), so each native
session binds its own **frame socket**: a WebSocket listener on `127.0.0.1`
with a random 256-bit token (`video.rs`). Its URL, token included, reaches
the webview only as the `native_voice_connect` result
(`NativeVoiceConnected.frames`); the handshake is refused unless the request
path starts with the token (compared in constant time), so no other local
process or web page can read or inject frames. Closing the session drops the
server, which aborts the listener and every connection it accepted. A
renderer or preview whose socket closes while it is still in use reopens it
after 1 s, so a dropped connection does not freeze the tile for the rest of
the call. Three routes:

- `/<token>/remote/<track sid>`: one subscribed remote video track's decoded
  frames, native to webview, as width, height and the three I420 planes
  packed tightly. The renderer acknowledges each frame (an empty message)
  once drawn, and the backend sends the next only after that ack, keeping
  just the latest decoded frame meanwhile, so a slow renderer drops frames
  instead of queueing them (the webview's socket reads eagerly, so TCP
  backpressure alone would not hold them back). The remote track table is updated
  from the room's events before they are forwarded, so the webview never asks
  for a track the socket does not know.
- `/<token>/camera`: the local camera capture's preview, native to webview,
  acknowledged like a remote track; it ends with the capture. The host
  captures and publishes the pixels (`camera.rs`); the webview only reads them
  back for the self-view and the settings preview.

**Remote video.** On `trackSubscribed` for a video track, `NativeRoom` opens a
`NativeVideoRenderer` (`features/voice/native/videoRenderer.ts`): it draws each
frame with a WebGL2 I420→RGB shader (BT.601 limited range). The canvas itself
is the picture: `lib/voice/videoSurface.ts` shows it right after any `<video>` given
the renderer's `MediaStreamTrack` and hides that `<video>`, following it into
the pop-out window, the mini-player and back. The track is
`canvas.captureStream(0)` and carries no frames: on some WebKitGTK GPU stacks
a captured canvas reached the `<video>` as its first two frames only, and
remote video froze. The adapter raises
`RoomEvent.TrackSubscribed` with that track, so `roomEventHandlers`, the video
grid consumes a MediaStream exactly
as they do on Windows. `trackUnsubscribed`, `trackUnpublished` and a
participant leaving dispose the renderer and raise `TrackUnsubscribed`
(before `ParticipantDisconnected`, as livekit-client does); `disconnect()`
disposes every renderer.

**Camera (Linux: native capture).** The camera is captured in the host
(`camera.rs`), not the webview: WebKitGTK freezes a hidden page's `<video>`
element and stops `requestVideoFrameCallback`, so the old webview pump stalled
whenever the OwnCord window was hidden, minimized or covered (the defect
below). `NativeRoom.localParticipant.createCameraTracks` is the stand-in for
`createLocalVideoTrack`: `enableCamera` in `screenShare.ts` calls it only when
the room exposes it, so Windows and macOS keep the web path. It starts a
`GstDeviceMonitor`-listed `Video/Source` (V4L2 or PipeWire) through
`v4l2src`/`pipewiresrc` (or the monitor's own element for the id) →
a capsfilter pinning the camera mode → `decodebin` → `videoconvert` → an I420
`appsink`, capped at the selected
preset's resolution (720p for the default "medium", 1080p when chosen; "source"
is uncapped, `createCameraTracks`' `resolution` option), and returns a
`NativeCameraTrack` whose `mediaStreamTrack` is the capture's local preview
(the frame socket's `camera` route, drawn by the same WebGL renderer as remote
video). The track is captured and independent of the window: the settings
preview and the self-view read it back, and it keeps running while the window
is hidden. Camera device ids come from the backend, as audio's do
(`native/devices.ts`): `native_voice_list_cameras` is the device monitor.
`native_voice_publish_camera(capture, options)` publishes the running capture
(VP8, E2EE) and returns the publication's sid; camera off names that sid
(`native_voice_unpublish_camera`), and a capture a newer one replaced is a
no-op — the capture itself keeps running for the preview (the web path keeps
its track until `stop()`). `native_voice_stop_camera(capture)` stops the
capture and releases the pipeline and the device. The backend unpublishes the
camera's live publication, which follows the SDK's republish (a new sid) after
a full reconnect; a republish that continues no live camera (camera off, or a
newer camera published, while the SDK was between its unpublish and republish)
is unpublished rather than left published with no frames. A device unplugged
mid-capture ends the stream; the backend sends `cameraCaptureEnded` and the
track raises `ended`, which the shared code already handles by turning the
camera off. The settings tab's own camera preview has no room: it starts a
capture and its own frame socket (`native_voice_start_camera_preview`), read
back over the same `camera` route. During a call whose camera runs, the device
is the call's (V4L2 refuses a second open), so the preview start returns the
call's frame socket instead; the call's camera start drops a standalone preview
first. Either way the preview's socket closes and the tab starts the preview
again, which then shows whichever capture owns the camera.

The camera mode is chosen, not left to the source: `v4l2src` on its own takes
raw over MJPEG and the largest size, and a laptop webcam's 1080p YUYV mode
often runs at 5 fps. `pick_mode` (`camera.rs`) reads the device's listed modes
and takes one that reaches the asked rate, at the smallest size covering the
cap (raw before MJPEG at equal size); a pinned mode that fails to negotiate
before its first frame falls back to the source's own choice. Screen share is
phase 3 (below).

**E2EE covers video exactly as audio.** The camera is published into the same
room, whose single key provider and `KEY_INDEX` 0 already cover every sender
and receiver cryptor; nothing video-specific touches keys. The interop test
proves it both ways (below).

**Lifecycle (B7-11).** The renderer, the screen track and the camera track are
owned by `NativeRoom` and disposed with their track or in `disconnect()`
(stopping the camera track stops its host capture). `getSessionDebugInfo().native`
also reports `videoRenderers`, `cameraCaptures` and `screenTracks` (TS) and
the backend's `videoSockets` (open frame-socket connections) and
`cameraCaptures` (capture threads alive); the backend's `localTracks` counts
the camera. No lifecycle-inventory entries were added: the socket and GL
listeners live on objects the renderer owns, and the camera pipeline is
released by dropping its capture thread in `dispose()`.

**Interop test (CI), video.** Three cases in `interop.spec.ts`. With
`--video 640x360`, the example captures moving bars as the camera through the
same native capture thread and pipeline a device drives (CI has no camera) and
publishes it, and reads every subscribed remote video track back through the
remote route. Measured 2026-09-22 (with the earlier webview pump; the native
pipeline is equivalent): Chromium decodes the native camera at 640×360, about
28 fps (143 frames in 5 s), with 0 encryption errors; the native side reads
Chromium's fake camera through the socket at about 20 fps (the fake device's
rate); the socket is bound to 127.0.0.1, refuses a reversed or missing token,
and is gone after close. **Negative control:** with a different key, Chromium
decodes **0** video frames and counts decryption errors, and the native side,
which subscribed and opened its socket, reads **0** frames of Chromium's
camera. The third case runs the camera and a screen share **together** with
E2EE for the soak window and asserts both decode and the process closes
cleanly — the regression guard for the silent camera-plus-screen crash
(#2095), and where a crash-log line would surface as evidence.

The camera-cycle case waits for each camera to be acknowledged by its
subscriber (the browser sends a `camera-subscribed` data message carrying the
sid once the track is attached, 5 s at most) before the camera is unpublished,
and the spec asserts the browser peer saw 0 reconnects: the SFU answers an
unpublish that collides with a subscriber's own negotiation with a full
reconnect, which showed up as 0 decoded frames. The server's own
`LocalTrackSubscribed` event is too early a signal, since it precedes the
subscriber's offer.

**CPU at 720p (measured 2026-09-22, before native capture).** Harness: a
release build of the interop example as the app's native session
(`--video 1280x720 --external-camera`, since removed), a second native peer
publishing 720p30 moving bars, and a WebKitGTK 2.52.6 view (python-gi, the
system webview the app uses) running the app's own `NativeVideoRenderer` and
`CameraUplink` (the TS modules, bundled) against that session's frame socket,
with WebKit's mock 1280×720 camera. With native capture the webview's upload
half of the last row disappears; the figures below bound the old path and
remain representative of the receive/encode cost. The
host was 16 vCPUs of a Ryzen 9 5900X, under Xvfb **with no GPU**: WebGL and
compositing ran in software (llvmpipe). Figures are % of one core over 15 s:

| Scenario                                                     | Native session | WebKitWebProcess | WebKitNetworkProcess | Xvfb | Total |
| ------------------------------------------------------------ | -------------- | ---------------- | -------------------- | ---- | ----- |
| 720p30 remote → WebGL → captureStream tile (30.1 fps drawn)  | 21             | 116              | 9                    | 3    | 149   |
| same, canvas shown directly (no captureStream)               | 20             | 107              | 9                    | 3    | 139   |
| mock 720p camera + preview only (no upload, no remote drawn) | 18¹            | 60               | –                    | 2    | 80    |
| 720p30 remote + 720p camera preview + upload                 | 35             | 233              | 19                   | 6    | 293   |

¹ The native session still decodes the subscribed 720p remote video with no
renderer attached.

In the last row the remote still draws at 30.1 fps, the preview at 19.7 fps
(WebKit's mock camera delivers about 20 fps), and the other peer decodes the
uploaded camera at 20 fps and 1280×720, which is the uplink proven end to end
through WebKitGTK. Reading the rows: the native side costs about 20% for a
720p30 receive (VP8 decode, decrypt, pack) and about 15% more for the camera
(convert, encode, encrypt). `captureStream` adds about 8% over drawing the
canvas directly. The camera upload (`copyTo` of RGBA plus the socket send)
adds about 58% in the webview, and the WebSocket relay through WebKit's
network process adds about 10% per direction. Most of the webview figure is
software GL, which a desktop GPU takes over.

**Not exercised on real hardware:** a physical camera (the backend's GStreamer
capture from V4L2 or PipeWire, whose samples `videoconvert` forces to I420;
`camera.rs`'s unit tests cover that conversion), GPU-accelerated WebGL, a real
Wayland or X11 session, and the packaged Tauri app driving the flow end to end
(the unit tests cover `NativeRoom` and the contract, and the harness covers the
renderer and the camera track against a real session). CI exercises the native
video path and E2EE with synthetic sources only; the CPU harness is not in CI.

**Known leak, measured.** Every camera off/on republishes, and each publish is
a new sender: 5 cycles grew the process by **+3 idle threads per cycle**. That
is the sender's `FrameCryptor` thread (rust-sdks #1408) plus the
`VideoEncoderQueue` and `VideoFrameTransformer` threads it keeps alive. The
interop test pins that rate. Muting in place instead, as the microphone does,
would avoid it but would leave a frozen tile on remote clients where the web
path closes it. The #1408 fix (a vendored `webrtc-sys`, above) is the
follow-up.

**Simulcast camera, interop (CI).** The app publishes its camera simulcast at
every quality but "source", at 1280×720 for the default 720p ("medium")
preset (a 1080p camera adds a 720p layer, `cameraSimulcastLayers`); the
case above covers a single-layer 640×360 camera. A third case publishes the
example's camera with `--video 1280x720 --simulcast` and requires the browser
to decode more than 10 frames in every one of 8 consecutive seconds, so a
camera that sends one frame and then stalls fails it. Measured 2026-10-02: 18
to 19 fps at 1280×720 with a debug build, 0 encryption errors.

#### Known defect: the camera stalls while the window is hidden

**Fixed** by option B (native capture, above): Linux camera capture moved into
the native backend, so it no longer reads a `<video>` element and no longer
depends on the window being visible. The reproduction and evidence below are
kept as the diagnosis that chose it.

Reported on v2.1.0-beta.2 (Ubuntu, WebKitGTK): peers see one camera frame and
then a stalled tile. The track stays published and unmuted, the uplink and its
socket stay open (`cameraUplinks: 1`, `videoSockets` counts it), and nothing
is logged.

- **Trigger:** the OwnCord window stops being visible: minimized, unmapped,
  or fully covered on X11. Sharing your screen or switching to another app
  does exactly that.
- **Mechanism:** WebKit suspends rendering updates for a hidden page. The
  pump is driven by `requestVideoFrameCallback`, which runs only in those
  updates, so it stops. The `<video>` it reads from also stops advancing: a
  `VideoFrame` built from it keeps the same timestamp, and timers are
  throttled to about one per second. No pump that reads a `<video>` element
  can keep a hidden camera live.
- **Symptom:** the native source receives no more frames. Peers keep the
  last one, or a black tile once their side treats the stream as stalled.
  Frames resume when the window is shown again.
- **Not the cause:** the "camera pump did not start: The operation was
  aborted" warning. That is `dispose()` clearing `srcObject` while `play()`
  is still pending, which is a camera turned off before playback began (a
  quick double toggle).

**Reproduced (2026-10-02).** WebKitGTK 2.52.3, the same `Version/60.5` user
agent as the report, in a python-gi window configured like
`linux_media.rs`. It ran the app's own `CameraUplink` (bundled) against a
counting socket, with WebKit's mock 1280×720 camera.

- Window visible: about 18 fps.
- Window hidden from t = 7 s to t = 14 s: 0 frames.
- Window shown again: about 18 fps.

The same pump fed into a native session, simulcast and E2EE, decodes
continuously in Chromium while the window is visible.

Ruled out by experiment:

- `bufferedAmount` drain.
- The canvas fallback (it carries real pixels).
- `play()` on a detached element. WebKit's GStreamer player suspends a
  muted, invisible video only if its pipeline is already running when the
  check happens, which a fresh element's is not.

Not reproduced here: a physical camera. WebKit's device lookup did not
complete against a PipeWire virtual camera in the test container.

**What would disprove it:** the stall appears while the OwnCord window stays
visible and in front the whole time.

**Options.**

- **A. Keep capture in the webview.** Enable WebKitGTK's off-by-default
  `MediaStreamTrackProcessing` feature on the app's webview. Read a clone of
  the camera track in a Worker through `MediaStreamTrackProcessor`, and send
  on the same socket and wire format.
  - Prototyped: about 20 fps while the window was hidden, with the
    original track and the self-view unaffected.
  - The crate binds WebKitGTK only to 2.40, so the 2.42+ feature API would
    have to be looked up at runtime.
  - The fix depends on a WebKit feature flag WebKit does not ship enabled.
- **B. Capture the camera natively (chosen; implemented).**
  - GStreamer through `gstreamer-rs`: a `GstDeviceMonitor` lists
    `Video/Source` devices (V4L2 and PipeWire), and the monitor's element
    (`v4l2src` or `pipewiresrc`), then `decodebin` and `videoconvert`, feed
    an I420 `appsink`. Frames go straight to the camera's `NativeVideoSource`
    (`camera.rs`), so there is no webview hop.
  - Camera device ids come from the backend, as audio's do
    (`native/devices.ts`): `native_voice_list_cameras` is the device monitor,
    and `NativeRoom.createCameraTracks` starts the capture, the way
    `createScreenTracks` starts the screen share.
  - The self-view and the settings preview read the capture back over a
    frame-socket route, as the screen-share preview does (the frame socket's
    `camera` route, now server to webview).
  - The runtime libraries ship with WebKitGTK on Ubuntu/Debian (the distro
    packages pull them in), but a minimal or non-Debian install can lack them:
    `native_voice_camera_support` reports whether GStreamer initialised and the
    capture pipeline's required elements exist, and the settings preview and
    the in-call camera button report the missing support instead of an empty
    camera list. The build gains the GStreamer `-dev` packages
    (`libgstreamer1.0-dev` and `libgstreamer-plugins-base1.0-dev`): the CI and
    release jobs install them in their Linux system-dependency step, and a
    local Linux build installs them by hand (`linux-webrtc-toolchain.sh`
    fetches only clang, libwebrtc and the CUDA headers). The crate tree got a cargo-deny/osv
    review.
  - Capture no longer depends on the window being visible, and the camera
    frames' second trip through WebKit's network process (about 10% of a
    core per direction, above) goes away.
  - Windows and macOS keep the webview `getUserMedia` path; only
    `NativeRoom` implements `createCameraTracks`, and `enableCamera` uses it
    only when the room exposes it (Linux).

### Phase 3: screen share

**Capture is native.** The webview has no `getDisplayMedia` worth using, so
the backend captures with libwebrtc's `DesktopCapturer`
(`src-tauri/src/native_voice/screen.rs`), which is two different mechanisms:

- **Wayland** (libwebrtc's own test: `XDG_SESSION_TYPE=wayland` and
  `WAYLAND_DISPLAY` set): the xdg-desktop-portal ScreenCast flow over
  PipeWire. The app cannot enumerate or choose anything; the portal's dialog is
  both the picker and the consent, and it is never bypassed.
  `native_voice_screen_sources` answers `portal: true`, the
  webview's dialog shows only its quality step (no sources), and
  `native_voice_start_screen("portal")` raises the portal dialog after Go
  Live. The portal's D-Bus replies complete on the default GLib main context,
  which the app's GTK loop runs, so livekit's `glib-main-loop` feature (a
  second loop on that context) stays off.
- **X11**: `native_voice_screen_sources` enumerates screens (XRandR monitors)
  and titled top-level windows, each with a thumbnail captured on the spot (a
  PNG at most 120×68, which keeps even an incompressible one under 33 KB as a
  data URL, so 30 sources cost about 1 MB of IPC), and the webview's "Share
  your screen" dialog (`features/voice/ScreenSharePicker.ts`, adapted by
  `features/voice/native/screenPicker.ts`) shows them in Screens and
  Applications tabs, so what will be shared is visible before sharing starts.
  Nothing is captured until the user presses Go Live.

**The shared path runs unchanged.** `features/voice/screenShare.ts`'s
`enableScreenshare` makes one Linux-only call: instead of
`createLocalScreenTracks` it asks the room for
`localParticipant.createScreenTracks`, which `NativeRoom` implements as pick,
then `native_voice_start_screen`. That resolves once the first frame arrives
(on Wayland, after the dialog), so the web path's generation guard around the
OS picker covers the portal dialog too. libwebrtc cannot tell a dismissed
portal dialog from a refused or failed one, so a portal capture that ends
before its first frame gets a soft "didn't start" notice; the X11 picker's own
dismissal raises the `NotAllowedError` a dismissed browser picker does, which
the shared code keeps silent, and a picked source that fails or produces no
first frame is reported as a failure. The portal's dialog is not time-bounded;
a stop or leave ends the wait. The
returned `NativeScreenTrack` stands in for the browser track: its
`mediaStreamTrack` is the local preview (the frame socket's `/screen` route,
drawn by the same WebGL renderer as remote video), `publishTrack` publishes
the capture (`native_voice_publish_screen`, `TrackSource::Screenshare`,
screencast content, the bitrate and frame rate on the track's
`publishEncoding`), and `stop()` or unpublish ends it
(`native_voice_stop_screen`). The capture's frame rate and size cap, and the
publish encoding, come from the same stream-quality presets as the web path,
at the quality and frame rate picked in the dialog for this share (defaulted
from the saved settings) rather than the saved settings alone. When the
capture ends on its own (the user pressed stop on the desktop's sharing
indicator, or the shared window closed), the backend sends
`screenCaptureEnded` and the track raises `ended`, which the shared code
already handles by stopping the share.

**Capture ids scope everything.** Each start returns a capture id; publish
and stop name it, and a stop naming a capture a newer start replaced is a
no-op, the camera's stale-unpublish rule; a republish after a full reconnect
follows the camera's rules too (the live sid is tracked, an orphan is
unpublished). The start waits for its first frame
without holding the session, so a leave or a stop while the portal dialog is
open ends the wait instead of queueing behind it.

**E2EE covers screen share exactly as the camera**: the same room, key
provider and `KEY_INDEX` 0. **Screen-share audio** is a separate capture,
described under "Screen-share audio" below (WP LP-8). Remote screen shares
(video and their audio) play on Linux through the phase 1 and 2 paths already.

**Releasing it.** Each capture runs on its own thread, polling the capturer at
the capture frame rate. Stopping (or leaving) joins that thread, which drops
the capturer: that closes the X connection, or the portal session and its
PipeWire stream. `getSessionDebugInfo().native` reports the TS side's
`screenTracks` and the backend's `screenCaptures` (capture threads alive,
zero once every share has stopped); `localTracks` counts the published share
and `videoSockets` the preview socket. No lifecycle-inventory or guard
baseline entries were added: the picker's listeners live on its own modal,
which a `Disposable` owns.

**Proof.** The interop test (`tests/e2e/native-voice/interop.spec.ts`) shares
a synthetic 1280×720 source (moving bars, `--screen`) through the same
capture thread, preview route and publish: Chromium decodes it at 1280×720
with no decryption errors (measured 2026-09-23: 63–76 frames in 5 s at the
15 fps capture rate), the preview arrives on the frame socket, and five
stop/start cycles with a stale stop in each leave exactly the live capture.
The wrong-key control decodes **0** frames of the share, with decryption
errors. The X11 path was exercised on Xvfb (not in CI): enumeration found the
screen and a titled window, each with a thumbnail, both captured (the screen
scaled to the 1280×720 cap) — `screen.rs`'s ignored test,
`xvfb-run cargo test -- --ignored x11` — and, in a one-off probe, closing the
window ended its capture and released its thread.

**Known leak, measured.** Like a camera toggle, each share is a new sender:
five stop/start cycles grew the process by **+3.5 to +4.6 threads per
cycle** (20 cycles alone: +65) — per sender one `FrameCryptor` and one
`VideoFrameTransformer` thread and one or two `VideoEncoderQueue` threads
(the screencast encoder sometimes restarts once). None of it is the capture
thread, which is joined, and file descriptors stay flat (17 → 17 across 5
and 20 synthetic cycles; on Xvfb, listing and capturing every source leaves
the count unchanged, so each X connection closes with its capturer). Closing
the room releases the encoder and transformer threads but not the
`FrameCryptor` ones: after 20 cycles and close, 22 `FrameCryptor` threads
remained (one per share plus the microphone's and the first share's) —
rust-sdks #1408 itself, process-lifetime until the vendored fix. The interop
test pins five threads per cycle as the ceiling and flat descriptors.

**Not exercised:** the Wayland portal flow (no real Wayland desktop here or
in CI: the dialog, the consent, cancelling it, and stopping from the
desktop's indicator), X11 on a real desktop with a window manager, multiple
monitors, and the packaged app driving a share end to end. The binary-size
cost of linking libwebrtc's desktop-capture code is not measured here; the
release legs show it.

**Phase 0 verification.** The Linux client was built on GitHub-hosted
`ubuntu-22.04` and `ubuntu-22.04-arm` runners, before (`dev` at `dba68fe8`)
and after this change, with clang 21.1.8 from apt.llvm.org (package
`1:21.1.8~++20251221032842+2078da43e25a-1~exp1~20251221153008.77`) on both
architectures; all four legs passed
([run 35715158290](https://github.com/J3vb/OwnCord/actions/runs/35715158290)).
Stripped `owncord-client` sizes, in bytes:

| Arch  | Before     | After      | Delta    |
| ----- | ---------- | ---------- | -------- |
| x64   | 23,697,480 | 24,135,520 | +438,040 |
| arm64 | 21,311,640 | 21,629,784 | +318,144 |

Unstripped, x64 grew 35,109,848 → 35,977,288 (+867,440) and arm64 33,693,744 →
34,310,096 (+616,352); gzip-6 of the stripped binary grew by 162,390 (x64) and
52,288 (arm64). `Client/scripts/check-glibc-floor.sh` on the built binaries
reports a highest strong requirement of GLIBC_2.34 on both architectures,
within the Ubuntu 22.04 floor of 2.35.

### Screen-share audio

**Shipped in WP LP-8 (a: capture, b: publish, c: the webview).** When the
picker's Share audio switch is on, the session captures the sound of the other
applications and publishes it as `ScreenShareAudio` beside the share's video.

**What is captured.** `src-tauri/src/native_voice/share_audio.rs` records each
playing stream on the default output through the PulseAudio protocol (a
"record directly on a sink input" request per stream), so it works on
PulseAudio and on pipewire-pulse alike, and mixes the streams to 48 kHz
stereo with `playout::Mixer`. A monitor of the output would carry OwnCord's own
call and cannot be subtracted, which is why the capture is per stream. The
stream list is polled every second, so an application that starts playing is
picked up within about a second.

**What is left out.**

- **OwnCord's own sound.** A stream is OwnCord's when its client is named
  `cpal-pulseaudio-<our pid>` (how cpal names every host connection; a cpal
  upgrade that renames it must be re-checked), or when the sink input's, else
  its client's, `application.process.id`, else its client's
  `pipewire.sec.pid`, is in our process tree. **Any OwnCord descendant process
  is excluded**, such as the webview's web process, which is the same rule as
  Windows' process-tree exclusion of the browser. The call, app sounds, the mic
  test and a video playing in OwnCord's own window are therefore not shared.
- **Streams off the default sink**, and muted ones. Filter outputs such as
  echo-cancel or combine sinks sit on the hardware sink and already contain
  every application, OwnCord included. This matches Windows, which loops back
  the default render endpoint.
- **Anything but playback.** A recording is kept only when the server links it
  to an application's stream, an output's monitor, or a default output that is
  itself a source too (`is_playback`).

**Lifetime.** The audio belongs to the share's capture. A codec republish and
a Change source keep it; Stop, leave and a replaced share release it, and a
full reconnect republishes it under its new sid. In the webview a
`NativeScreenAudioTrack` (`features/voice/native/screenAudioTrack.ts`) rides
the shared screen-share code beside the video: `NativeRoom` routes
`screen_share_audio` to `native_voice_publish_screen_audio` and
`native_voice_unpublish_screen_audio`, and a stop that lands while the host is
still publishing unpublishes the sid when it arrives. The picker keeps the
switch with the pick, so a restart after a reconnect shares audio again. When
no PulseAudio-protocol server answers (`Sources.audio` is false) the picker
shows a note instead of the switch.

**Published as the web path does**: `dtx` off, `red` off, 128 kbps
(`musicHighQualityStereo`), stereo, under the room key like every track.

**Viewers hear stereo.** Upstream livekit never asks the SFU for stereo, so
the SFU's answer would drop `stereo=1` and libwebrtc would build a mono Opus
encoder. OwnCord builds against a vendored livekit
(`Client/src-tauri/vendor/livekit/OWNCORD-PATCH.md`) that adds
`TrackPublishOptions::stereo`. `screen_audio_publish_options()`
(`native_voice/session/publish_options.rs`) sets `stereo: true`, which sends
`AddTrackRequest.stereo` and `TF_STEREO`, and the source is 48 kHz with two
channels (`screen_audio_source()`). `session/tests.rs` locks the flag. The
music share uses the same options.

**An answer that races the first packets.** livekit-server looks a track up
among the published and then the pending tracks under separate locks, so an
answer built just as the share's audio starts flowing can find neither and
leave `stereo=1` out (about one share in a hundred in CI). After both publishes,
and after a full reconnect republishes them (`session/events.rs`),
`session/stereo_watch.rs` reads the sender's negotiated codec every 500 ms for
five seconds from when it first shows and, when it reads mono, asks for one
more negotiation (the vendored `renegotiate_publisher`), at most three times.
The track is then published, so the next answer finds it and carries
`stereo=1`.
The webview path (Windows and the browser) runs the same watch in
`features/voice/stereoWatch.ts`: `roomLifecycle.ts` starts it on every
`LocalTrackPublished`, which also covers livekit-client's own reconnect
republish, and it renegotiates through the room engine's `negotiate()`, only
while the room is connected so it never races a resume's ICE restart. It reads
the outbound codec's `sdpFmtpLine`, which Chromium (WebView2) fills from the
answer; a browser that reports it otherwise leaves the watch idle.

**Not exercised here.** The share tests run without a sound server: the webview side is
proved with fakes (the track, the room routing, the picker) and the capture by
the fake-server tests in LP-8a. **Known limits:** ALSA-only, JACK-only and
PipeWire without pipewire-pulse setups have no PulseAudio-protocol server, so
the picker shows no switch; Flatpak and Snap packages see only some streams
(pipewire-pulse limits what a sandboxed client may list), so the share is
partial there. Not exercised on real hardware: PulseAudio 15 and 16 on
Ubuntu 22.04, whether the captured data is taken before or after an application's
own stream volume, and the viewer's channel count. Playing the shared audio on
speakers lets the microphone hear it, as on Windows; headphones avoid it.

### Audio parity: per-user volume

**Why an own mixer.** Per-user volume on the web path is livekit-client's
`RemoteParticipant.setVolume` (a gain node). The Rust SDK (livekit 0.10.0,
libwebrtc 0.3.55) exposes no per-track gain: the
device module mixes every remote track itself, and libwebrtc's own per-receiver
`AudioSourceInterface::SetVolume` is not bound. So the device module's playout
stays in its synthetic mode (the module is never acquired since the capture
moved too, below; at first the session switched it with
`set_adm_playout_enabled(false)`), which still pumps the decode pipeline every
10 ms, and the session plays remote audio itself
(`src-tauri/src/native_voice/playout.rs`): each subscribed remote audio track
is read as 48 kHz PCM through a `NativeAudioStream` (mono; screen-share audio
stereo since the capture work, below), queued per track
(played once 30 ms is queued, oldest audio dropped past 200 ms), and a
`cpal` output stream (20 ms periods) mixes the queues with each participant's
gain. `cpal` uses its pure-Rust PulseAudio host (PulseAudio and
pipewire-pulse; no libpulse link) and falls back to ALSA. Mixing and capture
processing stay f32 at 48 kHz; both streams open their device at 48 kHz in
f32, else i16, i32, u16, then any other 8- to 32-bit PCM format
(`src-tauri/src/native_voice/stream_format.rs`), and convert at the callback
edge, so a raw ALSA device without float samples still opens. A device with
no 48 kHz format does not open (there is no resampler).

**What follows the gain.** `native_voice_set_volume(session, identity,
volume)` sets the gain for that participant's microphone tracks (1 is unity;
the value `AudioElements` computes as per-user volume × output volume), kept
for the session so a gain set before the track arrives applies.
`native_voice_set_screenshare_volume(session, identity, volume)` does the same
for their screen-share audio, with the value the web path gives its
screen-share audio element: the stream tile's volume (0–1) × output volume,
clamped to 0–1, and 0 while the tile mutes it. Any other source plays at unity.
`NativeRoom` applies each participant's saved volumes when the participant
appears (the web path does it on the audio `TrackSubscribed`, which native
never raises), and `setUserVolume` / `setOutputVolume` reach it through the
shared `AudioElements` unchanged. The screen-share volume lives on
`AudioElements`' audio elements on the web path, which native never creates,
so `AudioElements` tells the native room when a tile's volume or mute or the
output volume changes (a listener only `RoomLifecycle.createNativeRoom` sets)
and the room re-sends every participant's gain. The volume menu, the tile's
stream volume and mute, and the settings tab's Output Volume slider (no
longer hidden on Linux) thus work as on Windows, persisted the same way
(`userVolume_<id>:<host>`, `outputVolume`).

**Output devices** now come from the output host, not the device module:
`native_voice_list_devices` lists `cpal`'s output devices (the host default
first, ids are `cpal`'s stable device ids, names the sink descriptions) and an
`audiooutput` switch reopens the output stream on the chosen device (an unknown
id falls back to the default and reports it; the device already playing is
left alone, and a device that fails to open leaves the current stream
playing). A sink that disappears mid-call is moved by the sound server itself.
The stream is opened on a concrete sink, so "System default" (an empty id)
would stay on the sink it opened on. A `devicechange` re-applies it (the
hot-plug re-apply above), and a default changed in the system mixer with no
hot-plug raises no `devicechange`, so a watcher thread asks the sound server
for the default sink every 2 s and, while "System default" is selected,
reopens the stream there when it moves. The same watcher reopens a stream the
sound server tore down (a suspend and resume, a PipeWire or PulseAudio
restart): the stream's error callback flags it, and the next tick reopens it
on the chosen device, or on the current default for "System default"; a
reopen or a default-move follow that fails is retried every tick until the
sound server answers. A chosen device not yet listed after the restart (a
Bluetooth sink that reconnects seconds later) falls back to the default, and
the watcher switches back to it on the first tick it is listed again. A
restart kills the host connection, so the watcher rebuilds it (`WatchedHost`
in `playout.rs`), never onto a lower backend than the one in use: while the
server is down `cpal`'s default host is ALSA, whose constant `default` device
would hide every later move of the real default. Hosts come from one
process-wide pool (`HostPool` in `playout.rs`), one per backend and role
(device lists, capture, playout): an idle dropped PulseAudio host never closes
its connection (pulseaudio 0.3.1's reactor thread is never woken to notice),
so a host is only replaced once its connection is dead, and capture and
playout keep separate connections because each connection runs its streams'
callbacks on one thread. The watcher adds one thread for the
call, starts when the stream first opens, and is stopped and joined when the
session closes.

**Echo cancellation reference.** At first the echo canceller's reference was
the device module's synthetic mix (every remote track at unity, on the pump's
clock). Since the capture moved to the app's own pipeline (below), the
reference is what `playout.rs` actually hands the device.

**Proof.** `playout.rs`'s unit tests drive the mixer with synthetic tones
(gain per participant and per microphone or screen-share audio, other
participants and other audio untouched,
a gain set before its track, priming and drift). The interop test
(`--volume 0.5`) measures it end to end: the native peer pulls its session's
own playout mix at the device cadence and compares it with the direct decode
of the browser peer's E2EE audio — measured 2026-09-23: mixed RMS 1487 vs
direct 2962, a ratio of 0.50. `getSessionDebugInfo().native.rust.audioStreams`
counts the per-track readers. **Not exercised on real hardware:** the `cpal`
output stream and the PulseAudio host's device list and switching;
`native_voice/pulse_tests.rs` covers them on virtual devices.

### Audio parity: RNNoise and the capture path

**Why an own capture.** The web path's Enhanced Noise Suppression is RNNoise
(WASM) on the microphone track. The SDK's device module hands its capture
straight to the encoder with no processing hook (its track is a plain
`LocalAudioSource` that feeds no sink), so the microphone moved to the app's
own `cpal` input stream (`src-tauri/src/native_voice/capture.rs`) and the
device module is no longer acquired at all. Each 10 ms of mono 48 kHz capture
goes through libwebrtc's standalone APM (`livekit::webrtc::native::apm`: echo
cancellation, noise suppression and gain control from the same three
preferences, plus a high-pass filter), then, with Enhanced Noise Suppression
on, through RNNoise (`nnnoiseless`, a pure-Rust port of RNNoise's 2018 model;
the web path ships the newer one), into
an unbuffered `NativeAudioSource` that backs the published microphone track.
Mute closes the input stream (the OS in-use indicator goes out) and keeps the
publication; unmute reopens it on the device it last resolved, without
enumerating devices. Push-to-talk never closes it: with the key up
(`native_voice_set_ptt_gated`) each processed frame is zeroed after the APM
and RNNoise ran, so the stream and their state stay up and the indicator
stays lit while PTT is armed. The input-sensitivity gate
(`native_voice_set_voice_gate`, `VoiceGate` in `capture.rs`) zeroes frames the
same way: it is the web detector (`vad-worklet.js`) on the same scale, the RMS
of each processed 10 ms frame against `vadThreshold`, with its ~32 ms attack,
6 dB hysteresis (it opens at the threshold and closes only 6 dB under it,
after a ~500 ms hold there), ~500 ms start-up grace and a 50 ms lookahead
(`lib/voice/gateScale.ts` holds the slider's decibel scale), and its
`voiceGate` events drive the local speaking ring as the web detector's
verdicts do. At either sensitivity, the slider's or the automatic one, the web detector also reads RNNoise's
per-frame speech probability (the RNNoise worklet's second output, into the
detector's second input): a frame opens the gate only when it clears the
level and RNNoise calls it a voice (probability ≥ 0.5), and counts as quiet
when it drops under the close level or RNNoise stops calling it a voice
(< 0.15). `MicProcessor` keeps RNNoise running for that verdict while
Enhanced Noise Suppression is off, with the voice routed around it. A level
gate alone would pass typing or a fan above the slider's level, and after
speech the hysteresis and hold would keep it open through them; the verdict
closes on both. A running RNNoise never reports exactly
0, so a silent probability input (RNNoise not started, or stopped by a
processor error) puts the detector back on its level alone rather than
leaving the gate shut. That rule is the web path's with Enhanced Noise
Suppression off (with it on, the Silero models decide, above); the native gate
uses it in both cases, with `speech` on the command: its probability is the return of `nnnoiseless`'s
`process_frame`, the processor runs RNNoise for the verdict alone while
Enhanced Noise Suppression is off, and the audio goes out undenoised. The
capture shares the
playout's watcher (`Watcher` in `playout.rs`): it reopens an input stream the
sound server tore down, switches back to a chosen microphone once it is listed
again, and, while "System default" is selected, follows the default source as
it moves; while muted it only re-resolves, so the next unmute opens the device
the selection now names. Unmuted, the device it last resolved changes only
once the new stream is open, so a failed open is retried on the next tick.

**APM and RNNoise together.** Both stay on when both are enabled, as on the
web path, where the browser's processing precedes the RNNoise worklet. The
order is fixed: the APM first, because echo cancellation needs the linear
echo path that RNNoise would break, then RNNoise on what remains. The toggle
is `enhancedNoiseSuppression`, read at join (`NativeVoiceAudioOptions`), and
the settings tab shows it on Linux again.

**The echo reference is the played mix.** The APM is shared: the capture
feeds its forward stream and the playout's output callback feeds its reverse
stream with exactly what it just gave the device (after every per-user and
screen-share gain and the per-track queues' delay), mixed to mono from the
front pair. The canceller estimates the remaining device delay itself.

**Playout changes that came with it.** Screen-share audio is read and queued
as stereo and keeps its left and right; everything plays on the device's
front pair (a mono source on both), and a centre, LFE or surround channel
stays silent. A per-track latency trim drops a queue back to its 30 ms prime
level once it has stayed above prime plus one device period for two seconds
straight, the backlog a stalled output callback leaves behind (the steady
level after a pull stays under that bound). Two seconds is deliberately slow:
a moment of network jitter refills a queue briefly and must not cost audio.

**Proof, with synthetic audio.** `capture.rs`'s unit
tests: RNNoise removes over 90% of the energy of steady white noise that the
plain chain keeps (the noise-suppression energy test); feeding the played
signal as the reference cancels a pure echo of it by over 10 dB once
converged, where the chain without echo cancellation keeps it; frames reach
the source only whole. `playout.rs` tests the front-pair layout, stereo
screen-share audio, and the trim: a 100 ms stall's backlog kept for 1.8 s and
trimmed after 2 s, a backlog that drains in time never trimmed. CPU cost,
measured with `cargo test --release --lib cpu_cost -- --ignored --nocapture`
on the build box (AMD Ryzen 9 5900X, 2026-09-23), per 10 ms frame of capture
plus its reference: the APM alone (AEC and NS on) 61 µs (0.61% of one core),
RNNoise alone 54 µs (0.54%), both together 102 µs (1.02%). RNNoise's cost is
therefore about half a percent of one core on top of the APM. **Not exercised on real hardware:** the
`cpal` input stream, the echo canceller against a real room's acoustics, and
RNNoise on real speech; they need a PipeWire or PulseAudio desktop with a
microphone.
