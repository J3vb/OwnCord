# Credential storage

Where the app keeps your saved sign-in, your voice key and unsent messages.

## For users

- **Your saved sign-ins and voice key** are kept in the system keychain:
  Windows Credential Manager, the keyring on Linux, or the Android Keystore on
  a phone. If there is no working keychain, the app uses an encrypted file
  instead.
- **Your password never reaches the app's web page.** Only the Rust side of
  the app reads it, to sign you in.
- **Unsent messages** are kept the same way, per server and per account, so
  they survive a crash.

**Lost your saved sign-in or got a "key changed" notice for yourself?** Look
in the app's log (tray icon → **Open Log Folder**) for a line starting with
`credential store:`. Anything other than `OS keyring, persists until deleted`
names the problem. On Windows you can check the stored entries with:

```bat
cmdkey /list | findstr /i owncord
```

The Credential Manager window hides these entries, so it looks empty even when
everything is fine.

On Linux, the `credential store:` line says whether the app uses your OS
keyring or the fallback file. A warning that an account `is stored in the
encrypted fallback file` also means the keyring is not being used. Check that
a keyring app is running and unlocked (GNOME Keyring, KWallet or KeePassXC).
To list what the keyring holds, install `libsecret-tools` (`libsecret` on
Fedora and Arch) and run:

```bash
secret-tool search --all service com.owncord.client
```

## Technical detail

The rest of this page is for contributors changing the secret store.

The client saves these secrets through a verified secret store, under the
service name `com.owncord.client`. It tries the OS credential store first.
If a write fails or cannot be read back, it uses the encrypted fallback
described below.

A read answers "nothing stored" only when neither store holds the secret. A
read error from the OS store is passed on, so a locked keychain is never taken
for a first sign-in, with one exception: on Linux, when there is no session
bus, or nobody owns the Secret Service's name and no provider could be started
for it (checked on the bus, after a one-second wait the first time in a run,
for a provider still starting from autostart), the OS store can hold nothing.
Then an empty fallback means "nothing stored" and the first write creates the
fallback copy. A provider whose start fails is an error, as before. That
exception ends once a provider has returned or kept a secret for this install:
the client then writes an empty `os-keyring-seen` file to its app data dir,
and from then on a missing Secret Service is a read error. A provider that the
bus cannot start, such as KeePassXC while it is closed, would otherwise read
as "nothing stored", and the client would create a new identity key while the
old one sat in the closed store. If you removed your last provider for good,
quit OwnCord and delete `~/.local/share/com.owncord.client/os-keyring-seen`
to go back to the fallback-only behaviour; deleting it while OwnCord runs
does nothing until the next start.

When the OS store refuses access (an unlock prompt was cancelled, a wallet is
closed), the client stops asking it for pending-message text for the rest of
the run, since those are saved on every send: they go to the fallback file
alone until a keyring read or write succeeds again; a queue that empties in
that time is kept there as an empty queue rather than removed from the
keyring. A pending-message queue's fallback copy is read before the
keyring's, because a successful keyring write removes the fallback copy, so
one that exists is the newest.

When the OS store refuses to remove its copy of a sign-in or identity key (on
a delete, or after a write it refused), that older copy would come back on a
later run. The fallback file then records the account's current state instead:
a removal, or the newer value marked as newer. A read takes such an entry
before the keyring and never returns the keyring's older copy while it exists;
a fallback entry that cannot be read is then an error. The first call the
keyring answers in a run removes its older copy of every marked account, read
again or not; a removal then leaves nothing behind, and a newer value stays as
an ordinary fallback copy. A write the keyring keeps replaces the entry. A
delete whose removal was only recorded still reports an error, since the
keyring copy remains: the app says the sign-in is still stored and tries the
removal again from the connect page.

A fallback entry that cannot be decrypted or decoded is an error, never
"nothing stored", so an identity key is never replaced because its copy could
not be read. That happens when `credential_fallback.key` was lost or the
Windows entry came from another user or machine. To start over for one
server, quit the app and remove that account's entry from
`credential_fallback.json`; the app then creates a new identity key, which
peers see as a changed key.

| Secret                          | Account name                      | Contents                                             |
| ------------------------------- | --------------------------------- | ---------------------------------------------------- |
| Login credential                | `{host}`                          | JSON `{"username","token","password"}`               |
| Voice-E2EE identity private key | `identity:{userId}@{host}`        | base64 JWK (P-256 private key)                       |
| Pending message text            | `pending-messages:{owner_digest}` | JSON array of text drafts and stable send identities |

