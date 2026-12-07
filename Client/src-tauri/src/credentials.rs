use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::secret_store;

mod key_loss;
pub mod session_resume;

/// Data returned from `load_credential`.
///
/// Neither secret is part of the IPC payload. The plaintext password stays
/// inside this process and is used only by `login_with_saved_password`; the
/// frontend learns that one exists through `has_password` and prefills a
/// placeholder. The session token reaches the page only through
/// `resume_saved_session`. See `docs/security-model.md` and
/// `docs/architecture/client.md`, both of which state that plaintext passwords
/// never cross IPC back to JS.
#[derive(Serialize, Clone)]
pub struct CredentialData {
    pub username: String,
    #[serde(skip)]
    pub token: String,
    #[serde(skip)]
    pub password: Option<String>,
    /// Whether a password is stored for this host. Always mirrors
    /// `password.is_some()` — set by `parse_credential_blob`, the only
    /// constructor outside tests.
    pub has_password: bool,
}

impl std::fmt::Debug for CredentialData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CredentialData")
            .field("username", &self.username)
            .field("token", &"[REDACTED]")
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("has_password", &self.has_password)
            .finish()
    }
}

// ---------------------------------------------------------------------------
// Account naming
// ---------------------------------------------------------------------------
//
// Both secrets live in the same credential-store service
// (`secret_store::SERVICE`) and are told apart by their account name. Changing
// either function orphans every credential already stored under the old name,
// so they are pure and covered by tests.

/// Account holding the login credential for `host`.
fn login_account(host: &str) -> String {
    host.to_string()
}

/// Refuse a `host` from the webview that is not a plain server address, so a
/// sign-in is never written or deleted under another entry's name (the
/// identity keys and pending messages share the store).
fn require_server_host(host: &str) -> Result<(), String> {
    owncord_parse::credentials::validate_credential_host(host).map_err(|e| e.to_string())
}

/// Account holding the voice-E2EE identity private key for `host`.
///
/// The `identity:` prefix keeps it distinct from the login credential for the
/// same host; a collision would make one secret overwrite the other.
fn identity_account(host: &str) -> String {
    format!("identity:{host}")
}

fn require_non_empty(value: &str, field: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("{field} must not be empty"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Cross-command serialization
// ---------------------------------------------------------------------------
//
// Every command below is an `async fn` that runs its store operation through
// `run_store_op` on a blocking thread, so keyring/DPAPI I/O and the lock wait
// stay off both Tauri's IPC main thread and the async workers. Before that, Tauri ran all (sync) commands one at a
// time on that thread, so two overlapping invocations were always fully
// serialized in arrival order. Async dispatch lets two overlapping calls
// genuinely run concurrently and interleave their OS credential-store
// operations.
//
// That is reachable, not hypothetical: `identity.ts`'s legacy-key migration
// does a save-then-delete pair for two different accounts, and logging out
// fires a fire-and-forget `delete_credential` for a host whose connect-page
// auto-login can immediately issue `load_credential` for the very same host.
// Nothing upstream awaits the delete before the read can start.
//
// This mutex restores the "only one credential-store operation in flight at
// a time" property that made ordering safe pre-`async`, without giving back
// the perf win: it guards the whole command body (not just the raw OS call),
// so the fallback file's read-modify-write in `secret_store::set_with` is
// still atomic with respect to a concurrent read or delete for the same or a
// different account.
static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());

/// Run `f` with every other credential-store command excluded. Poisoning is
/// recovered from (the guarded value is `()`, so there is nothing to
/// distrust) rather than propagated, so a panic inside one command cannot
/// permanently wedge every credential operation for the rest of the process.
fn with_credential_lock<T>(f: impl FnOnce() -> T) -> T {
    let _guard = crate::sync::lock(&CREDENTIAL_LOCK);
    f()
}

/// Run one whole serialized store operation on a blocking thread.
///
/// The credential lock is taken inside the blocking closure, so the
/// operation keeps the same atomicity as before while keyring/DPAPI waits and
/// lock waits never occupy an async worker.
async fn run_store_op<T: Send + 'static>(
    op: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || with_credential_lock(op))
        .await
        .map_err(|e| {
            log::warn!("[credentials] store task ended early: {e}");
            "credential store task failed".to_string()
        })?
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Decide what password a re-written credential blob should carry.
///
/// Three states, because "no password supplied" and "erase the password" are
/// different intents. Conflating them was a live defect: because an omitted
/// password wiped the stored one, the frontend had to round-trip the plaintext
/// back through IPC on every re-save — which is the only reason it was ever
/// returned to JavaScript at all.
fn resolve_password(
    supplied: Option<&str>,
    clear: bool,
    read_existing: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    match (supplied, clear) {
        // An explicit new password wins, even over a clear request.
        (Some(pw), _) => Ok(Some(pw.to_string())),
        // Explicitly erase.
        (None, true) => Ok(None),
        // Default: carry forward whatever is already stored.
        //
        // The read is lazy and its failure is FATAL. `secret_store::get`
        // deliberately separates "nothing stored" from "the store could not be
        // read", so a caller can tell a broken keychain from a first login;
        // treating an error as "no password" here would rewrite the blob
        // without the password the user asked us to keep - silently destroying
        // it, which is the same class of loss this command exists to prevent.
        (None, false) => read_existing(),
    }
}

/// Save a credential (username + token + optional password) to the system
/// credential store.
///
/// Credential key: service=`com.owncord.client`, account=`host`
/// Secret: JSON `{"username":"...","token":"...","password":"..."}`
///
/// On Windows the secret is protected by DPAPI via Windows Credential Manager.
/// On Linux it is stored in the Secret Service (GNOME Keyring / KWallet).
/// On macOS it is stored in the system Keychain. The write is read back before
/// this returns — see [`crate::secret_store`] for what happens when it does not
/// come back.
#[tauri::command(async)]
pub async fn save_credential(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    username: String,
    token: String,
    password: Option<String>,
    clear_password: Option<bool>,
) -> Result<(), String> {
    // Allowed for the active session host or while no session is active; refuses
    // cross-host credential overwrites while another server's session is live.
    session.ensure_no_other_session(&host)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;
        require_server_host(&host)?;
        require_non_empty(&token, "token")?;
        require_non_empty(&username, "username")?;

        let account = login_account(&host);
        let mut payload = serde_json::json!({
            "username": username,
            "token": token,
        });

        let read_existing =
            || key_loss::existing_password(&account, secret_store::get(&app, &account));

        if let Some(pw) = resolve_password(
            password.as_deref(),
            clear_password.unwrap_or(false),
            read_existing,
        )? {
            payload["password"] = serde_json::Value::String(pw);
        }

        secret_store::set(&app, &account, &payload.to_string())
            .map_err(|e| format!("save_credential failed: {e}"))?;
        Ok(())
    })
    .await
}

