# Connection & Authentication — target UX

**Verified against:** commit `5630aa1`, 2026-08-04 — except the reconnect
table's `replay resync` row, re-measured at `a3a0a49b`, 2026-09-18.
Part of the [Client UX Specification](README.md). Shared vocabulary, feedback
primitives, and the error matrix live in the [README](README.md) and are not
repeated here.

Covers: app boot → server-profile selection → health → login / TOTP /
register-by-invite → the connected handshake → reconnect → cert-TOFU trust.

---

## 1. Boot & page model

The app is a two-page state machine (`src/main.ts`: `activePage` +
`navigate()`, `connect | main`). `navigate()` only switches the page;
`main.ts:renderPage` mounts/destroys the page DOM.

```mermaid
stateDiagram-v2
    [*] --> Connect: launch
    Connect --> Authenticating: submit login (valid)
    Authenticating --> TotpChallenge: requires_2fa
    TotpChallenge --> Authenticating: code accepted
    Authenticating --> Connecting: token obtained → WS connect
    Connecting --> ConnectedOverlay: ws "connected"
    ConnectedOverlay --> Main: "ready" received
    Main --> Connect: logout / 401 / banned / cert-reject
    Connecting --> Connect: auth_error / connect fail
    Authenticating --> Connect: login error (stay on form)
```

**Target rule:** the transition `Connect → Main` is gated by the **connected
overlay**, which resolves only on the `ready` event — never navigate to Main on a
bare socket-open. (Already the case: `wirePostAuth()` inside `renderPage()` in `main.ts`.) This guarantees Main
never renders against empty stores. The overlay waits at most 30 s for `ready`
(restarted on each reconnect, `READY_TIMEOUT_MS` in `app/session.ts`); past
that it tears the session down, keeps the stored sign-in, and returns to the
connect form with "did not finish loading".

---

## 2. Connect page

Three regions: **server panel** (profiles + health), **login form**, and a
status area. Settings are reachable unauthenticated (for appearance/advanced).

### 2.1 Server profiles & health

| State               | Trigger                                                                 | Target reaction                                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `loading`           | Profile list resolving from the Rust store (`owncord:profiles`)         | Skeleton rows; no flash of "no servers"                                                                                                                                  |
| `ready`             | Profiles loaded                                                         | List with per-profile health dot                                                                                                                                         |
| `empty`             | No saved profiles                                                       | "Add a server to get started" with an inline add affordance                                                                                                              |
| add: duplicate host | Add-server address matches a saved profile's host (dialog ignores case) | Refused inline (`servers.add.duplicateHost`); `addProfile` returns the existing profile for an identical host. One profile per host, since credentials are keyed by host |
| health: reachable   | `GET /api/v1/health` ok within 3 s                                      | Green dot + server name/MOTD preview                                                                                                                                     |
| health: unreachable | timeout/opaque error                                                    | Amber "unreachable" dot; **do not** block selecting it (user may still try)                                                                                              |
| epoch: compatible   | `server-info.protocol_epoch == PROTOCOL_EPOCH`                          | No badge, no notice — Connect behaves as before                                                                                                                          |
| epoch: mismatch     | `server-info.protocol_epoch != PROTOCOL_EPOCH` (B7-12)                  | Advisory row badge only; Connect stays enabled                                                                                                                           |

Health and `server-info` poll every 15 s for the first minute, then every 60 s
(`app/healthSchedule.ts`, wired in `app/connectRoute.ts`), and send nothing
while the window is hidden or a sign-in is in flight; the rows refresh within
15 s of the window being shown again. The dot and the response-time text share
one cut-off (`lib/presence/latency.ts`: green below 500 ms, amber from it).
Auto-connect, if enabled for the active profile,
drives the login form's `auto-connecting` state.

**Incompatible epoch state (B7-12).** A mismatch is shown in two places, never
as a bare badge:

- The 15 s preflight (`GET /api/v1/server-info`, `api.getServerInfo`; it also
  runs when the health call fails, since a degraded 503 server still answers it)
  only **badges** the row — "Client update needed" / "Server update needed". The
  badge is **advisory**: it never disables Connect, and the WebSocket
  `auth_error` (`protocol_epoch_unsupported`) is the authority.