`save_credential` and `delete_credential` take `{host}` only when it is a
server address: a name or IPv4 address with an optional port, a bracketed IPv6
address with an optional port, or a bare IPv6 address. A name that starts with
`identity:` or `pending-messages:` is refused, so a login is never written or
deleted under another entry's name.

For pending messages, `owner_digest` is the lowercase hexadecimal SHA-256 digest
of JSON `[host, userId]`. So each queue belongs to one full host (port
included) and one signed-in user. Different accounts or server ports never
share drafts. Saving, loading and deleting the queue use the same lock, write
check and encrypted fallback as the other secrets. They only reach the host of
the current session, or, while its connection is down, a host whose login was
verified during this app run.

## The stored token reaches JavaScript only to sign in

The session token is what auto-login and a server switch resume with, so the
page needs it, but only at that moment:

- `CredentialData.token` is `#[serde(skip)]`, so `load_credential` (the
  connect-page prefill) cannot return it. The prefill gets the username and
  `has_password`.
- `resume_saved_session` is the one command that returns it. For the active
  host, a host whose login was verified during this app run, or any saved host
  before the first verified login of the run, it returns the token as stored.
- For any other saved host (the first switch to a second server), Rust first
  sends `GET /api/v1/auth/me` with the token to that host's own server, over
  the loopback `http_proxy` tunnel and its TOFU certificate pin. A `200`
  returns the token to the page. A `401` or `403` returns `sign_in_needed`
  without it, and the page shows the sign-in form. When the tunnel refuses the
  server's certificate (first use, or a changed one) the command returns
  `certificate_unverified`: the certificate prompt is up, and accepting it
  runs the resume again. No answer, or any other one, is an error: the page
  says the server cannot be reached and waits for it.
- While another host's session is active the command returns `refused` and
  hands nothing over. A switch that asks before the old session has closed
  asks once more a moment later.

## The stored password never crosses IPC back to JavaScript

The saved login holds a password only when the user ticked "Remember
password". That password stays inside the Rust backend:

- `CredentialData.password` is `#[serde(skip)]`, so `load_credential` cannot
  return it to JavaScript. The frontend receives `has_password` instead and
  fills the password box with a placeholder, which is what the checkbox
  promises the user.
- Submitting that placeholder calls `login_with_saved_password`, which reads
  the password from the credential store and performs the login itself, over
  the same loopback `http_proxy` tunnel (and therefore the same TOFU
  certificate pin) a webview request would use. It returns the server's raw
  status and body without interpreting either, so the 2FA challenge and every
  error shape are handled by the one existing copy of the login contract on
  the frontend.
- The login form branches on internal state, not the text in the field, to
  decide whether to submit the saved password. Any edit — typing, paste,
  drag-and-drop — clears that internal flag outright via `beforeinput`,
  before the edit lands, so it can never mix with typed characters; a
  password manager that replaces the value without firing `beforeinput` is
  still caught by a backstop `input` listener. Caret movement alone does not
  clear it, and no edit can be silently ignored. The placeholder text itself
  can still re-enter the field as literal characters — reveal the field,
  copy the bullets, paste them back — with nothing left marking it as
  anything but ordinary text. `validateForm()` refuses that exact string
  unconditionally, but **only in register mode**, where it would otherwise
  become a new account's password — a fixed, publicly known constant. Login
  mode does not check it: the check is stateless (it does not depend on
  whether this form ever showed a saved password), and a login submission of
  the literal placeholder is not special-cased — it simply fails
  authentication like any other wrong password, so an account whose real
  password happens to be those bullets is never locked out.
- `save_credential` distinguishes "no password supplied" from "erase the
  password": it preserves whatever is stored unless `clear_password` is set.
  Without that distinction every re-save had to carry the plaintext back
  through IPC just to avoid wiping it — which is why it used to be returned
  at all. A read failure on the preserve path aborts the save rather than
  rewriting the blob without a password it could not read.
- "Auto connect" (stay signed in) and "Remember password" are separate. With
  Auto connect ticked and Remember password unticked, an interactive login
  keeps only the session token and erases any stored password
  (`clear_password`). Moving Auto connect off such a profile deletes the
  credential when no profile on that host still has either box ticked.
- Declining both on an interactive login **deletes** the stored
  credential rather than leaving an earlier one in place, so a password saved
  under a previous opt-in does not outlive the opt-out. The delete is
  unconditional for the host: the store holds one credential per host, so
  there is nothing finer to target, and `save_credential` already overwrites
  that one credential without a username check. If two accounts share a host,
  opting out as one removes the credential the other saved — the same
  credential a remembered login by either would have overwritten anyway. The
  username survives in the server profile, so the form still prefills it. The
  auto-login path never deletes: it is replaying a stored credential, not
  expressing a preference.