/// Load what the connect page prefills for a host: the saved username and
/// whether a password is stored. Neither the token nor the password is
/// returned.
///
/// Returns `None` when no credential exists for the given host.
#[tauri::command(async)]
pub async fn load_credential(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
) -> Result<Option<CredentialData>, String> {
    // Pre-session: the connect page prefills before any ws_connect. Once a
    // session exists, only its host may be read.
    session.ensure_no_other_session(&host)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;

        let account = login_account(&host);
        let read = key_loss::readable_sign_in(&account, secret_store::get(&app, &account));
        let Some(json_str) = read.map_err(|e| format!("load_credential failed: {e}"))? else {
            return Ok(None);
        };

        parse_credential_blob(&json_str).map(Some)
    })
    .await
}

/// Parse the stored credential JSON blob.
///
/// Split out from the command so the blob contract is testable without a
/// credential store.
fn parse_credential_blob(json_str: &str) -> Result<CredentialData, String> {
    let parsed: serde_json::Value = serde_json::from_str(json_str)
        .map_err(|e| format!("credential blob is not valid JSON: {e}"))?;

    let username = parsed
        .get("username")
        .and_then(|v| v.as_str())
        .ok_or("credential blob missing 'username' field")?
        .to_string();
    let token = parsed
        .get("token")
        .and_then(|v| v.as_str())
        .ok_or("credential blob missing 'token' field")?
        .to_string();
    let password = parsed
        .get("password")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    Ok(CredentialData {
        username,
        token,
        has_password: password.is_some(),
        password,
    })
}

/// Delete a credential from the system credential store.
///
/// Deleting a non-existent credential is not treated as an error. It does not
/// touch the session's verified-host set: removing a stored credential must
/// never widen which hosts' tokens a pre-session flow is handed as stored.
#[tauri::command(async)]
pub async fn delete_credential(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
) -> Result<(), String> {
    // Allowed for the active session host or while no session is active; refuses
    // cross-host credential deletion while another server's session is live.
    session.ensure_no_other_session(&host)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;
        require_server_host(&host)?;
        secret_store::delete(&app, &login_account(&host))
            .map_err(|e| format!("delete_credential failed: {e}"))
    })
    .await
}

// ---------------------------------------------------------------------------
// Identity-key commands (F3: voice E2EE TOFU long-term identity keypair)
// ---------------------------------------------------------------------------
//
// Mirrors save/load/delete_credential, but the secret is a single opaque
// key blob (base64 JWK private key) rather than a JSON credential struct,
// and it is stored under account `identity:{host}` to keep it distinct from
// the login credential entry (account `{host}`) in the same service.
//
// `host` here is an opaque scope string, not necessarily a bare host: the
// only caller (`identity.ts`) passes `{userId}@{host}`, so the account
// actually written is `identity:{userId}@{host}`.

/// Save the long-term identity private key for `host`.
///
/// The write is read back before this returns. A machine whose credential store
/// accepts writes without keeping them falls through to the encrypted fallback
/// file (DPAPI on Windows, sealed per-install key elsewhere); if that is also
/// unavailable this returns an error rather than reporting a success that would
/// leave peers rejecting the user's voice announce after a restart.
#[tauri::command(async)]
pub async fn save_identity_key(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    key: String,
) -> Result<(), String> {
    // Never pre-session: this runs from the ready/voice flow, by which point a
    // session is established. Only its host may be written.
    session.ensure_identity_scope(&host, false)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;
        require_non_empty(&key, "key")?;

        secret_store::set(&app, &identity_account(&host), &key)
            .map_err(|e| format!("save_identity_key failed: {e}"))?;
        Ok(())
    })
    .await
}

/// Load the identity private key for `host`.
///
/// Returns `None` when no identity key exists for the given host.
#[tauri::command(async)]
pub async fn load_identity_key(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
) -> Result<Option<String>, String> {
    // Never pre-session, same as save_identity_key.
    session.ensure_identity_scope(&host, false)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;
        secret_store::get(&app, &identity_account(&host))
            .map_err(|e| format!("load_identity_key failed: {e}"))
    })
    .await
}

/// Delete the identity private key for `host`.
///
/// Deleting a non-existent key is not treated as an error.
#[tauri::command(async)]
pub async fn delete_identity_key(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
) -> Result<(), String> {
    // Never pre-session, same as save_identity_key.
    session.ensure_identity_scope(&host, false)?;
    run_store_op(move || {
        require_non_empty(&host, "host")?;
        secret_store::delete(&app, &identity_account(&host))
            .map_err(|e| format!("delete_identity_key failed: {e}"))
    })
    .await
}

// Pending text is private data. Reuse the credential store's verified,
// encrypted fallback and its cross-command lock; never put it in settings.json.
// Each command is scoped to the session's server with `ensure_verified_host`,
// which still admits that server while its connection is down.
const PENDING_MESSAGE_MAX_BYTES: usize = 128 * 1024;

fn pending_messages_account(host: &str, user_id: u64) -> Result<String, String> {
    if host.is_empty() || host.len() > 2048 || user_id == 0 {
        return Err("invalid pending message owner".to_string());
    }
    let owner = serde_json::to_vec(&(host, user_id)).map_err(|e| e.to_string())?;
    let digest = ring::digest::digest(&ring::digest::SHA256, &owner);
    let digest = digest
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(format!("{}{digest}", secret_store::PENDING_MESSAGES_PREFIX))
}