- Selecting the row, or a WS refusal, raises the `IncompatibleNotice`
  (`features/connection/IncompatibleNotice.ts`), which states the requirement in
  the server's own terms — which side updates, with both epoch numbers. It is
  exitable: "Update client" mounts the existing updater (client-older only; an
  older server needs operator guidance, not a client install) and "Choose
  another server" dismisses it and clears the refusal error from the login form,
  leaving the list usable. The notice never
  appears for a background-probe profile the user has not selected.

**Command Deck server browser.** In Command Deck on a desktop (decided when the
page opens), `app/connectRoute.ts` loads `features/connection/deckServerBrowser.ts`
after the page mounts and calls `mountDeckServerBrowser(appEl, signal,
getProfileList)` with the page's scope. It sets `deck-login` on `.connect-page` and lays today's rows
out as table columns (name, address, ping, user, last connected, then the row's
own buttons, always visible), with an Info panel for the selected row (status
with ping, online count, the four compatibility values, and for a saved profile
"Remember password" and "Auto connect") and a status bar ("N of M servers
reachable", where M leaves out rows still checking, and the newest last
connection). The login form is the Connect panel by CSS only
(`styles/app/deck-login.css`); below 801 px wide the page keeps today's narrow
layout. `ServerPanel` writes `data-profile-id` on each saved row, and each
health and compatibility report as raw data attributes (`data-health`,
`data-ping`, `data-online`, `data-compat`), so results that arrived before the
module loaded show at once. The browser looks each saved row's profile up by
that id (the placeholder row, which has none, by its place and host) and
copies `data-last`, plus `data-remember` and `data-auto` for a saved profile,
from the route's profile list. It redraws when a report or a
re-render changes the list (a `MutationObserver` it owns until the page's scope
ends). All formatting lives in the lazy chunk, so the startup chunk carries
only the raw writes and the gated import.
Selection is today's `.active` row. With none (before a pick, or after a
re-render clears it) the Info panel shows the row for the server in the form,
then the row it last showed, then the first row, and redraws only when the
shown row's data changes. If the
module fails to load, nothing mounts and today's page stays. Classic, phones
and the web portal (no server list) are unchanged.

### 2.2 Login form — state machine

The form is an explicit FSM: `idle | loading | totp | connecting | error |
auto-connecting` (the `FormState` type in `features/connection/LoginForm.ts`). This is the model other views should
follow.

| State             | Presentation                                                                                                                      | Exit                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `idle`            | Enabled fields; Login/Register toggle                                                                                             | submit → validate                                                   |
| `loading`         | Submit shows spinner, fields disabled (`updateSubmitButton()` + `updateFormInputsDisabled()` in `LoginForm.ts`)                   | `auth.login` resolves                                               |
| `totp`            | Code overlay (6-digit TOTP or `XXXXX-XXXXX` emergency code), Verify/Cancel                                                        | code → `verifyTotp`                                                 |
| `connecting`      | "Connecting…" while WS handshakes                                                                                                 | ws `connected`, or the pre-auth deadline → `error`                  |
| `auto-connecting` | Dedicated spinner card for saved-profile auto-login                                                                               | any key/click cancels to `idle`, or the pre-auth deadline → `error` |
| `error`           | Shake-animated banner, server message capped 200 chars (the `handleFormSubmit()` catch + `updateErrorBanner()` in `LoginForm.ts`) | user edits → `idle`                                                 |

**Client-side validation before any request** (`validateForm()` in `LoginForm.ts`): host,
username, password required; password ≥ 8; in register mode the invite code is
required when the host's registration mode is `invite` or unknown (see §2.4).
Validation failures never hit the network.

The 2FA box takes either a six-digit authenticator code or an emergency
recovery code (`XXXXX-XXXXX`, case-insensitive, separator optional); the server
routes the one `code` field by shape. A wrong code of either kind keeps the
overlay and the partial token, so the user can retry; the re-entrancy guard
stops a double Enter spending a single-use code twice. A refused credential
(401 from login, verify-totp or recover) is only a form error: those calls skip
the API client's session-expiry sink, as TOTP enrolment's confirm does.