## Pending message recovery

Durable recovery applies to **native desktop text-only sends** when the server
advertises message deduplication. At most **64 drafts and 128 KiB of serialized
UTF-8 JSON** are retained per server/account queue; the native commands enforce
both limits as well. A draft contains its channel ID, text, creation timestamp
and stable logical message ID. Replies and attachment references remain in
memory and are not included in this recovery queue. Browser builds keep pending
text in memory without writing it to Web Storage.

Eligible text is saved before transmission. After an app restart, recovered
rows require an explicit **Retry** click; they are never sent automatically.
Retries retain the original logical message ID while using a new transport
correlation ID. A recovered send cannot be retried against a server that no
longer advertises deduplication. If persistence fails, the client reports that
the message cannot be recovered after restart; normal in-memory sending still
works.

The logical retry window is **24 hours**. Expired entries are pruned when the
account's queue is activated or a draft is added. There is no timer that deletes
encrypted drafts for inactive accounts at the expiry instant: a queue for an
account that is never reopened can remain on disk until explicitly cleared.
Expiration prevents another retry with that logical ID.

| Event                                                    | Pending text lifecycle                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Server ACK or matching own-message echo                  | Remove the confirmed draft from recovery storage.                                    |
| User discards a failed/recovered draft                   | Remove that draft from recovery storage.                                             |
| User logout or invalidated authentication                | Clear the current account's queue.                                                   |
| Quick server switch                                      | Retain the previous account's encrypted queue; it is not exposed in the new session. |
| App shutdown, server shutdown or protocol-update handoff | Retain encrypted drafts for recovery on the next login.                              |

Loads, writes and deletion are serialized across session changes so a late
write cannot restore a queue after a completed logout deletion. Cleanup failures
are logged; they do not constitute successful deletion.

## Voice identity continuity

The identity key is the long-term key peers pin under trust-on-first-use. Its
public half is published to the server (`users.identity_public_key`) and its
private half signs the ephemeral-key announce in a voice session. **If the key
is not the same one across a reconnect, the published key is not the key that
signed, and peers correctly reject the announce** — voice E2EE key exchange then
times out and the client log shows:

```text
E2EE: peer announce signature invalid — rejecting (MITM?)
```

That rejection is the fail-closed behaviour working as intended. The bug in that
scenario is always on the storage side, never the verification side.

## Root cause of the 2026-07 identity-key regression

The client depended on `keyring = "3"` with no feature list.

**The `keyring` crate declares no `default` feature.** Each platform arm in its
`lib.rs` selects a backend only when that platform's feature is enabled, and
otherwise falls through to the mock store:

```rust
#[cfg(all(target_os = "windows", not(feature = "windows-native")))]
pub use mock as default;
#[cfg(all(target_os = "macos",   not(feature = "apple-native")))]
pub use mock as default;
// ...and the equivalent Linux arm for the secret-service / keyutils features
```

So the shipped client used the **mock credential store on Windows, macOS and
Linux alike**. The mock is documented as "platform-independent, provides no
persistence… there is no persistence other than in the entry itself", and its
builder returns a fresh `MockCredential` for every `Entry::new`. Because each
command built its own `Entry`, the sequence was:

```text
save_identity_key -> Entry::new(..) -> set_password -> Ok(())    // Entry dropped here
load_identity_key -> Entry::new(..) -> get_password -> NoEntry   // brand-new empty cell
```

This reproduces every reported symptom exactly:

- The save returns `Ok`, so no "Failed to save identity key" line is ever logged.
- The very next read **in the same process** returns nothing.
- `NoEntry` is mapped to `Ok(None)`, so the read logs nothing either.
- Windows Credential Manager and `cmdkey /list` show no `com.owncord.client`
  entries **on any machine**, including ones where the client otherwise behaves
  — because nothing was ever written to Credential Manager.

Whether a given user visibly regenerates their key therefore depends on process
lifetime and on the publish step being idempotent, not on their machine. It is
not a Windows policy fault, a roaming-profile fault, or a target-name fault.

### The fix

The 2026-07 fix named the keyring 3 backend features explicitly. Since keyring
4 the platform stores are separate crates behind `keyring-core`, and the client
names one per target in `src-tauri/Cargo.toml` (`os_store` in
`secret_store.rs`):