fn validate_pending_messages(value: &str) -> Result<(), String> {
    if value.len() > PENDING_MESSAGE_MAX_BYTES {
        return Err("pending message storage limit exceeded".to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(value).map_err(|_| "invalid pending message data".to_string())?;
    match parsed.as_array() {
        Some(entries) if entries.len() <= 64 => Ok(()),
        _ => Err("invalid pending message count".to_string()),
    }
}

/// Saved pending messages as `load_pending_messages` answers them, from the
/// store's `read`. An entry whose key is gone is deleted with `delete` and
/// reads as none saved; a delete that fails is only logged, since the next
/// save of the queue writes over the entry anyway.
fn pending_messages_from(
    account: &str,
    read: Result<Option<String>, String>,
    delete: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    let (value, discard) = key_loss::readable_pending_messages(account, read)?;
    if discard {
        if let Err(e) = delete() {
            log::warn!("[credentials] could not discard unreadable pending messages: {e}");
        }
    }
    if let Some(ref value) = value {
        validate_pending_messages(value)?;
    }
    Ok(value)
}

#[tauri::command(async)]
pub async fn save_pending_messages(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    user_id: u64,
    value: String,
) -> Result<(), String> {
    session.ensure_verified_host(&host)?;
    run_store_op(move || {
        let account = pending_messages_account(&host, user_id)?;
        validate_pending_messages(&value)?;
        secret_store::set(&app, &account, &value).map(|_| ())
    })
    .await
}

#[tauri::command(async)]
pub async fn load_pending_messages(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    user_id: u64,
) -> Result<Option<String>, String> {
    session.ensure_verified_host(&host)?;
    run_store_op(move || {
        let account = pending_messages_account(&host, user_id)?;
        let read = secret_store::get(&app, &account);
        pending_messages_from(&account, read, || secret_store::delete(&app, &account))
    })
    .await
}

#[tauri::command(async)]
pub async fn delete_pending_messages(
    app: AppHandle,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    user_id: u64,
) -> Result<(), String> {
    session.ensure_verified_host(&host)?;
    run_store_op(move || {
        let account = pending_messages_account(&host, user_id)?;
        secret_store::delete(&app, &account)
    })
    .await
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Saved-password login
// ---------------------------------------------------------------------------
//
// The plaintext password never crosses the IPC boundary. When the user ticked
// "Remember password", the login form shows a placeholder and calls
// `login_with_saved_password` instead of sending a password of its own; the
// password is read from the credential store and used here, inside this
// process.
//
// The request goes to the loopback `http_proxy` tunnel this process already
// owns, exactly like a webview `fetch`: the proxy terminates TLS, pins the
// certificate (TOFU) and rewrites the `Host` header, so nothing about
// certificate handling is duplicated or bypassed here.
//
// The plaintext does live briefly in this process's memory, in the request
// buffer, and is not zeroized (no `zeroize` dependency). That is strictly
// better than the arrangement it replaces, where the same plaintext sat in
// the JS heap for the lifetime of the connect page.

/// How long the whole saved-password login may take before it is abandoned.
const SAVED_LOGIN_TIMEOUT: Duration = Duration::from_secs(20);

/// Largest `/auth/login` response this will buffer.
///
/// The timeout alone is not a bound: a server that streams steadily can push
/// an unbounded amount of memory into the read buffer inside 20 seconds.
/// `http_proxy.rs` caps its own header read for the same reason.
const SAVED_LOGIN_MAX_RESPONSE: u64 = 64 * 1024;

/// Raw relay of the server's `/auth/login` response.
///
/// Rust deliberately does not interpret the body. Login answers a union — a
/// token, or a `partial_token` plus `requires_2fa` — on top of every error
/// shape, and re-encoding that contract in a second language is precisely how
/// two implementations drift apart. The frontend parses this with exactly the
/// same code that handles its own `api.login` response.
#[derive(Serialize, Clone, Debug)]
pub struct SavedLoginResponse {
    pub status: u16,
    pub body: String,
}

/// The server resolves login usernames with SQLite `COLLATE NOCASE`, which
/// folds ASCII only, so `Alice` and `alice` are one account.
fn usernames_match(stored: &str, submitted: &str) -> bool {
    stored.eq_ignore_ascii_case(submitted)
}

/// Log in to `host` as `username` using the password saved in the credential
/// store, returning the server's raw response.
///
/// Errors when no credential, or no saved password, exists for the host.
#[tauri::command(async)]
pub async fn login_with_saved_password(
    app: AppHandle,
    state: tauri::State<'_, crate::http_proxy::HttpProxyState>,
    session: tauri::State<'_, crate::active_session::ActiveSession>,
    host: String,
    username: String,
) -> Result<SavedLoginResponse, String> {
    // Pre-session by definition: this IS the login that establishes a session,
    // and it runs before ws_connect. The password goes only to this host's own
    // server. Once a session exists, only its host may be used.
    session.ensure_no_other_session(&host)?;
    require_non_empty(&host, "host")?;
    require_non_empty(&username, "username")?;

    let account = login_account(&host);
    let lookup_app = app.clone();
    let stored = run_store_op(move || {
        key_loss::readable_sign_in(&account, secret_store::get(&lookup_app, &account))
            .map_err(|e| format!("login_with_saved_password failed: {e}"))
    })
    .await?;
    let cred = stored
        .ok_or_else(|| "no stored credential for this host".to_string())
        .and_then(|blob| parse_credential_blob(&blob))?;
    if !usernames_match(&cred.username, &username) {
        return Err("username does not match the saved credential".to_string());
    }
    let password = cred
        .password
        .ok_or_else(|| "no saved password for this host".to_string())?;

    let tunnel = crate::http_proxy::start_http_proxy(app, state, host).await?;

    timeout(
        SAVED_LOGIN_TIMEOUT,
        post_login(tunnel.port, &tunnel.token, &username, &password),
    )
    .await
    .map_err(|_| "saved-password login timed out".to_string())?
}

/// Identifies this client to the server, distinct from the webview's own
/// `fetch` User-Agent.
const CLIENT_USER_AGENT: &str = concat!("OwnCord-Client/", env!("CARGO_PKG_VERSION"));

/// Build the raw HTTP/1.1 request for the saved-password login.
///
/// Pure, so the framing is testable without a socket.
///
/// `Host` is rewritten to the real remote by the proxy, and `Connection:
/// close` is forced there too — it is sent explicitly so the read below can
/// simply run to EOF instead of framing a keep-alive response.
///
/// `User-Agent` is not decoration: an optional Coraza WAF (OWASP CRS) scores a
/// missing `User-Agent` and, for a server reached by IP address, a numeric
/// `Host` — at paranoia level 2 in blocking mode those two together are
/// enough to refuse the request before authentication is even attempted. The
/// typed-password login goes through the webview's own `fetch`, which always
/// sends one, so without this header a saved-password login could fail on a
/// server configuration where typing the same password works. The server
/// also records this header as the session's device name
/// (`Server/api/auth_handler.go`), so an absent header leaves that field
/// empty for this login path only.
///
/// `Accept` is sent for the same reason: CRS rule 920300 scores a missing
/// `Accept` too, and combined with the numeric `Host` that is enough to hit
/// the blocking threshold on its own at paranoia level 3, even with
/// `User-Agent` present. `Accept: application/json` matches what this
/// endpoint actually returns. `Accept-Encoding` is deliberately not sent:
/// the response below is read and parsed without any content decoding, so
/// advertising a compression this code cannot decode would break parsing.
fn build_login_request(token: &str, username: &str, password: &str) -> String {
    let body = serde_json::json!({ "username": username, "password": password }).to_string();
    format!(
        "POST /{}/api/v1/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nUser-Agent: {}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        token,
        CLIENT_USER_AGENT,
        body.len(),
        body
    )
}

/// POST the login body to the loopback proxy and return the raw response.
async fn post_login(
    port: u16,
    token: &str,
    username: &str,
    password: &str,
) -> Result<SavedLoginResponse, String> {
    let request = build_login_request(token, username, password);
    let raw = tunnel_exchange(port, &request, "saved-password login").await?;
    parse_http_response(&raw)
}

/// Send one `Connection: close` request to the loopback proxy and read the
/// whole response. `what` names the caller in every error.
async fn tunnel_exchange(port: u16, request: &str, what: &str) -> Result<Vec<u8>, String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .await
        .map_err(|e| format!("{what}: connect failed: {e}"))?;
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|e| format!("{what}: write failed: {e}"))?;

    // Bounded read: one byte over the cap is treated as a failure rather than
    // silently truncated, so a partial body can never be parsed as a complete
    // response.
    let mut raw = Vec::new();
    let mut bounded = stream.take(SAVED_LOGIN_MAX_RESPONSE + 1);
    bounded
        .read_to_end(&mut raw)
        .await
        .map_err(|e| format!("{what}: read failed: {e}"))?;
    if raw.len() as u64 > SAVED_LOGIN_MAX_RESPONSE {
        return Err(format!("{what}: response exceeded the size limit"));
    }
    Ok(raw)
}

/// Whether a response header block declares chunked transfer framing.
///
/// Unfolds obs-fold continuation lines - a header value continued on a
/// following line beginning with a space or tab - before scanning. Without
/// that, a folded `Transfer-Encoding` splits into a line whose value is empty
/// and a line carrying no colon at all, and slips past a per-line scan.
/// obs-fold is deprecated by RFC 9112 and nothing in this path emits it, so
/// this is belt-and-braces against a misbehaving intermediary - but a framing
/// check that is trivially bypassable is not a check.
fn header_says_chunked(head: &str) -> bool {
    let mut unfolded = String::with_capacity(head.len());
    for line in head.lines().skip(1) {
        if line.starts_with(' ') || line.starts_with('\t') {
            // Continuation of the previous header's value.
            unfolded.push(' ');
            unfolded.push_str(line.trim());
        } else {
            unfolded.push('\n');
            unfolded.push_str(line);
        }
    }

    unfolded
        .lines()
        .filter_map(|line| line.split_once(':'))
        .any(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
        })
}