**Account recovery (B7-15b).** "Lost your password or 2FA device? Recover your
account" opens a recovery overlay (`features/connection/RecoverOverlay.ts`,
loaded on first use to keep it out of the startup bundle): username (carried over from the form), a
field for the recovery kit secret or a recovery credential from the server
owner, and a new password (≥ 8). It calls `POST /auth/recover` with the secret
in `kit_secret` (the server tells a kit from an owner credential by shape), and
the returned session is signed in through the same `completeLogin` tail as a
login. A refusal keeps the overlay and shows the server's message; Cancel is disabled while the request is in flight; success or
Cancel wipes the secret and the new password from the inputs.

### 2.3 Login sequence

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant F as LoginForm
    participant API as api.ts (via HTTP TOFU proxy)
    participant WS as ws.ts
    U->>F: enter host + credentials, submit
    F->>F: validate (host/user/pass≥8)
    F->>API: POST /auth/login
    alt requires_2fa
        API-->>F: 200 {partial_token, requires_2fa}
        F->>U: show TOTP overlay
        U->>F: 6-digit code or emergency recovery code
        F->>API: POST /auth/verify-totp (Bearer partial_token)
        API-->>F: 200 {token, user}
    else banned
        API-->>F: 403 "account suspended"
        F->>U: error banner (stay on form)
    else success
        API-->>F: 200 {token, user}
    end
    F->>WS: connect(wss://host/api/v1/ws) with token
    WS->>WS: auth handshake → auth_ok → ready
    WS-->>U: connected overlay → Main
```

**Auth branches → reaction** (server `auth_handler.go`):

| Server result                       | Target reaction                                                                                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200 {token, user}`                 | Proceed to WS connect                                                                                                                                      |
| `200 {partial_token, requires_2fa}` | TOTP overlay; on cancel, clear the partial token (already cleared: the `onTotpSubmit` handler's `finally` in `main.ts` resets `pendingTotpPartialToken`)   |
| `403` banned/suspended              | Error banner with the server message; remain on the form                                                                                                   |
| `403` require-2FA-but-none-set      | Error banner directing the user to set up 2FA on the web panel                                                                                             |
| `400` invalid input                 | Inline field error                                                                                                                                         |
| `429` rate-limited                  | "Too many attempts — wait a moment." Keep entered username; re-enable after cooldown                                                                       |
| `429 AUTH_BUSY` on login            | Stay `loading` with a "Server busy, retrying…" line and Cancel; retry after `Retry-After` (at least 15 s, plus jitter) for up to 70 s, then show the error |

### 2.4 Register-by-invite

Same form; register mode adapts to the host's `registration_mode`, read from the
per-host `server-info` snapshot the 15 s preflight keeps (`serverInfoByHost` in
`main.ts`, re-derived on host edit, mode toggle, invite link, and each probe; a typed host
with no health row is probed once, debounced 500 ms, when register mode is
entered or the host settles):

| Mode                     | Register affordances                                                      |
| ------------------------ | ------------------------------------------------------------------------- |
| `invite`                 | Invite field shown and required                                           |
| `open`                   | No invite field; submits without a code                                   |
| `approval`               | No invite field; pending-approval notice shown before submit              |
| `closed`                 | Notice states registration is closed; submit disabled                     |
| unknown (no/failed read) | Treated as `invite` — registration is never widened on an unreadable mode |

Unless the mode is `closed`, the register notice also carries the server's
default message-retention window from the same snapshot (`retentionNotice()`
in `lib/types.ts`); nothing is shown when the server does not report one.

The client mode is advisory; the server enforces its own. `POST /auth/register`
returns a token directly → straight to WS connect (no separate login
round-trip); an `approval` server's `pending_approval` response remains the
authoritative post-submit state. Closed registration / require-2FA policy →
`403` shown as an error banner.

> **Note — first-run owner setup is not in this client.** `POST /admin/api/setup`
> is server-web-panel only; the Tauri client has no owner-setup UI
> (`admin/setup_handler.go`). If the target is to support standing up a server
> from the desktop app, that is a **new flow** (detect `GET /admin/api/setup/status`
> = no users → offer an owner-creation form) — currently out of scope, flagged
> here so the omission is a decision.

### 2.5 QR code sign-in

The phone always scans and a computer only shows a code. The button under
Sign In reads "Scan QR code" on the Android app and "Sign in with a QR code"
everywhere else (`login-form/loginFormDom.ts`). Both open a panel in place of
the form, loaded on first use (`features/device-sign-in/`), and "Use a password
instead" or Cancel brings the form back with what was typed.

| Side                          | Module                                  | Steps                                                                                                                                                                          |
| ----------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Computer, signed out          | `signInCodePanel.ts`                    | `POST /auth/device-code` → code (a new one each time it runs out) → the number, once a phone scanned it → signed in                                                            |
| Phone, signed out             | `scanDialog.ts`, `phoneSignInPanel.ts`  | camera → `POST /auth/device-code/claim` → "Sign in as …?" → the number → signed in. The host comes from the code                                                               |
| Signed-in device, new phone   | `addPhoneDialog.ts` (Settings, Account) | password → `POST /users/me/device-codes` → code → type the number → approved. The code is covered while the app is in the background or streamer mode is on                    |
| Signed-in phone, new computer | `approveComputerDialog.ts`              | camera → `POST /users/me/device-codes/scan` → account, device and address → type the number → approved. A computer on another network than the phone gets the stronger warning |

The signed-out side waits with a long poll (`POST /auth/device-code/poll`,
`watchSignIn` in `signInCode.ts`) and finishes through the same `completeLogin`
tail as a password login. Closing a panel or dialog aborts its scope: the
camera stops, the poll ends, and a signed-in side cancels its request. A server
without `qr_sign_in` in `server-info` gets a plain "not supported yet".

A scanned code that names the server's certificate is compared with the
first-use event of §5: `lib/net/scannedCert.ts` holds it only while the phone's
panel is open.

---

## 3. The connected handshake

```mermaid
sequenceDiagram
    autonumber
    participant WS as ws.ts
    participant OVL as ConnectedOverlay
    participant ST as stores
    WS->>WS: ws-state "open" → send auth{token,last_seq}
    WS->>WS: auth_ok → state=connected, start heartbeat(30s)
    WS-->>OVL: onStateChange("connected") → show overlay
    WS->>ST: ready → setChannels/roles/members/voice/dm
    ST-->>OVL: ready handled → markReady()
    OVL->>OVL: onReady → router.navigate("main")
```

**Target rule:** the ready overlay is the _only_ full-screen blocker in the app.
It exists specifically so Main never renders mid-populate. Everything else
(message load, member load) uses in-region loading, not a global block.

---

## 4. Reconnect UX

The WS client auto-reconnects with exponential backoff (base 1 s, cap 30 s, equal
jitter; the `DEFAULT_MAX_RECONNECT_DELAY` constant in `lib/ws.ts`), preserving `last_seq` for replay. While it waits
out a backoff, the network coming back (`online`) or the window becoming visible cancels the wait and dials at once
(at most once per 2 s, `WAKE_KICK_FLOOR_MS`). That dial takes the timer's own path, so the wake check below still
applies, and it never fires after `disconnect()`, `auth_error` or a certificate-mismatch latch. After a `server_restart`, the first redial instead waits `delay_seconds` plus this client's random offset in
`reconnect_spread_ms`, and no wake signal cuts that wait short; a `SERVER_BUSY` refusal is redialled no sooner than
its `retry_after_ms` (P5-S04, [protocol.md](../../protocol.md#fresh-connect-admission-server_busy)). The **first**
authentication is additionally bounded by a 20 s deadline (`PREAUTH_CONNECT_TIMEOUT_MS`): a login or stored-token
auto-login that never reaches `auth_ok` returns to the form with "Couldn't reach this server — it may be offline"
rather than retrying forever behind the connecting overlay; a dial that failed on the certificate (a refused TOFU
pin or a failed TLS handshake) instead names it — "The server's certificate couldn't be verified." — from the
distinct `TLS_CERT_UNVERIFIED` code the proxy reports (see the error matrix in [README.md](README.md)). A `SERVER_BUSY` refusal is the server answering, so it
restarts that deadline, up to 70 s after the first attempt (`PREAUTH_BUSY_CAP_MS`). A stored-token resume (auto-login or a quick switch
back) that times out also shows "Waiting for <server>… Cancel" above the form and keeps probing the server's health
(5 s, doubling to 30 s); when it answers, the stored token is resumed once, and if that resume also
times out the form keeps the offline message rather than waiting again. Cancel, typing into the host, username or password
field, picking another server, a manual login, leaving the page or deleting that server's last saved profile ends the wait (`waitForServer` in `main.ts`). Once a session is live the deadline is
cleared, so an outage keeps the in-place reconnect. The user-facing contract:

```mermaid
stateDiagram-v2
    Connected --> Reconnecting: socket closed (unintentional)
    Connected --> Reconnecting: silence deadline (see protocol.md)
    Reconnecting --> Reconnecting: backoff retry (1,2,4,…,30s)
    Reconnecting --> Resyncing: socket open → auth{last_seq}
    Resyncing --> Connected: replay (dedup) or full ready
    Reconnecting --> Connect: auth_error (fatal) → transient-error
    Connected --> SignedInElsewhere: SESSION_REPLACED (no reconnect)
    SignedInElsewhere --> Reconnecting: Use here
    Reconnecting --> SignedInElsewhere: ANOTHER_DEVICE_ACTIVE on a wake dial (no reconnect)
    Connected --> Restarting: server_restart{delay}
    Restarting --> Reconnecting: server drops us
```

| Phase                          | Target reaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reconnecting`                 | `ServerBanner.showReconnecting()` (already `applyConnectionStatus()`, `features/server-rail/ServerBanner.ts`, invoked from MainPage's connectionStatus subscription); **live-only controls disable** via connection status (§3 of README); drafted input preserved                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| replay resync                  | Silent when the ring buffer covers `last_seq`; replayed frames increment unread counts like live ones — the burst is exactly the messages missed while away (`handleChatMessage`, `features/messaging/wsHandlers.ts`). There is no replay-dedup block in `handleMessage()` and no unread suppression during replay: the local replay classifier (`isReplayFrame`, `features/messaging/wsHandlers.ts`) gates only the desktop notification/sound/taskbar flash and the `@here` mention badge                                                                                                                                                                                                                                             |
| full resync                    | If `last_seq` predates buffer coverage, server replays from the events table or forces a full `ready` — no user action. Loaded messages stay on screen: the open channel refetches its latest page (or, when scrolled back into a detached window, the page around the top visible message) and splices it in, keeping the reading position; other channels refetch on the next visit. Loaded rows older than the refetched page can keep an edit, delete or reaction missed while offline until that channel is next revisited. If the refetch fails, the kept rows are detached, so no live message lands across the gap, and Jump to Present reloads the latest page (`applyReadyMessageResync`, `features/messaging/wsHandlers.ts`) |
| `server_restart`               | `ServerBanner.showRestart(delay_seconds)` with a live countdown (`showRestart()`, `features/server-rail/ServerBanner.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| fatal (`auth_error`)           | `intentionalClose`, transient-error store → connect page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| displaced (`SESSION_REPLACED`) | No reconnect; stay signed in with the "Signed in elsewhere" banner and its "Use here" action ([settings-and-admin.md](settings-and-admin.md) §2.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| woke from a suspend            | The client marks a dial made on its own after a wall-clock gap over `WAKE_GAP_MS` (90 s, `lib/ws.ts`) as a wake (`auth.wake = true`); the server accepts it like any dial: devices of one account coexist (one connection per device session), so a woken laptop never displaces the desktop or its call. Only an older server refuses it with `ANOTHER_DEVICE_ACTIVE` while a different session holds the connection, and the same "Signed in elsewhere"/"Use here" prompt appears                                                                                                                                                                                                                                                     |

**Target rule:** reconnection is invisible on the happy path and honest on the
sad path. The user should never wonder whether the app is live — the banner and
the disabled live-controls answer it. This is where consolidating connection
status onto `ui.store` (README §3) pays off: the composer, voice controls, and
presence picker all disable _reactively_ while reconnecting, instead of accepting
a click and failing.

---

## 5. Cert trust (TOFU) prompts

The Rust proxies validate the server cert against the per-host pin store and
emit `cert-tofu` events. **Deciding never writes a pin** (`tofu.rs`): an
unknown host's first connection is _rejected_ until the user confirms the
fingerprint, so no credential is ever sent to an unconfirmed host. The HTTP
proxy usually sees the host first (the connect page's health check precedes
login and WS). One change never reaches the UI: when the pinned and the new
leaf are both publicly valid for the host's domain (a routine public-CA
renewal), the proxy re-pins it itself and reports `trusted`
([trust-model.md](../../trust-model.md)).

| Event       | Target reaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Current                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first_use` | **Blocking trust modal** (`createCertFirstUseModal`) showing host + fingerprint; **Accept** stores the pin (`accept_cert_fingerprint`, which first asks a native OS confirmation naming host and fingerprint), re-runs the connect-page health check and resumes a pending connect; **Cancel** leaves the host untrusted (health stays "unreachable"). A scanned sign-in code that names this certificate skips the modal, not the native confirmation; one that names another refuses the host | Implemented in the `ws.onCertFirstUse(...)` handler in `main.ts`; shares a `certModalActive` guard with the mismatch modal so the two never stack |
| `trusted`   | No UI (silent, expected)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                 |
| `mismatch`  | **Blocking** `CertMismatchModal`: explain the fingerprint changed; **Accept** re-pins (`accept_cert_fingerprint`, behind the same native confirmation) + reconnects; **Reject** disconnects, `clearAuth()`, → connect page                                                                                                                                                                                                                                                                      | Implemented in the `ws.onCertMismatch(...)` handler in `main.ts`; reconnect blocked until resolved (`certMismatchBlock`)                          |

```mermaid
sequenceDiagram
    autonumber
    participant P as Rust proxy
    participant M as main.ts
    participant U as User
    P-->>M: cert-tofu {status: mismatch, fingerprint}
    M->>M: certMismatchBlock = true (reconnect halted)
    M->>U: CertMismatchModal (blocking)
    alt Accept
        U->>M: Accept
        M->>P: accept_cert_fingerprint(host, fp)
        M->>M: clear block → reconnect
    else Reject
        U->>M: Reject
        M->>M: disconnect + clearAuth → connect page
    end
```

**Target rule:** a cert mismatch is the one moment the client must _stop and ask_
— never auto-accept, never silently reconnect. The public-CA renewal above is
not a mismatch. This is correct today; the spec locks it.

---

## 6. Logout & session lifecycle

| Trigger      | Target behavior                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User logout  | best-effort `POST /auth/logout` (fire-and-forget) → `clearAuth()` → leave voice, disconnect WS, delete stored credential for the host, → connect page                                                                                                                                                              |
| Quick switch | `clearAuth("server_switch")` from the server overlay (switch or Add server) → leave voice, disconnect WS, **keep** the host's stored credential and server session, → connect page; a switch target resumes from its stored token, only if its profile remembers its sign-in and no manual login has started since |
| 401 anywhere | Same as logout, with "Your session expired — sign in again."                                                                                                                                                                                                                                                       |
| WS `BANNED`  | Transient-error → connect page, no reconnect                                                                                                                                                                                                                                                                       |
| Cert reject  | Disconnect → connect page                                                                                                                                                                                                                                                                                          |

> **✓ Resolved 2026-07-20 — server session revoked on logout.** User-initiated
> logout now calls `api.logout()` (`POST /auth/logout`) via the `logout()` helper
> (`src/features/connection/logout.ts`), wired into the settings Log Out button
> (`MainPage.ts` → `logout(api)`). The revocation is strictly best-effort:
> fire-and-forget with its rejection swallowed and the request aborted after 10 s, so a slow/offline/rejecting
> server never blocks or delays the local teardown — `clearAuth()` always runs
> synchronously. The credential is still deleted locally (`main.ts`), and the
> server token is now invalidated too.

---

## Source of truth

`src/main.ts`, `src/app/connectRoute.ts`, `src/app/healthSchedule.ts`,
`src/app/session.ts`, `src/lib/presence/latency.ts`, `src/pages/ConnectPage.ts`,
`src/features/connection/LoginForm.ts`, `src/features/device-sign-in/`,
`src/lib/ws.ts`, `src/lib/api.ts`,
`src/lib/net/httpProxy.ts`, `src/features/connection/ConnectedOverlay.ts`,
`src/features/server-rail/ServerBanner.ts`, `src/features/connection/CertMismatchModal.ts`,
`src-tauri/src/ws_proxy.rs`, `src-tauri/src/http_proxy.rs`;
server `Server/api/auth_handler.go`, `Server/api/totp_handler.go`,
`Server/api/device_code_handler.go`.
