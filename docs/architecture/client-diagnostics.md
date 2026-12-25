# Client diagnostics: event codes and privacy contract

This page is the contract for the client's diagnostic event log: which events
the app may record, which fields each event may carry, how much is kept, and
what must never be in it. Every piece that records an event builds against
these rules, and the support bundle section says how it all leaves the device.
A short guide to reading a saved bundle is in
[Reading a client support bundle](#support-bundle).

The source of truth is the catalogue in
[`Client/src/lib/diagnostics/eventCodes.ts`](../../Client/src/lib/diagnostics/eventCodes.ts).
The tables below copy it, and `eventCodes.test.ts` fails when they differ.

## Why it exists

When a webcam freezes for a few seconds or a call drops, free-text log lines
do not say what the camera, tracks and connections did, in order. The event log is a short, structured timeline of
those facts. It goes into the existing support bundle
([Desktop client support bundle](diagnostics.md#desktop-client-support-bundle)),
saved through the same **Export support bundle** button. There is no other way
out: nothing is uploaded, and there is no separate report.

## How an event looks

An event is a code, a time and a few fields:

```json
{
  "t": 1762185600123,
  "code": "camera.stalled",
  "frames_sent": 18402,
  "encoder": "libvpx",
  "quality_limitation": "cpu",
  "width": 1280,
  "height": 720
}
```

- **Code**: `area.event`, lower case. The dot keeps client codes apart from the
  server's `snake_case` codes in `Server/admin/support_event_codes*.go`; the
  test fails if a client code, with its dot turned into an underscore, matches
  a server code.
- **Label**: a short plain sentence, for people reading the bundle.
- **Fields**: only the ones listed for that code. The recorder drops any other
  field, and drops a value that does not pass its type check.

## Field types

No field type holds free text.

| Type        | What it holds                                                                                 | Check                              |
| ----------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| `enum`      | one word from the list on the field                                                           | value is in the list               |
| `int`       | a count, a size in pixels, frames per second, a close code                                    | whole number                       |
| `ms`        | a duration in milliseconds                                                                    | whole number, not negative         |
| `bool`      | yes or no                                                                                     | boolean                            |
| `hash`      | a per-report hash of something that may hold a name, such as a camera label ("Alex's iPhone") | 8 hex characters                   |
| `pseudonym` | a per-report stand-in for a user or channel id (`u1`, `c2`), never the name                   | a letter and up to 4 digits        |
| `host`      | the server host name only                                                                     | no scheme, port, path or query     |
| `version`   | an app or webview version                                                                     | dotted numbers                     |
| `token`     | a short word the browser or OS defines: codec, encoder, exception code, module name           | letters, digits, `_ . -`, up to 48 |
| `code`      | another code from this catalogue                                                              | a known code                       |

Hashes and pseudonyms are made with a key that is new each time the app
starts and lives in memory only, so the same camera or user cannot be matched
across two runs. (A key per saved bundle would mean keeping the raw device
label or id in memory until the bundle is saved, which this contract forbids.)

## Never recorded

Tokens, keys, passwords, cookies, `Authorization` headers, call encryption
material, invite codes, message or DM text, upload file names, full URLs
(only the host), IP addresses (ICE events give the route type, never the
candidate), email addresses, OS user names (a home folder is written as `~`),
device labels (hashed), user and channel names (pseudonyms).

The catalogue test enforces this in two ways: the types above are the only
ones allowed, and a field whose name contains a word such as `label`, `name`,
`url`, `path`, `email`, `ip`, `token`, `key`, `password`, `text` or `message`
is rejected whatever its type.

## Privacy classes

Each code lists the data-lifecycle classes
([data-lifecycle.md](data-lifecycle.md)) its fields touch, the same numbers
the server's bundle manifest uses. Most codes touch none: they are technical
facts. A pseudonym may only be a `participant` (a user: class 1, identity,
as a pseudonym only) or a `channel` (only on voice join and leave: class 19,
voice state). The test checks that a code lists class 1 exactly when it has a
`participant` field and class 19 exactly when it has a `channel` field.

## Caps

The log keeps at most **2,000 events**, **512 KB** and the **last 30 minutes**,
whichever is reached first; the oldest events go first. Each code may record
at most 30 events a minute; the rest are counted and written once as
`events.dropped` with the code and count, so a reconnect loop or a flapping
device cannot push the start of an incident out of the log.

On the desktop and Android the log is also written to `events-<run start>-<part>.jsonl`
files in the client log folder, so it survives a crash. Each app run starts a
new file and a file that reaches 1 MB is closed for the next part, so the
newest events are always kept; the 4 newest older files are kept besides the
one being written. The support bundle carries these files with the logs. The
browser client keeps the log in memory only, and its bundle gets
`events-memory.jsonl`.
A setting, **Keep a diagnostic event log** (on by default), clears and stops
it.

## Support bundle

The support bundle (Settings → Diagnostics & logs → Export support bundle) is
the only way the event log and the native crash and exit lines leave the
device: the user saves the zip, nothing is uploaded. Built by
`Client/src/lib/supportBundle.ts`, format 2:

| File                                       | What it holds                                                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`                            | Format, a random report id, app version, time and the size cap; per file its byte size, SHA-256, data classes ([data-lifecycle.md](data-lifecycle.md)), values removed and bytes trimmed; the files left out     |
| `redactions.json`                          | Values removed per file and rule                                                                                                                                                                                 |
| `last-exit.json`                           | How the newest earlier run ended (`crash`, `exit` or `normal`, with `kind`, `code` and `module` as in `native.crash` and `native.exit`), read from the native log lines; plus the newest webview process failure |
| `logs/events-*.jsonl`                      | The event log files (desktop and Android), or `events-memory.jsonl` (browser)                                                                                                                                    |
| `logs/*.jsonl`, `logs/owncord-client*.log` | The client and native logs                                                                                                                                                                                       |

**Redaction.** Every file made from the app's data goes through
`Client/src/lib/diagnostics/redact.ts` before it is zipped; only the manifest
and the redaction report, which the bundle writes itself, skip it. The rules
look for shapes, each also in its JSON-escaped and URL-encoded forms and
across a wrapped line: a value whose name says it is secret (`token`,
`password`, `secret`, `api_key`, `cookie`, `invite`, …), bearer and JWT tokens,
`Authorization` and `Cookie` headers (to the end of the line or string),
recovery kit secrets and recovery codes, hex strings of 48 characters or more
(a session token is 64), URLs (cut to scheme and host; the app's own asset
URLs keep their path for stack traces), email addresses, IPv4 and IPv6
addresses (loopback kept), and home folders (written as `~`). Text with no
shape, such as a typed message, cannot be found this way: keeping it out of
the logs stays the logger's and the event log's job, and the README tells the
user to read the bundle before sharing it. `redact.test.ts` holds the corpus
of fake secrets; `support-bundle.test.ts` plants shaped values in every source
and checks that no file carries one.

**Size.** The bundle stays under 4 MB. Past it, the largest group of logs
(client logs, event files, native logs) gives way first, from the start of
its oldest file and at a line boundary, so the newest lines of every group,
where the incident is, stay whole. A file cut to nothing is listed under
`omitted` in the manifest.

## Camera stall threshold

The camera counts as **stalled** when `framesSent` stays flat for **2 s** or
more on every active camera layer while the camera track is live and not
muted. It **resumes** when `framesSent` grows again, and `camera.resumed`
records the gap.

- The check reads the stats the voice code already polls every 2 s
  (`Client/src/lib/voice/connectionStats.ts`); it starts no timer of its own.
- Layers the server paused because nobody is watching (dynacast is on for the
  camera, `roomLifecycle.ts`) are not active and do not count. Without that
  rule, sitting alone in a call with the camera on would look like a stall.
- The reported freeze on Windows lasts about 5 s, so 2 s catches it with room
  to spare, while a single slow encoder frame does not.
- The events carry raw facts only (frames sent, encoder, whether it is the
  GPU encoder, the limitation reason, the size). Deciding what caused a stall
  and warning the user belongs to the capture-health work, which writes its
  results into this same log.

## Who emits what

Every code has an emitter; the catalogue test checks that each listed `.ts`
emitter really records its code. `app.visibility` and `app.network` come from
the WebSocket client's wake listeners, so they are recorded while signed in,
and only the network coming back (`online`). `app.resumed` comes from the same
client's sleep check (the wall clock jumping past the wake threshold), once per
sleep: the app cannot record anything while the computer sleeps, so there is no
"going to sleep" event. Hangs and recoveries stay in the native log as
`[hang]` lines, which the bundle carries.

Your microphone closing and opening: `mic.muted` and `mic.unmuted` come from
your mute, and also from a deafen, a moderator mute, a phone call's hold or a
microphone switch. The first unmute of a call, and joining unmuted, record
`mic.unmuted` too. A push-to-talk key records nothing. They carry a count of
the tracks received (`voices`, `voice_tracks`, `other_tracks` for stream sound
and music) and of the players on the page (`playbackCount.ts`). When someone is
heard twice, read the line of the mute that made it stop:

- `players_audible` plus `players_silent` above `voice_tracks` plus
  `other_tracks`: the app left an extra player on the page.
- `voice_tracks` above `voices`: that person's voice arrives twice.
- `players_audible` above the tracks minus `boosted`: a voice above 100% volume
  may play through its gain node and its player at once. A muted user or stream
  lowers `players_audible` and can hide this.
- Otherwise there is no extra player on the page. Look at stream sound
  (`other_tracks`) and the browser engine's own output next.

"Audible" means the player itself is not silenced; a stream the server paused
still counts. The Linux desktop app records neither event: its host owns the
microphone and the playback.

Screen shares: `share.started` and `share.stopped` follow the share's
publication (`voiceEventLog.ts`); `share.ended` is the browser or OS ending the
capture (its "Stop sharing" bar); `share.source_changed` and `track.replaced`
are a Change source that swapped the capture under the same publication. A
publication the log did not see start gets no stop, so leaving voice never
records a second one. While LiveKit reconnects it republishes every track, and
the share goes on, so that gets no share events; a reconnect that builds a new
room records `share.started` again on it. `track.layers_changed` comes from the
camera watchdog when the number of active camera layers moves; 0 means nobody
watches. `voice.left` is recorded by the leave itself (`roomLifecycle.ts` calls
`recordVoiceLeft`), because the leave drops the room's listeners before it
disconnects. A device change compares the capture's label as well as its id,
so a new default device counts and the same device picked by id does not; the
label is never recorded.

The call's Pop out / Bring back button records `voice.call_popout_press` from
capture listeners on the document it is drawn in (the app's, or the call
window's, wired again on each draw), so a press is seen even when the button's
own listener is not. `clicked` means a click reached the button; `covered` means
the press fell inside the button's box but landed on another element, named by
`target` (its first class, else its tag); `no_click` means the press reached the
button but no click followed within a second (a click on a button a redraw
replaced still counts as `clicked`). The state is read at the press.
`voice.call_popout` records each time the call's window opens, is refused,
draws the call into its page (again when the page loads) or closes, so a
`clicked` with no `voice.call_popout` after it means the button's own handler
did not run, and no press at all after a `drawn` means the window got no
input. A keyboard press has no pointerdown and records only `clicked`.

The log starts lazily after the first render (`appEvents.ts`). Events an owner
records before then wait in `eventSink.ts` (at most 200), so `ws.ts` and the
other startup-path owners only load that small file.

Owners push events; the log never reads app state. Camera and microphone
events come from the camera owner, WebSocket events from `ws.ts` (each tagged
with its connection-attempt generation, so an event from an old attempt is
recorded as such and never touches the live connection), voice events from the
room event handlers. Native crash and exit facts are written to the native log
by the Rust or Android code on the next start. Ten seconds after the app
starts, `appEvents.ts` reads the native log back and copies the newest ending
into the event log as `native.crash` or `native.exit`, and the newest webview
process failure as `native.webview_process_failed`. The lines it copied are
remembered, so a later start that finds the same newest line does not copy it
again.

### Android lines

On Android the app writes these lines into the same native log
(`owncord-client.log`), in the log plugin's format with the target
`owncord_client::android`. Every value is a code, a number or a class name:
never an exception message or Android's own description text, which can hold
a link or message text.

| Line starts with                                        | When                                                                                                                                                         | Values                                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `[exit] the previous run ended:`                        | Each start, for every earlier exit not reported yet (newest 3 at most). Android 11 and newer keep these; older versions get one "not available" line instead | `kind` (as `native.exit`), `reason` (Android's exit reason), `code` (signal, for `kind=signal`), `importance`, `age_ms`, `memory_mb`, `at` |
| `[crash] the previous run crashed:`                     | The same, for a crash                                                                                                                                        | `kind` (`jvm` / `native`), `code` (`exception`, or the signal of a native crash), `importance`, `age_ms`, `memory_mb`, `at`                |
| `[crash] uncaught exception:`                           | An exception nothing caught, just before Android ends the app                                                                                                | `kind=jvm`, `code` (exception class), `cause` (root cause class), `thread`, `module` (top app frame)                                       |
| `[webview] render process gone:`                        | The web view's page process crashed or Android killed it                                                                                                     | `process=renderer`, `reason` (`crashed` / `killed`), `priority`                                                                            |
| `[call] call service …`                                 | The background call service starts, is refused or stops                                                                                                      | `mic`, `camera`, or the refusal's exception class                                                                                          |
| `[call] screen …`                                       | A call starts or stops showing a camera or a stream, so the screen is kept on or may sleep again                                                             | none                                                                                                                                       |
| `[call] notification button:`                           | A button of a call notification was pressed (Mute, Unmute or Leave, Accept or Decline, or a tap on a ringing call)                                           | the button (`mute`, `unmute`, `leave`, `accept`, `decline`, `open`)                                                                        |
| `[call] incoming call shown, …`                         | The notification of a ringing call went up, `ringing` with the phone's ringtone or `silent`                                                                  | none                                                                                                                                       |
| `[app] moved to the background` / `[app] back in front` | The app leaves the screen or comes back                                                                                                                      | none                                                                                                                                       |
| `[idle] out of view for`                                | The app has been out of view for the idle delay and wakes its page to check the status (again one delay later)                                               | whole minutes out of view                                                                                                                  |

The newest reported exit's time is remembered, so an exit is never reported
twice across two starts.

## Event codes

### `app`

| Code             | Label                          | Fields                                                                                                                       | Emitted by                         |
| ---------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `app.started`    | App started                    | `app_version` (version)<br>`platform` (windows / linux / macos / android / browser / unknown)<br>`webview_version` (version) | `src/lib/diagnostics/appEvents.ts` |
| `app.resumed`    | Computer woke up               | `asleep_ms` (ms)                                                                                                             | `src/lib/ws.ts`                    |
| `app.visibility` | Window shown or hidden         | `state` (visible / hidden / minimized / restored)                                                                            | `src/lib/ws.ts`                    |
| `app.network`    | Network went online or offline | `state` (online / offline)                                                                                                   | `src/lib/ws.ts`                    |

### `native`

| Code                            | Label                           | Fields                                                                                                                                                                                                                                  | Emitted by                                                                                                                                                                                                    |
| ------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native.crash`                  | App crashed last time           | `platform` (windows / linux / macos / android / browser / unknown)<br>`kind` (signal / exception / panic / x_error / jvm / native / unknown)<br>`code` (token)<br>`module` (token)<br>`age_ms` (ms)                                     | `src/lib/diagnostics/appEvents.ts`<br>`src-tauri/src/crash_log.rs`<br>`src-tauri/src/exception_log.rs`<br>`src-tauri/src/system_crash_report.rs`<br>`android …/NativeLog.kt`<br>`android …/ExitInfoPlugin.kt` |
| `native.exit`                   | How the last run ended          | `platform` (windows / linux / macos / android / browser / unknown)<br>`kind` (normal / signal / unclean / anr / low_memory / killed_by_user / killed_by_system / unknown)<br>`last_seen_ms` (ms)<br>`memory_mb` (int)<br>`hang_ms` (ms) | `src/lib/diagnostics/appEvents.ts`<br>`src-tauri/src/exit_watch.rs`<br>`android …/ExitInfoPlugin.kt`                                                                                                          |
| `native.webview_process_failed` | A webview helper process failed | `process` (browser / renderer / gpu / utility / unknown)<br>`reason` (exited / crashed / unresponsive / killed / out_of_memory / unknown)                                                                                               | `src/lib/diagnostics/appEvents.ts`<br>`src-tauri/src/exit_watch.rs`<br>`android …/RenderGoneClient.kt`                                                                                                        |

### `camera`

| Code                      | Label                          | Fields                                                                                                                                                                                                                               | Emitted by                             |
| ------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `camera.started`          | Camera started                 | `device` (hash)<br>`width` (int)<br>`height` (int)<br>`fps` (int)<br>`requested_width` (int)<br>`requested_height` (int)<br>`requested_fps` (int)<br>`facing` (user / environment / unknown)                                         | `src/lib/voice/voiceEventLog.ts`       |
| `camera.stopped`          | Camera stopped                 | `reason` (user / ended / error / left_voice / replaced / unknown)                                                                                                                                                                    | `src/lib/voice/voiceEventLog.ts`       |
| `camera.device_changed`   | Camera device changed          | `device` (hash)                                                                                                                                                                                                                      | `src/lib/voice/voiceEventLog.ts`       |
| `camera.ended`            | Browser ended the camera track | none                                                                                                                                                                                                                                 | `src/lib/voice/voiceEventLog.ts`       |
| `camera.muted`            | Camera track muted             | `by` (browser / user)                                                                                                                                                                                                                | `src/lib/voice/voiceEventLog.ts`       |
| `camera.unmuted`          | Camera track unmuted           | `by` (browser / user)                                                                                                                                                                                                                | `src/lib/voice/voiceEventLog.ts`       |
| `camera.permission_error` | Camera could not open          | `error` (not_allowed / not_found / not_readable / overconstrained / abort / security / type / unknown)                                                                                                                               | `src/lib/voice/voiceEventLog.ts`       |
| `camera.stalled`          | Camera stopped sending frames  | `frames_sent` (int)<br>`encoder` (token)<br>`hardware_encoder` (bool)<br>`quality_limitation` (none / cpu / bandwidth / other / unknown)<br>`width` (int)<br>`height` (int)<br>`fps` (int)<br>`active_layers` (int)                  | `src/lib/voice/cameraStallWatchdog.ts` |
| `camera.resumed`          | Camera sends frames again      | `frames_sent` (int)<br>`encoder` (token)<br>`hardware_encoder` (bool)<br>`quality_limitation` (none / cpu / bandwidth / other / unknown)<br>`width` (int)<br>`height` (int)<br>`fps` (int)<br>`active_layers` (int)<br>`gap_ms` (ms) | `src/lib/voice/cameraStallWatchdog.ts` |

### `mic`

| Code                   | Label                              | Fields                                                                                                                                 | Emitted by                       |
| ---------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `mic.started`          | Microphone started                 | `device` (hash)<br>`sample_rate` (int)                                                                                                 | `src/lib/voice/voiceEventLog.ts` |
| `mic.stopped`          | Microphone stopped                 | `reason` (user / ended / error / left_voice / replaced / unknown)                                                                      | `src/lib/voice/voiceEventLog.ts` |
| `mic.muted`            | Microphone muted                   | `voices` (int)<br>`voice_tracks` (int)<br>`other_tracks` (int)<br>`players_audible` (int)<br>`players_silent` (int)<br>`boosted` (int) | `src/lib/voice/voiceEventLog.ts` |
| `mic.unmuted`          | Microphone unmuted                 | `voices` (int)<br>`voice_tracks` (int)<br>`other_tracks` (int)<br>`players_audible` (int)<br>`players_silent` (int)<br>`boosted` (int) | `src/lib/voice/voiceEventLog.ts` |
| `mic.device_changed`   | Microphone device changed          | `device` (hash)                                                                                                                        | `src/lib/voice/voiceEventLog.ts` |
| `mic.ended`            | Browser ended the microphone track | none                                                                                                                                   | `src/lib/voice/voiceEventLog.ts` |
| `mic.permission_error` | Microphone could not open          | `error` (not_allowed / not_found / not_readable / overconstrained / abort / security / type / unknown)                                 | `src/lib/voice/voiceEventLog.ts` |

### `track`

| Code                        | Label                             | Fields                                                                                                                                            | Emitted by                                                                    |
| --------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `track.published`           | Track published                   | `source` (camera / microphone / screen_share / screen_share_audio / unknown)<br>`codec` (token)<br>`simulcast` (bool)                             | `src/lib/voice/voiceEventLog.ts`                                              |
| `track.unpublished`         | Track unpublished                 | `source` (camera / microphone / screen_share / screen_share_audio / unknown)<br>`reason` (user / ended / error / left_voice / replaced / unknown) | `src/lib/voice/voiceEventLog.ts`                                              |
| `track.replaced`            | Track replaced                    | `source` (camera / microphone / screen_share / screen_share_audio / unknown)                                                                      | `src/lib/voice/voiceEventLog.ts`<br>`src/features/voice/screenshareChange.ts` |
| `track.layers_changed`      | Simulcast layers turned on or off | `source` (camera / microphone / screen_share / screen_share_audio / unknown)<br>`active_layers` (int)                                             | `src/lib/voice/cameraStallWatchdog.ts`                                        |
| `track.subscribed`          | Started receiving a track         | `source` (camera / microphone / screen_share / screen_share_audio / unknown)<br>`participant` (pseudonym)                                         | `src/lib/voice/voiceEventLog.ts`                                              |
| `track.unsubscribed`        | Stopped receiving a track         | `source` (camera / microphone / screen_share / screen_share_audio / unknown)<br>`participant` (pseudonym)                                         | `src/lib/voice/voiceEventLog.ts`                                              |
| `track.subscription_failed` | Could not receive a track         | `participant` (pseudonym)                                                                                                                         | `src/lib/voice/voiceEventLog.ts`                                              |

### `share`

| Code                   | Label                          | Fields                                                                                                                | Emitted by                                |
| ---------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `share.started`        | Screen share started           | `surface` (monitor / window / browser / unknown)<br>`width` (int)<br>`height` (int)<br>`fps` (int)<br>`native` (bool) | `src/lib/voice/voiceEventLog.ts`          |
| `share.stopped`        | Screen share stopped           | `reason` (user / ended / error / left_voice / replaced / unknown)                                                     | `src/lib/voice/voiceEventLog.ts`          |
| `share.ended`          | Browser ended the screen share | none                                                                                                                  | `src/features/voice/screenTrackStop.ts`   |
| `share.source_changed` | Screen share source changed    | `surface` (monitor / window / browser / unknown)                                                                      | `src/features/voice/screenshareChange.ts` |

### `voice`

| Code                      | Label                                       | Fields                                                                                                                                                                                                                                                                                                               | Emitted by                                    |
| ------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `voice.joined`            | Joined a voice channel                      | `channel` (pseudonym)<br>`native` (bool)<br>`after_ms` (ms)                                                                                                                                                                                                                                                          | `src/lib/voice/voiceEventLog.ts`              |
| `voice.left`              | Left the voice channel                      | `channel` (pseudonym)                                                                                                                                                                                                                                                                                                | `src/lib/voice/voiceEventLog.ts`              |
| `voice.call_popout`       | Call pop-out window opened, drawn or closed | `action` (opened / refused / drawn / closed)<br>`restore` (bool)<br>`by_user` (bool)                                                                                                                                                                                                                                 | `src/features/voice/videoGrid/popoutProbe.ts` |
| `voice.call_popout_press` | Call pop-out button pressed                 | `result` (clicked / covered / no_click)<br>`popped` (bool)<br>`window_closed` (bool)<br>`in_popout` (bool)<br>`app_hidden` (bool)<br>`target` (token)                                                                                                                                                                | `src/features/voice/videoGrid/popoutProbe.ts` |
| `voice.reconnecting`      | Voice is reconnecting                       | `attempt` (int)<br>`kind` (signal / media / full)                                                                                                                                                                                                                                                                    | `src/lib/voice/voiceEventLog.ts`              |
| `voice.reconnected`       | Voice reconnected                           | `after_ms` (ms)                                                                                                                                                                                                                                                                                                      | `src/lib/voice/voiceEventLog.ts`              |
| `voice.disconnected`      | Voice disconnected                          | `reason` (unknown_reason / client_initiated / duplicate_identity / server_shutdown / participant_removed / room_deleted / state_mismatch / join_failure / migration / signal_close / room_closed / user_unavailable / user_rejected / sip_trunk_failure / connection_timeout / media_failure)<br>`unexpected` (bool) | `src/lib/voice/voiceEventLog.ts`              |
| `voice.encryption`        | Call encryption changed                     | `state` (on / off / error)                                                                                                                                                                                                                                                                                           | `src/features/voice/roomEventHandlers.ts`     |

### `ice`

| Code        | Label                          | Fields                                                                                                                                                    | Emitted by                                 |
| ----------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `ice.state` | Media connection state changed | `transport` (publisher / subscriber)<br>`state` (new / checking / connected / completed / failed / disconnected / closed)                                 | `src/features/voice/livekitDiagnostics.ts` |
| `ice.route` | Media route chosen             | `local_type` (host / srflx / prflx / relay / unknown)<br>`remote_type` (host / srflx / prflx / relay / unknown)<br>`protocol` (udp / tcp / tls / unknown) | `src/features/voice/livekitDiagnostics.ts` |

### `ws`

| Code                     | Label                                       | Fields                                                                                                                                       | Emitted by               |
| ------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `ws.connecting`          | Connecting to the server                    | `generation` (int)<br>`attempt` (int)<br>`host` (host)                                                                                       | `src/lib/ws.ts`          |
| `ws.open`                | Server connection open                      | `generation` (int)                                                                                                                           | `src/lib/ws.ts`          |
| `ws.ready`               | Server connection ready                     | `generation` (int)<br>`after_ms` (ms)                                                                                                        | `src/lib/ws.ts`          |
| `ws.closed`              | Server connection closed                    | `generation` (int)<br>`close_code` (int)<br>`close_class` (normal / going_away / protocol / auth / policy / server_error / abnormal / other) | `src/lib/ws.ts`          |
| `ws.reconnect_scheduled` | Reconnect to the server scheduled           | `generation` (int)<br>`attempt` (int)<br>`delay_ms` (ms)                                                                                     | `src/lib/ws.ts`          |
| `ws.superseded`          | A newer server connection replaced this one | `generation` (int)<br>`by_generation` (int)                                                                                                  | `src/lib/ws.ts`          |
| `ws.stale_event`         | Event from an old server connection ignored | `generation` (int)<br>`live_generation` (int)                                                                                                | `src/lib/ws.ts`          |
| `ws.frame_invalid`       | Server message with the wrong shape dropped | `type` (token)<br>`field` (token)                                                                                                            | `src/lib/net/wsFrame.ts` |

### `events`

| Code             | Label                   | Fields                                 | Emitted by                        |
| ---------------- | ----------------------- | -------------------------------------- | --------------------------------- |
| `events.dropped` | Similar events left out | `dropped_code` (code)<br>`count` (int) | `src/lib/diagnostics/eventLog.ts` |

## Adding a code

1. Add it to `EVENT_CODES` in `eventCodes.ts` with a label, the file that
   emits it and its fields.
2. Add its row to the table above.
3. Run `npx vitest run src/lib/diagnostics/eventCodes.test.ts` from `Client/`.

A new field that needs a type not listed here, or free text, is a change to
this contract: write down why in this page first.