/// Split a raw HTTP/1.1 response into its status code and body.
///
/// Pure, so the framing is testable without a socket.
///
/// The header/body split runs on raw bytes, not a lossy UTF-8 decode of the
/// whole response: `String::from_utf8_lossy` replaces each invalid byte with
/// a 3-byte U+FFFD, which would corrupt chunk-size arithmetic on a chunked
/// body. Headers are ASCII, so only the head half is lossily decoded, to read
/// the status line and scan for `Transfer-Encoding`.
///
/// The server is Go's `net/http`. Its `chunkWriter` buffers only the first
/// `bufferBeforeChunkingSize` (2048) bytes a handler writes; past that, with
/// no explicit `Content-Length`, it sets `Transfer-Encoding: chunked` on an
/// HTTP/1.1 response regardless of the client having sent `Connection:
/// close` — `closeAfterReply` does not suppress chunking. `/auth/login`'s
/// response embeds the full user profile (about text, avatar URL, display
/// name, custom status) plus the session token, which a normal account can
/// push past that threshold. So this is a real, reachable path, not a
/// misbehaving-intermediary edge case, and the body is decoded here rather
/// than relayed with its framing intact.
fn parse_http_response(raw: &[u8]) -> Result<SavedLoginResponse, String> {
    let split_at = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("saved-password login: malformed response (no header terminator)")?;
    let head = String::from_utf8_lossy(&raw[..split_at]);
    let body = &raw[split_at + 4..];

    let status_line = head
        .lines()
        .next()
        .ok_or("saved-password login: malformed response (no status line)")?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("saved-password login: malformed response (no status code)")?;

    let body = if header_says_chunked(&head) {
        decode_chunked(body)?
    } else {
        body.to_vec()
    };

    Ok(SavedLoginResponse {
        status,
        body: String::from_utf8_lossy(&body).to_string(),
    })
}

