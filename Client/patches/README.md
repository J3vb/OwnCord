# Dependency patches

This folder holds local fixes to npm packages, applied by `patch-package`. Read
it before you upgrade a patched package or add a new patch.

## How the patches are applied

- `Client/package.json` runs `patch-package --error-on-fail --error-on-warn`
  as its `postinstall` step. So `npm ci` fails if a patch does not apply, or if
  the installed package version does not match the patch.
- That is why each patched package is pinned to an exact version.
- Remove the `postinstall` hook and the `patch-package` dependency when no
  patches remain.

## `@tauri-apps/plugin-http` 2.10.0

**The problem.** The JavaScript SDK leaves request and response abort
listeners attached after their work is done. Aborting a body read that is in
progress also lets its late completion write to a closed stream, or release
the same Rust response resource twice. Those dropped cleanup promises can
cause unhandled rejections when the session changes or a connection test is
cancelled.

Version 2.7.0 improved this, and 2.10.0 fixed most of the rest upstream
(listener removal, double cancellation, late body reads). What 2.10.0 still
does is swallow every failed native cleanup: `fetch_cancel` and the response
finalizer's `dropBody` end in an empty `.catch`. Against the unmodified 2.10.0
release 16 of the 34 boundary regressions fail. The probe
(`tests/helpers/http-sdk-probe.mjs`) models 2.10.0's Rust side: the response
reuses the request's resource id, `fetch_cancel` closes either one, and a
read that ends or fails closes the id itself. So the patch stays, ported
onto 2.10.0's entry points, and is much smaller than the 2.7.0 one was.

**What the patch changes.** It edits both published entry points
(`dist-js/index.js` and `dist-js/index.cjs`). It:

- reports a failed `fetch_cancel` or body release through `console.error`
  instead of swallowing it;
- does not release a body again after a failed read: 2.10.0's Rust side has
  already closed it, and a second release would only log a false failure;
- runs one body cancellation per response and hands its failure to the caller;
- keeps the native rejection of a cancelled send as it is, rather than
  replacing it with a generic "Request cancelled".

Stream cancellation returns its cleanup promise. Unexpected cleanup failures
are still visible through that promise or `console.error`. Request and
body-read errors keep their original values.

**The one ignored failure.** Rust closes a resource itself when its send
fails, when its body ends or fails, and when the page navigates. So a cleanup
call that answers with the exact invalid-resource message for that request's or
response's own id finds it already released, and the patch treats that as done.
Other resource IDs, permission failures and transport failures are not ignored.

**Regenerating.** After you intentionally edit the two installed entry points,
regenerate the patch from `Client/`:

```sh
npm exec patch-package -- @tauri-apps/plugin-http
```

**Tests and removal.** The SDK boundary regressions import the real installed
ESM and CommonJS entry points, and control only the Tauri IPC replies. Keep
those tests, and the native HTTP cancellation scenario, when you upgrade the
plugin. Remove this patch when an upstream npm release passes both without
local changes. Update the npm and Rust lockfiles together.

## `livekit-client` 2.26.3

**The problem.** The E2EE worker acknowledges every `enable` message. The
manager then looks up the participant by identity to report its encryption
status. A remote participant can leave between the message and the
acknowledgement. That happens with a quick leave right after publishing, or
when the room's own reconnect re-sends `enable` for every peer. The SDK then
threw `couldn't set encryption status, participant not found` from the
worker's `onmessage`. That is an uncaught error the app cannot catch.

**What the patch changes.** It skips the status event for a participant who
has left. The local participant and peers who are still present are reported
as before.

Since 2.26.3 a participant update also re-sends each subscribed track's
encryption state to the worker. The patch forwards only an encrypted state, so
a track the worker set up as encrypted stays on the decrypting path, as it did
before 2.26.3. Whether a track is accepted at all is still decided by the app
when it is published and subscribed (`features/voice/mediaEncryption.ts`).

The patch also fixes two video-pipeline behaviours in `livekit-client`:

- `createVideoPublisher.prepare` (`dist/livekit-client.esm.mjs`) honours caller-
  specified `opts.scalabilityMode` (so VP9 Crisp Text shares keep `L2T3_KEY`
  instead of being forced to `L1T3`) and non-empty `mediaStreamTrack.contentHint`
  (so `"detail"` is not overwritten to `"motion"`).
- `RemoteTrackPublication.updateViewSettings(fn)` (`dist/livekit-client.esm.mjs`
  and `dist/src/room/track/RemoteTrackPublication.d.ts`) batches `setEnabled`,
  `setVideoDimensions` and `setFECProtection` into at most one
  `TrackEvent.UpdateSettings` emission per sync pass.

Only `dist/livekit-client.esm.mjs` (and the matching `RemoteTrackPublication`
type declarations) is patched. Vite and vitest resolve the
package's `import` condition, and the `require` entry is not bundled. The E2E
specs that load `livekit-client.umd.js` as a stand-in peer run it unpatched. The
package is pinned to 2.26.3 for the same install check described above. 2.23.0,
2.24.1 and 2.26.3 still throw there, so the patch was carried forward. In 2.26.3
the status report moved into `reportEncryptionStatus()`, so the guard now wraps
that call.

Since 2.24.0 the package also exports `livekit-client/core`, which ships its
own unbundled copy of the E2EE manager. That copy is not patched, so import
only the bare `livekit-client` specifier.

**Regenerating.** After you edit the installed file, regenerate the patch from
`Client/`:

```sh
npm exec patch-package -- livekit-client
```

**Tests and removal.** `tests/unit/livekit-e2ee-enable-ack.test.ts` and
`tests/unit/livekit-e2ee-track-update.test.ts` drive the installed SDK's real
`Room` and `E2EEManager` with a stand-in worker. Remove this patch when an
upstream release passes both (and exposes SVC/contentHint/batching parity) unchanged.