```toml
keyring-core = "1"
# [target.'cfg(windows)']
windows-native-keyring-store = { version = "1", default-features = false }      # Credential Manager
# [target.'cfg(target_os = "macos")']
apple-native-keyring-store = { version = "1", features = ["keychain"] }          # Keychain
# [target.'cfg(target_os = "linux")']
dbus-secret-service-keyring-store = { version = "1", features = ["crypto-rust"] } # Secret Service
```

No mock store can be picked by accident any more: a desktop target without a
store crate fails to compile. The stores use the same names keyring 3 wrote
(Windows target `{account}.{service}`, the Keychain's service/account pair, the
Secret Service's `service` and `username` attributes), so saved logins and
identity keys carry over. The Secret Service store links libdbus, so Linux
builds need `libdbus-1-dev`.

Two guards keep this from regressing silently:

- `secret_store::tests::compiled_keyring_backend_is_persistent` fails the build
  if the compiled store is not disk-persistent. It needs no live keychain and
  runs in CI.
- Every write is read back before `save_*` returns (see below).

## Verifying the credential store on a machine

### From the client

The client logs its compiled backend at startup, to the rotating log file in the
OS app-log dir:

```text
credential store: OS keyring, persists until deleted (on disk)
```

Anything else is an error line naming the problem. On Linux the startup line
reads `credential store: OS keyring (Secret Service), persists until deleted
(on disk); the store in use is logged at first use`, because whether a Secret
Service answers is known only when it is first asked. Each time the answer
changes in a run, one more line names it: `credential store: OS keyring in
use`, `credential store: no OS keyring on this desktop (...)` (info, secrets
are kept in the encrypted fallback file), or `credential store: OS keyring not
answering (...)` (warning). These come from the first read or write on every
desktop OS.

### From Windows directly

Use `cmdkey`, **not** the Credential Manager control panel — the control panel
filters out generic credentials written by applications, so it shows nothing
even on a perfectly healthy machine.

`keyring` composes the Windows target name as `{account}.{service}`. So the
identity key of user 7 on `test.example` is stored as:

```text
identity:7@test.example.com.owncord.client
```

(Installs from before the key was scoped per user used the older
`identity:{host}` account, for example `identity:test.example.com.owncord.client`.
The client migrates it to the scoped account on first load.)

Note the order: account first, service second. To check for a real entry:

```bat
cmdkey /list | findstr /i owncord
```

A hand-rolled `cmdkey /generic:... ` round-trip is a **weak** test and can pass
while the client still fails, for two reasons:

- `cmdkey /generic:` writes with `CRED_PERSIST_LOCAL_MACHINE`, whereas `keyring`
  hardcodes `CRED_PERSIST_ENTERPRISE` (`windows.rs`, `save_credential`). Only
  the latter is subject to roaming-credential policy.
- It exercises a target name the client never uses unless you spell it in the
  `{account}.{service}` order above.

If you do want the exact repro:

```bat
cmdkey /generic:identity:7@test.example.com.owncord.client /user:x /pass:y
cmdkey /list | findstr /i owncord
```

## Environment causes that remain possible

These were not the cause of the 2026-07 regression, but they can genuinely stop
Windows persisting credentials, and the client now detects and reports them
instead of silently regenerating keys.

| Cause                                                                                          | Check                                                                       | Fix                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Credential Manager service stopped                                                             | `sc query VaultSvc`                                                         | `sc config VaultSvc start= auto && sc start VaultSvc`                                                                                                                                                                                                                       |
| "Network access: Do not allow storage of passwords and credentials for network authentication" | `reg query HKLM\SYSTEM\CurrentControlSet\Control\Lsa /v DisableDomainCreds` | Set the policy to _Disabled_ (`secpol.msc` → Local Policies → Security Options), i.e. `DisableDomainCreds = 0`. Note this blocks _domain_ credentials and makes writes fail with `ERROR_NO_SUCH_LOGON_SESSION`, which the client surfaces as an error rather than silently. |
| No roaming profile, with `CRED_PERSIST_ENTERPRISE`                                             | —                                                                           | Documented Windows behaviour: the credential simply persists locally instead of roaming. Harmless.                                                                                                                                                                          |
| App running as a different user than the vault being inspected                                 | `whoami` in the app's context vs. the one running `cmdkey`                  | Credentials are per-user; compare like for like.                                                                                                                                                                                                                            |

Blob size was not a plausible cause of the identity-key regression:
`CRED_MAX_CREDENTIAL_BLOB_SIZE` is 2560
bytes and `keyring` stores the secret as UTF-16, so the ceiling is ~1280
characters. The identity blob is a ~256-character base64 JWK (~512 bytes), and
an oversized secret would be rejected up front with a `TooLong` error, not
silently dropped.

Pending-message arrays can legitimately exceed this per-entry limit even on a
healthy Windows machine. Those rejected writes use the verified encrypted
fallback; the queue's 128 KiB application limit is not a claim that the OS
keyring accepts entries of that size.

## Write verification and the fallback store

`secret_store::set` reads every write back and compares it before reporting
success. A store that accepts a write and does not return it is the one failure
a `Result` cannot express, and it is exactly what caused this incident.

When a write is rejected or that check fails, the secret is sealed and parked in
`credential_fallback.json` in the app data dir:

- **Windows**: DPAPI (`CryptProtectData`, user-scoped,
  `CRYPTPROTECT_UI_FORBIDDEN`). The encryption key is held by the OS.
- **macOS / Linux**: ChaCha20-Poly1305 under a per-install random key stored in
  `credential_fallback.key` beside it (owner-only, 0600). There is no OS-held
  key available on these platforms when the OS secret store is itself the thing
  that failed, so this is honest damage control rather than a vault: same-user
  malware that can read both files has the secrets, exactly as it could invoke
  DPAPI on Windows. What it guarantees is that secrets at rest are never
  plaintext, that a copied `credential_fallback.json` is useless without the key
  file next to it, and that the common no-Secret-Service Linux desktop (no
  gnome-keyring / KWallet, e.g. a bare window manager) can still persist
  credentials, voice-E2EE identity keys and pending message text. Previously those
  machines had nowhere to save, so logins and identity keys silently vanished
  on every restart.

In both cases the account name is mixed in (DPAPI entropy / AEAD associated
data), so a blob cannot be moved between entries and still decrypt. The
fallback:

- engages **only** after a write is rejected or fails round-trip verification — never as
  the default;
- is cleared automatically as soon as the OS credential store works again, so a
  repaired machine returns to the real store with no migration step.

## Android

Android has no `keyring` backend, so the crate is not built there and
`secret_store` puts the Android Keystore first (`android_secrets.rs`, calling
`SecretsPlugin.kt`). One AES-256 key lives in the Keystore under the alias
`owncord-secrets` (hardware-backed where the phone has it, no user
authentication). Each value is sealed with AES-GCM under it, with the same
associated data as the fallback file (`com.owncord.client`, a `\u0001`, the
account name), and saved in the app-private preferences file
`owncord_secrets`. The same write check applies: a value that does not read
back goes to the encrypted fallback file, and the Keystore wins again once it
round-trips. A stored value whose key is gone is an error, never "nothing
stored". The log line reads `credential store: Android Keystore`.

A key the Keystore lost (an OEM or Keystore reset), or a newer key made after
that, can never open the values sealed before. `SecretsPlugin` refuses those
reads with `secret key missing` or `secret key mismatch`, and only those
become an error starting `Android Keystore key lost:`. `secret key mismatch` is
any value that fails its AES-GCM check, so it also covers a value that was
damaged in the preferences file or copied under another account's name: GCM
cannot tell those from a replaced key. Each of them can never be opened, so
the handling below loses nothing that was still readable, but the error does
not prove the key store itself was reset. "Missing" is reported
only when the Keystore proves there is no such key (Android 12 and later); a
Keystore that fails or cannot tell gives an ordinary read error, and no new key
is made while sealed values are stored
(`secret_store::is_permanent_key_loss`). With that error, and no other, the
saved sign-in reads as "sign in again" (`resume_saved_session` answers
`sign_in_unreadable`, so the page says the saved sign-in could not be read and
keeps the server's push registrations, unlike a session the server refused)
and the new sign-in is saved over it, saved pending messages read as none
saved and the unreadable entry is deleted, and the voice identity key is made
again (with a notice; peers see a changed key). Any other read failure still fails closed. Keystore values are not in
cloud backup or device transfer (`data_extraction_rules.xml`), so a restore
to a new phone starts empty instead.

The first store call of each run moves what `credential_fallback.json` still
holds into the Keystore: an entry leaves the file only after its Keystore copy
reads back byte for byte, and an entry the Keystore already holds is dropped
from the file (reads prefer the Keystore copy). Whatever fails stays in the
file and is tried again next run. Once the file is empty, and no copy of an
unreadable file was saved aside, `credential_fallback.key` is deleted.

None of this weakens the fail-closed E2EE posture: a peer whose announce
signature does not verify is still rejected. The fallback only affects whether
_our own_ key survives a restart.