/// Decode HTTP/1.1 chunked transfer framing into the body bytes.
///
/// Never returns a partial body: any malformed input is an `Err`, because a
/// half-decoded JSON body on an auth path is worse than a clear error.
fn decode_chunked(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;

    loop {
        // Find the CRLF ending this chunk's size line.
        let line_end = body[pos..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or("saved-password login: truncated chunk size line")?;
        let size_line = &body[pos..pos + line_end];
        pos += line_end + 2;

        // Ignore a `;`-separated chunk extension.
        let size_field = size_line.split(|&b| b == b';').next().unwrap_or(size_line);
        let size_str = std::str::from_utf8(size_field)
            .map_err(|_| "saved-password login: chunk size is not valid UTF-8".to_string())?
            .trim();
        let size = u64::from_str_radix(size_str, 16)
            .map_err(|_| format!("saved-password login: invalid chunk size: {size_str:?}"))?;

        if size == 0 {
            // Trailers (if any) follow before the final CRLF; discard them.
            return Ok(out);
        }

        // The size line is attacker-controlled and can be near `u64::MAX`, so
        // this must saturate: a plain `+` would wrap and sail past the limit.
        // Saturating also covers an oversized single chunk, since the sum is
        // never less than `size` itself.
        if (out.len() as u64).saturating_add(size) > SAVED_LOGIN_MAX_RESPONSE {
            return Err("saved-password login: response exceeded the size limit".to_string());
        }

        let size = size as usize;
        if size > body.len() - pos {
            return Err("saved-password login: truncated chunk body".to_string());
        }
        out.extend_from_slice(&body[pos..pos + size]);
        pos += size;

        if body.get(pos..pos + 2) != Some(b"\r\n") {
            return Err("saved-password login: missing chunk terminator".to_string());
        }
        pos += 2;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_messages_are_partitioned_by_host_port_and_account() {
        let first = pending_messages_account("chat.example:55000", 1).unwrap();
        assert_ne!(
            first,
            pending_messages_account("chat.example:55000", 2).unwrap()
        );
        assert_ne!(
            first,
            pending_messages_account("chat.example:55001", 1).unwrap()
        );
        assert_ne!(
            first,
            pending_messages_account("other.example:55000", 1).unwrap()
        );
        assert_eq!(
            first,
            pending_messages_account("chat.example:55000", 1).unwrap()
        );
        assert!(!first.contains("chat.example"));
        assert!(pending_messages_account("", 1).is_err());
        assert!(pending_messages_account("chat.example", 0).is_err());
    }

    #[test]
    fn pending_messages_whose_key_is_gone_are_deleted_and_read_as_none() {
        use std::cell::Cell;
        let lost = || {
            Err(crate::secret_store::android_read_error(
                "secretGet",
                "secret key missing",
            ))
        };

        let deleted = Cell::new(0);
        let delete_ok = || {
            deleted.set(deleted.get() + 1);
            Ok(())
        };
        assert_eq!(
            pending_messages_from("pending:a", lost(), delete_ok),
            Ok(None)
        );
        assert_eq!(deleted.get(), 1);

        // A delete that fails still reads as none saved: the next save
        // writes over the entry.
        let delete_fails = || {
            deleted.set(deleted.get() + 1);
            Err("secret was not removed".to_string())
        };
        assert_eq!(
            pending_messages_from("pending:a", lost(), delete_fails),
            Ok(None)
        );
        assert_eq!(deleted.get(), 2);

        // Nothing else deletes: a saved value, none saved, or another failure.
        let never = || -> Result<(), String> { panic!("must not delete") };
        assert_eq!(
            pending_messages_from("pending:a", Ok(Some("[]".into())), never),
            Ok(Some("[]".into()))
        );
        assert_eq!(
            pending_messages_from("pending:a", Ok(None), never),
            Ok(None)
        );
        assert!(pending_messages_from("pending:a", Err("keychain locked".into()), never).is_err());
        assert!(pending_messages_from("pending:a", Ok(Some("{}".into())), never).is_err());
    }

    #[test]
    fn pending_messages_enforce_native_size_and_count_limits() {
        assert!(validate_pending_messages("[]").is_ok());
        assert!(validate_pending_messages("[{}").is_err());
        assert!(validate_pending_messages("{}").is_err());
        let count = serde_json::to_string(&vec![0; 65]).unwrap();
        assert!(validate_pending_messages(&count).is_err());
        let large = serde_json::to_string(&vec!["x".repeat(PENDING_MESSAGE_MAX_BYTES)]).unwrap();
        assert!(validate_pending_messages(&large).is_err());
    }

    #[test]
    fn require_non_empty_rejects_empty_and_names_the_field() {
        let err = require_non_empty("", "host").unwrap_err();
        assert_eq!(err, "host must not be empty");
        assert_eq!(
            require_non_empty("", "token").unwrap_err(),
            "token must not be empty"
        );
        assert_eq!(
            require_non_empty("", "username").unwrap_err(),
            "username must not be empty"
        );
        assert_eq!(
            require_non_empty("", "key").unwrap_err(),
            "key must not be empty"
        );
    }

    #[test]
    fn require_non_empty_accepts_a_value() {
        assert!(require_non_empty("chat.example.com", "host").is_ok());
    }

    #[test]
    fn login_and_identity_accounts_never_collide() {
        // Both secrets share one credential-store service, so a collision would
        // silently overwrite one with the other.
        let host = "chat.example.com";
        assert_eq!(login_account(host), "chat.example.com");
        assert_eq!(identity_account(host), "identity:chat.example.com");
        assert_ne!(login_account(host), identity_account(host));
    }

    #[test]
    fn a_sign_in_is_stored_only_under_a_server_address() {
        // The page may name any server it saves, but never another entry of
        // the store: an identity key or a pending-message list.
        for host in ["chat.example.com", "localhost:8443", "[::1]:8443"] {
            assert!(require_server_host(host).is_ok(), "{host}");
            assert!(
                require_server_host(&identity_account(host)).is_err(),
                "{host}"
            );
            let pending = pending_messages_account(host, 1).unwrap();
            assert!(require_server_host(&pending).is_err(), "{host}");
        }
        assert!(require_server_host("chat.example.com/extra").is_err());
    }

    #[test]
    fn account_names_keep_the_port_that_distinguishes_hosts() {
        // Two servers on one machine differ only by port; dropping it would
        // make them share an identity key.
        assert_ne!(
            login_account("localhost:8443"),
            login_account("localhost:9443")
        );
        assert_eq!(
            identity_account("localhost:8443"),
            "identity:localhost:8443"
        );
    }

    #[test]
    fn usernames_match_folds_ascii_case_like_the_server() {
        assert!(usernames_match("Alice", "alice"));
        assert!(usernames_match("alice", "ALICE"));
        assert!(!usernames_match("alice", "alicia"));
        // SQLite NOCASE folds ASCII only, so a non-ASCII case difference is a
        // different account.
        assert!(!usernames_match("Émile", "émile"));
    }

    #[test]
    fn parse_credential_blob_reads_all_fields() {
        let data =
            parse_credential_blob(r#"{"username":"alice","token":"tok","password":"pw"}"#).unwrap();
        assert_eq!(data.username, "alice");
        assert_eq!(data.token, "tok");
        assert_eq!(data.password.as_deref(), Some("pw"));
    }

    #[test]
    fn parse_credential_blob_allows_missing_password() {
        let data = parse_credential_blob(r#"{"username":"alice","token":"tok"}"#).unwrap();
        assert_eq!(data.password, None);
    }

    #[test]
    fn parse_credential_blob_rejects_malformed_input() {
        assert!(parse_credential_blob("not json")
            .unwrap_err()
            .contains("not valid JSON"));
        assert!(parse_credential_blob(r#"{"token":"tok"}"#)
            .unwrap_err()
            .contains("missing 'username'"));
        assert!(parse_credential_blob(r#"{"username":"alice"}"#)
            .unwrap_err()
            .contains("missing 'token'"));
    }

    #[test]
    fn credential_data_debug_redacts_sensitive_fields() {
        let data = CredentialData {
            username: "alice".into(),
            token: "secret-token".into(),
            password: Some("hunter2".into()),
            has_password: true,
        };
        let debug = format!("{data:?}");
        assert!(debug.contains("alice"));
        assert!(!debug.contains("secret-token"));
        assert!(!debug.contains("hunter2"));
        assert!(debug.contains("[REDACTED]"));
    }

    /// The IPC payload must never carry the plaintext password. This is the
    /// test-locked half of the claim made in `docs/security.md` and
    /// `docs/architecture/client.md`; the `#[serde(skip)]` on the field is the
    /// other half. Replaces an earlier test that asserted the opposite.
    #[test]
    fn credential_data_never_serializes_the_password() {
        let data = CredentialData {
            username: "alice".into(),
            token: "tok".into(),
            password: Some("hunter2".into()),
            has_password: true,
        };
        let json = serde_json::to_string(&data).unwrap();
        assert!(
            !json.contains("hunter2"),
            "plaintext password crossed IPC: {json}"
        );
        assert!(
            !json.contains("\"password\""),
            "password key present: {json}"
        );
        // The frontend still learns that one exists, so it can prefill a
        // placeholder and offer the saved-password login path.
        assert!(json.contains("\"has_password\":true"), "{json}");
    }

    /// The prefill read hands the page a username and a flag, never the
    /// session token: that goes through `resume_saved_session` only.
    #[test]
    fn credential_data_never_serializes_the_token() {
        let data = CredentialData {
            username: "alice".into(),
            token: "session-token-value".into(),
            password: None,
            has_password: false,
        };
        let json = serde_json::to_string(&data).unwrap();
        assert!(!json.contains("session-token-value"), "{json}");
        assert!(!json.contains("\"token\""), "token key present: {json}");
        assert_eq!(json, r#"{"username":"alice","has_password":false}"#);
    }

    #[test]
    fn credential_data_reports_absent_password() {
        let data = CredentialData {
            username: "alice".into(),
            token: "tok".into(),
            password: None,
            has_password: false,
        };
        let json = serde_json::to_string(&data).unwrap();
        assert!(json.contains("\"has_password\":false"), "{json}");
    }

    #[test]
    fn parse_credential_blob_sets_has_password_from_the_blob() {
        let with_pw =
            parse_credential_blob(r#"{"username":"a","token":"t","password":"p"}"#).unwrap();
        assert!(with_pw.has_password);
        assert_eq!(with_pw.password.as_deref(), Some("p"));

        let without = parse_credential_blob(r#"{"username":"a","token":"t"}"#).unwrap();
        assert!(!without.has_password);
        assert!(without.password.is_none());
    }

    // `save_credential` used to conflate "no password supplied" with "erase
    // the stored password", which is the only reason the frontend ever had to
    // round-trip the plaintext back through IPC. These pin the replacement.

    #[test]
    fn resolve_password_preserves_the_stored_one_by_default() {
        assert_eq!(
            resolve_password(None, false, || Ok(Some("stored".into())))
                .unwrap()
                .as_deref(),
            Some("stored")
        );
        assert_eq!(resolve_password(None, false, || Ok(None)).unwrap(), None);
    }

    /// The bug this guards: an unreadable credential store must NOT look like
    /// "no password stored". If it did, an ordinary re-save (a token refresh,
    /// say) would rewrite the blob without the password the user asked to
    /// keep, destroying it with no error anywhere.
    #[test]
    fn resolve_password_refuses_to_preserve_from_an_unreadable_store() {
        let err = resolve_password(None, false, || Err("keychain locked".to_string()))
            .expect_err("a read failure must abort the save, not erase the password");
        assert!(err.contains("keychain locked"), "{err}");
    }

    /// A blob that reads fine but does not parse is still a case where the
    /// password cannot be preserved. It can even carry a readable password —
    /// `parse_credential_blob` also rejects a missing username or token — so
    /// answering "no password" would discard a recoverable one.
    #[test]
    fn resolve_password_refuses_to_preserve_from_an_unparseable_blob() {
        let err = resolve_password(None, false, || {
            Err("credential blob is not valid JSON".to_string())
        })
        .expect_err("a parse failure must abort the save, not erase the password");
        assert!(err.contains("not valid JSON"), "{err}");
    }
    #[test]
    fn resolve_password_erases_only_when_asked() {
        assert_eq!(
            resolve_password(None, true, || Ok(Some("stored".into()))).unwrap(),
            None
        );
    }

    #[test]
    fn resolve_password_does_not_read_when_it_does_not_need_to() {
        // The read is the only fallible part, so the paths that cannot need it
        // must not be able to fail because of it.
        let exploding = || -> Result<Option<String>, String> {
            panic!("the existing credential must not be read on this path")
        };
        assert_eq!(
            resolve_password(Some("new"), false, exploding)
                .unwrap()
                .as_deref(),
            Some("new")
        );
        assert_eq!(resolve_password(None, true, exploding).unwrap(), None);
    }

    #[test]
    fn resolve_password_lets_a_supplied_password_win() {
        assert_eq!(
            resolve_password(Some("new"), false, || Ok(Some("stored".into())))
                .unwrap()
                .as_deref(),
            Some("new")
        );
        // A supplied password beats a clear request rather than silently
        // discarding what the caller just asked to store.
        assert_eq!(
            resolve_password(Some("new"), true, || Ok(Some("stored".into())))
                .unwrap()
                .as_deref(),
            Some("new")
        );
    }

    /// Would break if the User-Agent or Accept header were dropped again
    /// (the original defect, and its follow-up, which let a WAF's
    /// missing-header + numeric-Host score block a saved-password login that
    /// an equivalent webview `fetch` would pass) or if the header
    /// block/framing regressed. Also pins that no `Accept-Encoding` is sent,
    /// since the response is read without content decoding.
    #[test]
    fn build_login_request_carries_the_user_agent_and_correct_framing() {
        let request = build_login_request("tok", "alice", "hunter2");
        assert!(
            request.starts_with("POST /tok/api/v1/auth/login HTTP/1.1\r\n"),
            "{request}"
        );
        let expected_ua = format!("User-Agent: {CLIENT_USER_AGENT}\r\n");
        assert!(request.contains(&expected_ua), "{request}");
        assert!(
            request.contains("Accept: application/json\r\n"),
            "{request}"
        );
        assert!(!request.contains("Accept-Encoding"), "{request}");

        let (head, body) = request
            .split_once("\r\n\r\n")
            .expect("exactly one header/body separator");
        assert!(
            !body.contains("\r\n\r\n"),
            "more than one header/body separator: {request}"
        );

        assert!(head.contains("Content-Type: application/json\r\n"));
        assert!(head.ends_with("Connection: close"));

        let expected_len = format!("Content-Length: {}\r\n", body.len());
        assert!(head.contains(&expected_len), "{head}");
    }

    /// Builds a raw HTTP/1.1 response from parts, so the framing tests do not
    /// bury CRLFs inside string literals.
    fn http_response(status_line: &str, headers: &[&str], body: &str) -> Vec<u8> {
        let mut out = String::from(status_line);
        out.push_str("\r\n");
        for h in headers {
            out.push_str(h);
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        out.push_str(body);
        out.into_bytes()
    }

    #[test]
    fn parse_http_response_splits_status_and_body() {
        let raw = http_response(
            "HTTP/1.1 200 OK",
            &["Content-Type: application/json"],
            r#"{"token":"t"}"#,
        );
        let res = parse_http_response(&raw).unwrap();
        assert_eq!(res.status, 200);
        assert_eq!(res.body, r#"{"token":"t"}"#);
    }

    #[test]
    fn parse_http_response_relays_a_2fa_challenge_verbatim() {
        // Rust must not interpret the union: a 2FA challenge is just a body.
        let raw = http_response(
            "HTTP/1.1 200 OK",
            &[],
            r#"{"requires_2fa":true,"partial_token":"pt"}"#,
        );
        let res = parse_http_response(&raw).unwrap();
        assert_eq!(res.status, 200);
        assert!(res.body.contains("requires_2fa"));
        assert!(res.body.contains("partial_token"));
    }

    #[test]
    fn parse_http_response_relays_an_error_status() {
        let raw = http_response(
            "HTTP/1.1 401 Unauthorized",
            &[],
            r#"{"error":"INVALID_CREDENTIALS"}"#,
        );
        let res = parse_http_response(&raw).unwrap();
        assert_eq!(res.status, 401);
        assert!(res.body.contains("INVALID_CREDENTIALS"));
    }

    /// Builds a chunked-encoded body from a list of chunk payloads, each
    /// framed as `<hex-size>\r\n<data>\r\n`, terminated by `0\r\n\r\n`.
    fn chunk_encode(chunks: &[&str]) -> String {
        let mut out = String::new();
        for c in chunks {
            out.push_str(&format!("{:x}\r\n{c}\r\n", c.len()));
        }
        out.push_str("0\r\n\r\n");
        out
    }

    #[test]
    fn parse_http_response_decodes_chunked_framing_to_the_same_body_as_identity() {
        // Go chunks any response over its 2048-byte buffer regardless of
        // `Connection: close`, so this is the expected shape for a login
        // response with a long `about`/display-name/token payload, not a
        // misbehaving-intermediary edge case.
        let json = r#"{"token":"a-long-session-token","about":"hello world"}"#;
        let (first, second) = json.split_at(20);
        let chunked_body = chunk_encode(&[first, second]);
        let chunked_raw = http_response(
            "HTTP/1.1 200 OK",
            &["Transfer-Encoding: chunked"],
            &chunked_body,
        );
        let identity_raw = http_response("HTTP/1.1 200 OK", &[], json);

        let chunked = parse_http_response(&chunked_raw).expect("chunked body must decode");
        let identity = parse_http_response(&identity_raw).unwrap();
        assert_eq!(chunked.status, 200);
        assert_eq!(chunked.body, identity.body);
        assert_eq!(chunked.body, json);
    }

    #[test]
    fn parse_http_response_decodes_chunked_hidden_by_an_obs_fold() {
        // A folded value splits into a line with an empty value and a line
        // carrying no colon at all, which a per-line scan drops. A framing
        // check that is trivially bypassable is not a check.
        let body = chunk_encode(&["body"]);
        let raw = http_response(
            "HTTP/1.1 200 OK",
            &["Transfer-Encoding:", " chunked"],
            &body,
        );
        let res = parse_http_response(&raw).expect("folded chunked must still be decoded");
        assert_eq!(res.body, "body");
    }

    #[test]
    fn decode_chunked_accepts_a_chunk_extension() {
        // `1a;foo=bar\r\n<26 bytes>\r\n0\r\n\r\n` — the extension after `;` must
        // be ignored, not treated as part of the hex size.
        let payload = "abcdefghijklmnopqrstuvwxyz"; // 26 bytes = 0x1a
        let raw = format!("1a;foo=bar\r\n{payload}\r\n0\r\n\r\n");
        let decoded = decode_chunked(raw.as_bytes()).unwrap();
        assert_eq!(decoded, payload.as_bytes());
    }

    #[test]
    fn decode_chunked_discards_trailers_after_the_terminating_chunk() {
        let raw = "4\r\nabcd\r\n0\r\nX-Trailer: value\r\n\r\n";
        let decoded = decode_chunked(raw.as_bytes()).unwrap();
        assert_eq!(decoded, b"abcd");
    }

    #[test]
    fn decode_chunked_rejects_a_truncated_final_chunk() {
        // The declared size is longer than the bytes actually present; a
        // half-decoded JSON body is worse than a clear error.
        let raw = "a\r\nabc\r\n";
        let err = decode_chunked(raw.as_bytes()).expect_err("truncated chunk must error");
        assert!(err.contains("truncated"), "{err}");
    }

    #[test]
    fn decode_chunked_rejects_a_non_hex_size_line() {
        let raw = "not-hex\r\nabcd\r\n0\r\n\r\n";
        let err = decode_chunked(raw.as_bytes()).expect_err("non-hex size must error");
        assert!(err.contains("invalid chunk size"), "{err}");
    }

    #[test]
    fn decode_chunked_rejects_a_body_with_no_terminating_chunk() {
        let raw = "4\r\nabcd\r\n";
        let err = decode_chunked(raw.as_bytes())
            .expect_err("a body with no 0-size chunk must error, not return a partial body");
        assert!(err.contains("chunk size line"), "{err}");
    }

    #[test]
    fn decode_chunked_rejects_a_decoded_size_over_the_response_limit() {
        let oversized = SAVED_LOGIN_MAX_RESPONSE + 1;
        let raw = format!("{oversized:x}\r\n");
        // Body bytes are not actually supplied — the size check must fire
        // before any attempt to read them.
        let err = decode_chunked(raw.as_bytes()).expect_err("oversized chunk must error");
        assert!(err.contains("size limit"), "{err}");
    }

    #[test]
    fn decode_chunked_rejects_a_huge_chunk_size_without_overflowing() {
        // A hostile size line near u64::MAX must not panic the arithmetic
        // that checks it against the response cap.
        let raw = "1\r\na\r\nffffffffffffffff\r\n";
        let err = decode_chunked(raw.as_bytes()).expect_err("huge chunk size must error");
        assert!(err.contains("size limit"), "{err}");
    }

    #[test]
    fn parse_http_response_does_not_mistake_a_body_for_a_header() {
        // The scan must run on the header block only.
        let raw = http_response(
            "HTTP/1.1 200 OK",
            &["Content-Type: application/json"],
            r#"{"note":"Transfer-Encoding: chunked"}"#,
        );
        let res = parse_http_response(&raw).expect("a body naming the header is not framing");
        assert_eq!(res.status, 200);
    }
    #[test]
    fn parse_http_response_ignores_a_non_chunked_transfer_encoding() {
        let raw = http_response(
            "HTTP/1.1 200 OK",
            &["Transfer-Encoding: identity"],
            r#"{"token":"t"}"#,
        );
        assert_eq!(parse_http_response(&raw).unwrap().status, 200);
    }

    #[test]
    fn parse_http_response_rejects_malformed_input() {
        // No header terminator at all.
        assert!(parse_http_response(b"not http at all").is_err());
        // Terminator present, but the status line carries no code.
        let raw = http_response("HTTP/1.1", &[], "body");
        assert!(parse_http_response(&raw).is_err());
    }

    /// Overlapping invocations (e.g. `identity.ts`'s save-then-delete legacy-key
    /// migration, or a logout's `delete_credential` racing a connect-page
    /// auto-login's `load_credential` for the same host) can run concurrently.
    /// `with_credential_lock` must serialize them: this proves no two holders
    /// of the lock ever run their critical section at the same time,
    /// regardless of which OS thread the runtime schedules them on.
    #[test]
    fn credential_lock_serializes_overlapping_commands() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use std::thread;
        use std::time::Duration;

        let concurrent = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));

        let handles: Vec<_> = (0..8)
            .map(|_| {
                let concurrent = Arc::clone(&concurrent);
                let max_concurrent = Arc::clone(&max_concurrent);
                thread::spawn(move || {
                    with_credential_lock(|| {
                        let now = concurrent.fetch_add(1, Ordering::SeqCst) + 1;
                        max_concurrent.fetch_max(now, Ordering::SeqCst);
                        thread::sleep(Duration::from_millis(5));
                        concurrent.fetch_sub(1, Ordering::SeqCst);
                    });
                })
            })
            .collect();

        for h in handles {
            h.join().unwrap();
        }

        assert_eq!(
            max_concurrent.load(Ordering::SeqCst),
            1,
            "two credential-store commands ran their critical section concurrently"
        );
    }

    /// `with_credential_lock`'s doc comment promises that poisoning is
    /// recovered from rather than propagated, so a panic inside one
    /// credential command cannot permanently wedge every later credential
    /// operation for the rest of the process. Prove it: panic while holding
    /// the lock on a spawned thread (which poisons `CREDENTIAL_LOCK`), then
    /// confirm a later `with_credential_lock` call still runs its closure
    /// instead of panicking on the poisoned mutex.
    #[test]
    fn with_credential_lock_recovers_from_a_poisoned_guard() {
        use std::thread;

        let poisoning = thread::spawn(|| {
            with_credential_lock(|| {
                panic!("boom");
            });
        });
        assert!(
            poisoning.join().is_err(),
            "expected the spawned thread to panic while holding the lock"
        );

        assert_eq!(
            with_credential_lock(|| 42),
            42,
            "with_credential_lock must recover from a poisoned mutex, not propagate it"
        );
    }

    /// The command surface must not run store work on an async worker: every
    /// credential command is an `async fn` that goes through `run_store_op`,
    /// which hands the whole locked operation to `spawn_blocking`.
    #[test]
    fn credential_commands_are_async_and_use_the_blocking_pool() {
        let src = include_str!("credentials.rs");
        let body = src.split("#[cfg(test)]\nmod tests").next().unwrap_or(src);
        let commands = body.matches("#[tauri::command(async)]").count();
        let async_fns = body
            .matches("#[tauri::command(async)]\npub async fn ")
            .count();
        assert_eq!(commands, 10, "unexpected command count");
        assert_eq!(async_fns, commands, "every command must be an async fn");
        assert_eq!(
            body.matches("with_credential_lock(").count(),
            1,
            "only run_store_op may take the lock directly"
        );
        assert!(body.contains("spawn_blocking(move || with_credential_lock(op))"));
    }

    /// Concurrent `run_store_op` calls keep the critical sections serialized.
    #[test]
    fn run_store_op_serializes_concurrent_calls() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let concurrent = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        tauri::async_runtime::block_on(async {
            let mut tasks = Vec::new();
            for _ in 0..8 {
                let concurrent = Arc::clone(&concurrent);
                let max_concurrent = Arc::clone(&max_concurrent);
                tasks.push(tauri::async_runtime::spawn(async move {
                    run_store_op(move || {
                        let now = concurrent.fetch_add(1, Ordering::SeqCst) + 1;
                        max_concurrent.fetch_max(now, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(5));
                        concurrent.fetch_sub(1, Ordering::SeqCst);
                        Ok(())
                    })
                    .await
                }));
            }
            for t in tasks {
                t.await.expect("task joined").expect("store op succeeded");
            }
        });
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
    }

    /// A stalled store operation does not stop async timers from ticking, and
    /// a panic inside the operation comes back as an error string.
    #[test]
    fn run_store_op_leaves_the_async_runtime_free_while_stalled() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let ticks = Arc::new(AtomicUsize::new(0));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .expect("current-thread runtime");
        let ticks_at_finish = runtime.block_on(async {
            let ticker = Arc::clone(&ticks);
            let timer = tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                    ticker.fetch_add(1, Ordering::SeqCst);
                }
            });
            let seen = Arc::clone(&ticks);
            let result = run_store_op(move || {
                std::thread::sleep(Duration::from_millis(200));
                Ok(seen.load(Ordering::SeqCst))
            })
            .await;
            timer.abort();
            result.expect("store op succeeded")
        });
        assert!(
            ticks_at_finish >= 5,
            "timer only ticked {ticks_at_finish} times"
        );

        let err = tauri::async_runtime::block_on(run_store_op::<()>(|| panic!("boom")))
            .expect_err("a panicking op surfaces as an error");
        assert!(err.contains("credential store task failed"), "{err}");
    }
}

#[cfg(test)]
#[path = "credentials/active_session_tests.rs"]
mod active_session_tests;
