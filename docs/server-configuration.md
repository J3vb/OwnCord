# Server Configuration Reference

This page is for server owners. It lists every setting the OwnCord server
reads, with its default and what it does. Use it when you edit `config.yaml`,
set an environment variable, or change a setting in the admin panel.

## Overview

The server reads `config.yaml` from its working folder. If the file does not
exist on first start, the server writes one with default values and short
comments.

Settings come from four layers. A later layer overrides an earlier one:

1. **Built-in defaults** (compiled into the binary)
2. **YAML file** (`config.yaml`)
3. **Admin-panel overrides** (`config-overrides.json`, see [Changing settings from the admin panel](#changing-settings-from-the-admin-panel))
4. **Environment variables** (prefix: `OWNCORD_`)

### First-run setup wizard

The admin panel shows a setup wizard at `/admin` until the Owner account
exists. The wizard writes some of these keys into `config.yaml` for you:

- `server.port` and `server.name`
- `tls.mode` and `tls.domain`
- `upload.max_size_mb`
- `voice.quality` and `voice.auto_download_livekit`

It also saves the generated `voice.livekit_api_key` and
`voice.livekit_api_secret`, but only when the file has none. This keeps voice
tokens working across restarts.

In a Docker container the wizard writes `config-overrides.json` in the data
volume instead of `config.yaml` (the same file the admin panel saves to), and
only the keys whose value differs from the running one and that no `OWNCORD_*`
variable sets. The generated credentials are saved only when neither
`config.yaml` nor the environment supplies them. It cannot change
`server.port` there. `config.yaml` is left untouched.

How it writes the file outside a container:

- It edits the file in place. Comments, and values it does not manage, are
  kept.
- It restarts the server by itself when a startup-only value changed.
- `OWNCORD_*` environment variables still override anything it writes.
- Before saving, it loads the edited file exactly as a start-up would:
  defaults, file, `OWNCORD_*` environment, range checks and the credential
  fill. If that fails, it refuses to save. So it can never save a file that
  the next start would reject.
- So a bad `OWNCORD_*` value makes a save fail, just as it makes a start fail.
  And saving with an empty `voice` section logs the same generated-credential
  warnings as a start.

**The setup token.** While setup is open, the server prints a one-time setup
token next to its start-up banner. The wizard asks for it. The token changes
at every start. To get a fresh one, restart the server and read it from the
start-up output. This also applies after you re-open setup by clearing the
`setup_completed` setting ([security.md](security.md#first-run-setup)).

## Config Key Reference

### Server (`server`)

| Key                                    | Type     | Default            | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | -------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.port`                          | int      | `8443`             | HTTP(S) listen port                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `server.bind_address`                  | string   | `""`               | The IP address the HTTPS/WebSocket listener binds, and in `acme` mode the port-80 challenge listener too. Empty, `0.0.0.0` and `::` listen on every interface (IPv4 and IPv6). `127.0.0.1` or `::1` keep the server reachable from this machine only, for a reverse proxy on the same host. Write a bare IP in quotes (`"::1"`; unquoted `::` is not valid YAML). A hostname (`localhost`), brackets, a port, a link-local address or an interface zone stops the server at start-up with a message naming the fix. A specific address must exist when the server starts: under systemd, order the unit after `network-online.target`. Read once at start-up; not editable from the admin panel. LiveKit's own ports are not covered. In Docker leave it empty: published ports reach the container's network address, not its loopback. |
| `server.name`                          | string   | `"OwnCord Server"` | Server display name (shown in `/api/v1/info` and admin panel)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `server.data_dir`                      | string   | `"data"`           | Directory for the key files (`totp.key`, `erasure.key`, `push_vapid.key`), the erasure marker store, the managed LiveKit binary, and the volume the free-space probes watch. **It does not move the database, uploads, certificates or backups**: the database path, upload storage directory, backup directory and the TLS cert/key file are separate keys with independent `data/...` defaults that do not follow this one. Set them explicitly if you relocate the install.                                                                                                                                                                                                                                                                                                                                                           |
| `server.min_free_disk_mb`              | int      | `256`              | Reserved headroom, in MiB, on the volumes the server writes to — the one definition of "low disk": below it the start-up banner logs an error, `/health` reports `degraded`/`disk`, and uploads (attachments, avatars, emoji) are refused with `507 STORAGE_LOW_DISK`. Every backup copy (scheduled, manual, pre-restore, and the pre-migration copy an update takes before it starts) must also leave this much free, or it is refused with the needed and free sizes; a refused pre-migration copy stops the start-up, so lower this or free space if an update will not start. `0` disables the floor. A negative value falls back to the default with a warning rather than turning the floor off.                                                                                                                                   |
| `server.max_ws_connections`            | int      | `4000`             | Cap on concurrently connected WebSocket clients, counting sockets still authenticating or waiting for a ready-build permit; further upgrades get `503 SERVER_BUSY` (JSON error body, `Retry-After: 30`) until connections free up. The default sits well above what the [reference hardware carries](capacity.md), so it only stops unbounded growth. `0` = unlimited. Every connection costs goroutines and buffered send queues, so size the ceiling to the host.                                                                                                                                                                                                                                                                                                                                                                      |
| `server.metrics_allowed_cidrs`         | []string | `[]`               | Separate allowlist for `/api/v1/metrics`, `/api/v1/metrics/prometheus` and the OpenTelemetry build's Prometheus `/metrics` exporter, so a central scraper can be admitted without widening `/admin` to its network. Empty = falls back to `admin_allowed_cidrs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `server.livekit_webhook_allowed_cidrs` | []string | `[]`               | Separate allowlist for the LiveKit webhook/health endpoints (which also authenticate cryptographically) — an externally-hosted LiveKit's IP goes here, not in the admin allowlist. Empty = falls back to `admin_allowed_cidrs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `server.pprof_enabled`                 | bool     | `false`            | Expose Go's pprof profiling endpoints on a **separate listener** (never the main router — a profiler exposes heap contents and can burn CPU). Off by default. Enable only while diagnosing a live performance problem, from a host you trust, then turn it back off. It binds `127.0.0.1:6060` only; reach it remotely through an SSH port-forward. In Docker that address is the container's own loopback, not the host's, so reach it from a container sharing its network namespace, e.g. `docker run --rm --network container:<name> curlimages/curl http://127.0.0.1:6060/debug/pprof/`. Enabling it also turns on the block and mutex samplers (see the next two keys).                                                                                                                                                            |
| `server.pprof_block_profile_rate`      | int      | `100000`           | Average interval, in nanoseconds, between block samples while `server.pprof_enabled` is true (Go's `runtime.SetBlockProfileRate`). The default samples roughly every 100 µs of blocked time, which is what makes SQLite-writer contention visible — a CPU profile alone cannot see it. `0` disables block sampling. Overridable at runtime with `OWNCORD_SERVER_PPROF_BLOCK_PROFILE_RATE`.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `server.pprof_mutex_profile_fraction`  | int      | `5`                | Sample one in N contended mutex events while `server.pprof_enabled` is true (Go's `runtime.SetMutexProfileFraction`). `0` disables mutex sampling. Overridable at runtime with `OWNCORD_SERVER_PPROF_MUTEX_PROFILE_FRACTION`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `server.allowed_origins`               | string[] | `[]`               | WebSocket CORS allowed origins for **web/browser** clients; empty list DENIES all cross-origin (set to `["*"]` to allow any origin). The OwnCord desktop client needs no entry here — its webview origins (`http(s)://tauri.localhost`, `tauri://localhost`) are always accepted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `server.trusted_proxies`               | string[] | `[]`               | CIDRs of trusted reverse proxies. From a listed peer the client address is the rightmost `X-Forwarded-For` entry that is not a trusted proxy; when that header is absent or holds no valid address, a valid `X-Real-IP` is used, so a proxy that does not set `X-Forwarded-For` must set or strip `X-Real-IP`. An entry that covers every address (`0.0.0.0/0`, `::/0`) fails the config load                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `server.admin_allowed_cidrs`           | string[] | private networks   | CIDRs allowed to access `/admin` routes (the admin panel and its API). Actions the desktop client uses — change role, ban/unban, force logout, member list, and channel create, edit and delete — are also served at `/api/v1/moderation/members` and `/api/v1/moderation/channels` and are not limited by this setting; they need this server's session or API token plus the permission checks (members also need the rank checks, channels need `MANAGE_CHANNELS`). Default: `127.0.0.0/8`, `::1/128`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`                                                                                                                                                                                                                                                                    |
| `server.browser_client_enabled`        | bool     | `false`            | Owner opt-in for hosting the browser client from this server. Off by default, and off it mounts no route and serves no file. On, the server answers `GET /` with the browser client embedded in its binary and `GET /assets/*` with its files, under the client's own CSP. Release builds embed the browser client; a build from source without it (a plain `go build`) answers `GET /` with a 404 note and logs a warning saying so.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `server.reachability_report_enabled`   | bool     | `false`            | Owner opt-in for the `reachability` block on the admin-only `GET /api/v1/diagnostics/connectivity`: this host's addresses by class, the ports that must be forwarded, and an explicit list of what the server **cannot** determine about its own reachability. Off by default because it enumerates every address on every interface. It performs no network probe — no socket is opened and no name resolved — so it adds no outbound dependency and no latency. Switching it off does not silence the honest reporting: the startup banner names the address class either way, and a non-public voice node address is warned about at boot regardless. See [port-forwarding.md](port-forwarding.md).                                                                                                                                   |
| `server.waf_enabled`                   | bool     | `false`            | Enable the Coraza WAF middleware (inline rules + OWASP Core Rule Set)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `server.waf_paranoia_level`            | int      | `2`                | OWASP CRS paranoia level 1–4; values outside that range fall back to 2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `server.waf_crs_mode`                  | string   | `"detect"`         | CRS layer mode: `off` (inline rules only), `detect` (matches logged, never blocks), `block` (anomaly-scoring blocking). Unknown values fall back to `detect`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `server.restart_mode`                  | string   | `"auto"`           | How self-restarts (update apply, backup restore, setup wizard) hand off after the server drains: `supervised` exits cleanly and relies on systemd/NSSM/Docker to relaunch; `spawn` starts the replacement binary directly; `auto` picks `supervised` when a supervisor or container is detected, else `spawn`. NSSM deployments must set `supervised` explicitly (see [Deployment](deployment.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### TLS (`tls`)

| Key                  | Type   | Default             | Description                                                                                                                        |
| -------------------- | ------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `tls.mode`           | string | `"self_signed"`     | TLS mode: `self_signed`, `acme`, `manual`, `off`                                                                                   |
| `tls.cert_file`      | string | `"data/cert.pem"`   | Path to TLS certificate (used by `manual` and `self_signed`). With `self_signed` in a container it must be under `server.data_dir` |
| `tls.key_file`       | string | `"data/key.pem"`    | Path to TLS private key. Same container rule as `tls.cert_file`                                                                    |
| `tls.domain`         | string | `""`                | Domain for ACME/Let's Encrypt (required when `mode: acme`)                                                                         |
| `tls.acme_cache_dir` | string | `"data/acme_certs"` | Directory for cached Let's Encrypt certificates                                                                                    |

### Database (`database`)

| Key                    | Type   | Default                | Description                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database.type`        | string | `"sqlite"`             | Database backend. `sqlite` (or empty) is the only supported value — any other value makes the server refuse to start.                                                                                                                                                                                                                                                                                       |
| `database.path`        | string | `"data/chatserver.db"` | Path to SQLite database file                                                                                                                                                                                                                                                                                                                                                                                |
| `database.max_readers` | int    | `0`                    | Bound on the read-only connection pool. `0` = automatic (`max(8, 2× CPU count)`); clamped to 1–64. Readers beyond roughly twice the CPU count mostly buy queueing, not throughput. Each reader keeps up to an 8 MB page cache (the writer 64 MB). A backup holds one reader connection for its whole duration, so below 2 every read (and the `/health` check) waits during a backup; keep it at 2 or more. |

### Backups (`backup`)

| Key          | Type   | Default          | Description                                                                                                                                                                                                                                                                              |
| ------------ | ------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup.dir` | string | `"data/backups"` | Directory where database backups are written and pruned. Point it at another disk or an off-host mount so backups don't share a single point of failure with the live database. The backup schedule and retention on the admin panel's Backups & restore page operate on this directory. |

### Security (`security`)

| Key                                   | Type  | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------- | ----- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `security.auth_rate_limit_multiplier` | float | `1.0`   | Scales the per-IP auth rate limits and failure thresholds (registration, login, TOTP, sensitive endpoints, WebSocket upgrades). The defaults assume roughly one person per IP; raise this for communities behind a shared NAT (office, school). Clamped to 0.1–100.                                                                                                                                                                                                  |
| `security.expensive_auth_concurrency` | int   | `0`     | Bounds how many password-hash computations — password checks and hashes on every auth route, recovery-code matching at the second-factor step — run at once. Login, registration and recovery-code checks over the budget queue for up to 10 s; an attempt refused (queue full, wait over, or a password confirmation over budget) gets `429 AUTH_BUSY`, runs no hash and consumes no lockout attempt. `0` = twice the CPU count (never below 4); clamped to 1–4096. |

### Uploads (`upload`)

| Key                         | Type   | Default                                                                                                                                                                                                                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upload.max_size_mb`        | int    | `100`                                                                                                                                                                                                                               | Maximum file upload size in megabytes. `0` disables uploads (every non-empty file is refused; a startup warning says so). From 100 up the request cap is this plus 1 MiB of multipart framing; clients learn the limit from `auth_ok`                                                                                                                                                                                                                                                                                              |
| `upload.blocked_extensions` | list   | Windows scripts, installers, shortcuts and disk images (`bat`, `cmd`, `ps1`, `vbs`, `js`, `hta`, `msi`, `lnk`, `iso`), plus `html`, `svg`, `sh`, `docm`, `xlsm`, `desktop`, `command` and more (`storage.DefaultBlockedExtensions`) | File extensions refused by name, case-insensitively, as the final extension (`report.pdf.bat` is refused for `bat`, `report.bat.pdf` is not). With or without the dot. `[]` blocks nothing by name. The owner can replace this list on the admin panel's Settings page; a saved list wins over this key. Executables are refused by content, except a Windows program named `.exe`/`.dll` once that extension is off this list                                                                                                     |
| `upload.allowed_extensions` | list   | `[]`                                                                                                                                                                                                                                | Allow-only mode when non-empty: only files whose final extension is listed are accepted (a blocked extension stays blocked). Empty accepts any type not blocked. The admin panel can replace it like `blocked_extensions`. An entry that cannot be an extension fails startup                                                                                                                                                                                                                                                      |
| `upload.storage_dir`        | string | `"data/uploads"`                                                                                                                                                                                                                    | Directory where uploaded files are stored. The admin panel refuses `server.data_dir`, the database's folder, `backup.dir` or a folder above any of them, since the storage page's leftover clean-up removes unreferenced files directly in this directory                                                                                                                                                                                                                                                                          |
| `upload.user_quota_mb`      | int    | `0`                                                                                                                                                                                                                                 | Total bytes one user may hold in upload storage — attachments and avatars (including profile pictures), counted where the bytes are written. Custom emoji are excluded on purpose: they are server-wide assets, bounded by the emoji cap (200 files × 512 KiB) and still gated by the disk-headroom floor. `0` = unlimited (the default, so no existing install changes on upgrade). An upload that would cross the quota is refused with `507 STORAGE_QUOTA_EXCEEDED`. A negative value falls back to the default with a warning. |
| `upload.import_max_mb`      | int    | `500`                                                                                                                                                                                                                               | Largest Discord export file (`.json` or `.zip`) the admin panel's Import from Discord takes, in MiB. The upload streams to a temp file under `data/import-tmp`, so the volume needs that much free space while an import runs; an upload over the cap is refused with `413 PAYLOAD_TOO_LARGE` before it is stored. It is separate from `upload.max_size_mb`, which bounds each attachment copied out of the export. Editable in the admin panel's config page. `0` or a negative value falls back to the default with a warning.   |

### Web Push (`push`)

Disabled by default: with `push.enabled` false, every `/api/v1/push/*` route
answers `503 PUSH_DISABLED` after authenticating the caller, and nothing is
written. Turning it off again later keeps existing subscription rows —
nothing is sent to them — but the staleness sweep keeps running.

One switch, `push.enabled`, turns on both device registration and sending.
The older second switch, `push.dispatch_enabled`, was removed in 3.0.0: a
config file or settings override that still names it loads fine, and the
server logs it as an unknown key with no effect.
**Turning push on makes the server open outbound HTTPS connections to the
push service named in each stored subscription's endpoint** — see
[diagnostics.md](architecture/diagnostics.md)'s egress table. With push
on, a new message in a channel or DM sends a generic `{"t":"activity"}`
payload (no message text, channel name or sender) to every offline,
permitted recipient's subscriptions, coalesced to at most one push per user
per channel per 60 seconds; a `404`/`410` response prunes the subscription,
a `429` or `5xx` (or a network error) gets two retries — three attempts
total — before being dropped; any other failure status drops immediately.

A direct message call also rings by push: the server sends `{"t":"ring","c":<channel id>}`
to every subscription of the people it rings, online or not (a phone whose app
sleeps keeps no connection; one whose app is open ignores it), and
`{"t":"ring_end","c":<channel id>}` when one of them declines or joins the call
on any device, or the caller leaves it. Both carry only the DM channel id, are
sent at high urgency with a 30-second TTL, get one retry a second later, and
skip a member on Do Not Disturb or already in the call (a ring end is always
sent). The server remembers a ring for 65 seconds (its 30-second TTL plus the
phone's 30-second ring), in memory only: after a restart a ring rings out on
the phone instead of being taken down.

The Android app registers through UnifiedPush: each member's own push app
(ntfy, or another distributor) receives the pushes, so no Google service is
involved, and the phone shows "New messages on <server>" while the app is
closed.

A phone's subscription belongs to the session that made it: signing out,
"sign out everywhere", an expired session, a ban or an admin revoke deletes it
with the session, so a signed-out phone gets no more pushes. The server only
sends to a push server on a public address: a self-hosted ntfy on your own
network, a VPN address or the same machine is refused at send time (the same
rule that keeps any outbound fetch off the server's own network), so a member
using one sees push as on but gets nothing. Use a public ntfy server such as
ntfy.sh, or one published on a public address.

| Key                          | Type   | Default | Description                                                                                                                                                                                                |
| ---------------------------- | ------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push.enabled`               | bool   | `false` | Owner opt-in for Web Push: devices may register and the server sends to them. Opens outbound connections to the push service named in each subscription's endpoint. Routes are always mounted.             |
| `push.subscription_ttl_days` | int    | `90`    | A subscription whose `last_seen_at` is older than this many days is removed by the maintenance sweep. Clients keep a row alive by re-POSTing the same endpoint. Clamped to 1–3650; `0` falls back to `90`. |
| `push.contact`               | string | `""`    | Operator contact for VAPID JWTs (RFC 8292), sent as `mailto:<contact>` in the token's `sub` claim. Empty omits the claim; some push services require one and will refuse a request without it.             |

**VAPID key and rotation.** The server generates (or loads) a P-256 VAPID key
at `data/push_vapid.key`, the same fail-closed pattern as `totp.key` and
`erasure.key` — override with `OWNCORD_PUSH_VAPID_KEY` (hex, 32 bytes).
Rotation is an operator action, not an endpoint: replace the key file (or
change the env var) and restart. Every stored subscription records the key
id it was created under; a row whose key id no longer matches the running
key stops being listed immediately and is removed by the sweep that runs at
start-up and on every maintenance tick — so a rotation takes effect on the
very next boot. `GET /api/v1/push/vapid` reports the running key's id so a
client can detect a rotation and re-subscribe.

### Voice / LiveKit (`voice`)

| Key                              | Type   | Default                                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ------ | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `voice.livekit_api_key`          | string | _(random per run)_                                  | LiveKit API key. Set a stable value for persistent voice tokens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `voice.livekit_api_secret`       | string | _(random per run)_                                  | LiveKit API secret (min 32 chars). Set a stable value for persistent tokens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `voice.livekit_url`              | string | `"ws://localhost:7880"`                             | LiveKit server WebSocket URL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `voice.livekit_binary`           | string | `""`                                                | Path to an existing `livekit-server` binary; set to skip auto-download and run your own build                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `voice.livekit_metrics_url`      | string | `""`                                                | LiveKit's Prometheus page for the admin Dashboard's LiveKit card, e.g. `"http://livekit:6789/metrics"` (needs `prometheus: port: 6789` in `livekit.yaml`); must be http or https. Optional: when empty, the card reads the LiveKit OwnCord runs, or tries port 6789 on the host of `voice.livekit_url`. Environment or `config.yaml` only: the admin panel cannot change it                                                                                                                                                                                     |
| `voice.auto_download_livekit`    | bool   | `false` (compiled) / `true` in the generated config | When no `livekit_binary` is set, download a pinned `livekit-server` release from the official LiveKit GitHub releases (verified against the release `checksums.txt`) into `data/livekit/` and run it automatically                                                                                                                                                                                                                                                                                                                                              |
| `voice.livekit_version`          | string | `""`                                                | Override the pinned `livekit-server` version used by auto-download (e.g. `"1.14.0"`); empty = built-in pin                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `voice.node_ip`                  | string | `""`                                                | Public IP for WebRTC ICE candidates; empty = auto-detect (recommended). Pin it only when detection cannot work, such as a tailnet-only host.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `voice.advertise_internal_ip`    | bool   | `false`                                             | Also advertise internal (LAN) IPs as ICE candidates. Enable when the server is reachable via both a LAN IP and a public IP so local-network clients can connect to voice. Keeps public-address detection on, so `voice.node_ip` is ignored (with a start-up warning).                                                                                                                                                                                                                                                                                           |
| `voice.udp_port`                 | int    | `0`                                                 | Carry all WebRTC media on this one UDP port (LiveKit's `udp_port`) instead of the `50000-60000` range, so only one port must be forwarded. `0` keeps the range. Applies to the `livekit.yaml` OwnCord generates; if you manage that file yourself (or run LiveKit in its own container, as the Docker stack does) it is left untouched, so set it to the port your `livekit.yaml` uses — the admin connectivity report and boot warning read this value. Bounded to `[0, 65535]`; a value outside that falls back to `0` (the range), not to the nearest bound. |
| `voice.quality`                  | string | `"medium"`                                          | Voice quality preset: `low`, `medium`, `high`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `voice.restrict_data_publishing` | bool   | `false`                                             | Issue voice grants without the right to send data packets through the media server; microphone, camera and screen share grants are unchanged. Applies from the next start. See [Voice grants without data publishing](#voice-grants-without-data-publishing). Environment or `config.yaml` only: the admin panel cannot change it                                                                                                                                                                                                                               |

> **Warning:** If `livekit_api_key` or `livekit_api_secret` are left empty, random credentials are generated on each startup. This means voice tokens break on restart. Always set stable credentials in production. See [LiveKit Setup](livekit-setup.md) for details.

#### Voice grants without data publishing

A member in a voice channel can send two kinds of things through the media server: media (microphone, camera, screen share) and data packets. OwnCord's own features send no data packets: chat, presence and the voice encryption keys all travel over the OwnCord connection. By default a voice grant still carries the data right whenever it carries the microphone. Set `voice.restrict_data_publishing: true` to leave it out of every grant OwnCord writes: the first token, each refreshed token and every permission update to a member already in a channel.

- **Off by default.** It is an opt-in while it is tried on more setups. Members need no update and no setting: voice, video, screen share and encryption work the same.
- **It is read at start-up.** A restart ends every voice session and members rejoin on new grants, so switching it on or off reaches everyone at that restart.
- **After a restart** OwnCord removes any media-server connection that matches no current voice session: at once where the LiveKit webhook is configured, otherwise at the next regular check.
- **Turning it off** puts the data right back with the microphone grant and changes nothing else.
- It covers the grants OwnCord issues. A tool that talks to your media server with its own credentials is not affected.

#### Server with both a LAN and a public IP

If your server is dual-homed (e.g. `192.168.1.10` on the LAN and `47.x.x.x` public), leave `voice.node_ip` empty (auto-detect) and set `voice.advertise_internal_ip: true`. LiveKit then advertises the LAN address in addition to the detected public one, so clients on the local network connect directly while remote clients use the public IP.

For LiveKit options OwnCord does not model, you can take ownership of the auto-started server's config: edit `data/livekit.yaml` and delete the header line containing the auto-generated marker — OwnCord will stop regenerating the file on startup (your `keys:` entry must still match `voice.livekit_api_key` / `voice.livekit_api_secret`, and should be the only entry: OwnCord accepts voice connections made with that key only).

### GitHub / Updates (`github`)

| Key            | Type   | Default     | Description                                                                                                                                                            |
| -------------- | ------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.token` | string | `""`        | Optional GitHub API token for higher rate limits on update checks (5000 req/hr vs 60)                                                                                  |
| `github.owner` | string | `"J3vb"`    | Owner of the GitHub repository server and client updates are fetched from                                                                                              |
| `github.repo`  | string | `"OwnCord"` | Repository whose releases carry update assets. Must stay publicly readable — both the server self-update and the client auto-update chain fetch release assets from it |

### Event Persistence (`event_persistence`)

Controls the tiered event log used for WebSocket reconnection replay. When enabled, missed events are stored in the database so clients that reconnect after the in-memory ring buffer window (`replay_ring_size` events) can still replay missed events from the DB tier.

| Key                                         | Type | Default | Description                                                                                                                                                      |
| ------------------------------------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event_persistence.enabled`                 | bool | `true`  | Enable cold-storage event persistence. When `false`, only the in-memory ring buffer is used (lower durability).                                                  |
| `event_persistence.retention_hours`         | int  | `24`    | How long persisted events are kept before the pruner deletes them                                                                                                |
| `event_persistence.batch_size`              | int  | `50`    | Maximum events per database flush                                                                                                                                |
| `event_persistence.batch_flush_ms`          | int  | `100`   | Maximum delay between flushes (milliseconds)                                                                                                                     |
| `event_persistence.pruner_interval_minutes` | int  | `60`    | How often the pruner goroutine wakes up to delete expired events                                                                                                 |
| `event_persistence.replay_ring_size`        | int  | `1000`  | Capacity of the in-memory reconnect replay ring. Larger rings bridge longer disconnects without touching the database, at ~1 message payload of memory per slot. |
| `event_persistence.replay_cold_limit`       | int  | `5000`  | Maximum persisted events a single reconnect may replay; a larger gap falls back to a full resync. Watch the `reconnect_tier_full` metric before raising it.      |

### Telemetry / OpenTelemetry (`telemetry`)

Controls the OpenTelemetry SDK. Requires building with `-tags otel` (see [Contributing](contributing.md)); on a build without it (the release binaries and Docker image) `telemetry.enabled` has no effect and the server logs a warning at startup. When disabled, the server uses no-op tracer/meter providers; the legacy JSON `/api/v1/metrics` endpoint exists regardless of this setting (it is admin-IP-restricted, like all metrics surfaces).

| Key                       | Type   | Default            | Description                                                                                             |
| ------------------------- | ------ | ------------------ | ------------------------------------------------------------------------------------------------------- |
| `telemetry.enabled`       | bool   | `false`            | Enable the OTel SDK                                                                                     |
| `telemetry.exporter`      | string | `"none"`           | Exporter backend: `none`, `prometheus`, `otlp`                                                          |
| `telemetry.otlp_endpoint` | string | `""`               | gRPC endpoint for the OTLP exporter (e.g. `localhost:4317`). Only used when `exporter: otlp`.           |
| `telemetry.otlp_insecure` | bool   | `false`            | Disable TLS for the OTLP gRPC connection. Only set `true` in development / private-network deployments. |
| `telemetry.service_name`  | string | `"owncord-server"` | OTel `service.name` resource attribute                                                                  |

> **Local development:** Run `make otel-up` (from `Server/`) to start Jaeger + Prometheus via Docker (compose file in `deploy/docker/`).
> Jaeger UI: `http://localhost:16686` — Prometheus UI: `http://localhost:9090`

### Plugins (`plugins`)

Controls the Wazero WASM plugin runtime. Requires building with `-tags wazero`. When disabled, no plugins are loaded; plugin admin lifecycle endpoints return `503 Service Unavailable` and the plugin list endpoint returns an empty list.

| Key                      | Type     | Default          | Description                                                                                                                                                                       |
| ------------------------ | -------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugins.enabled`        | bool     | `false`          | Enable plugin loading at startup                                                                                                                                                  |
| `plugins.directory`      | string   | `"data/plugins"` | Directory scanned for plugin packages on startup. Must not be or contain `server.data_dir`, `upload.storage_dir` or `backup.dir`, and in a container sits under `server.data_dir` |
| `plugins.max_memory_mb`  | int      | `64`             | Maximum WASM linear memory per plugin (megabytes)                                                                                                                                 |
| `plugins.cpu_budget_ms`  | int      | `100`            | Maximum CPU time per plugin invocation (milliseconds)                                                                                                                             |
| `plugins.http_allowlist` | string[] | `[]`             | Reserved, no effect: no plugin capability makes outbound requests. Still accepted (hostnames only) so existing `config.yaml` files load.                                          |

### GIF Picker (`gif`)

Powers the client's GIF picker. The server proxies the Klipy API so the key
never ships in the desktop bundle — the client only ever calls
`/api/v1/gif/*` on its own server.

**Disabled by default.** With no `gif.api_key` set, `/api/v1/gif/*` returns
`503 GIF_DISABLED` and clients hide their GIF button. Nothing else changes.

| Key           | Type   | Default | Description                                                                                    |
| ------------- | ------ | ------- | ---------------------------------------------------------------------------------------------- |
| `gif.api_key` | string | `""`    | Klipy API key. Get one at [partner.klipy.com](https://partner.klipy.com). Empty = feature off. |

> **Treat this as a credential.** Prefer `OWNCORD_GIF_API_KEY` (or a secrets
> manager) over writing it into `config.yaml`, and rotate it if it has ever
> been exposed to a client build.

### Link previews (`link_previews`)

The server fetches a link in a new message once and keeps the card text in the database and a shrunk thumbnail on disk under `<data_dir>/link-previews/`. Thumbnails are stored by content hash, so the same image is kept once.

| Key                                   | Type | Default | Description                                                                                                                                                                                          |
| ------------------------------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `link_previews.enabled`               | bool | `true`  | Fetch links in new messages and keep their previews. `false` stops fetching only; stored previews stay and the thumbnail sweep still runs, so turning it off reclaims disk down to the cap.          |
| `link_previews.thumbnail_cache_mb`    | int  | `512`   | Cap on the thumbnails kept on disk. When it is passed, the thumbnails shown longest ago are deleted first. `0` keeps no thumbnails. A negative value falls back to the default with a warning.       |
| `link_previews.thumbnail_unused_days` | int  | `30`    | A thumbnail nothing has shown for this many days is deleted, whatever the cap says. Cards no message names are pruned on the same clock, but never within 7 days of their last use. Range 1 to 3650. |

### Logging (`logging`)

Controls server log verbosity. The level gates both stdout and the in-memory
ring buffer that backs the admin panel's live log view.

| Key                      | Type   | Default  | Description                                                                                                                                |
| ------------------------ | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `logging.level`          | string | `"info"` | Minimum level logged: `debug`, `info`, `warn`, `error`. Empty = `info`; an unrecognised value falls back to `info` with a startup warning. |
| `logging.history_days`   | int    | `7`      | Days of logs saved to `<data_dir>/logs` for the Logs page's History tab. `0` saves nothing.                                                |
| `logging.history_max_mb` | int    | `200`    | Cap on the saved log files' total size. The oldest files are deleted first.                                                                |

An administrator can switch the running server to `debug` for 15 minutes from
the admin panel's Logs page without editing this file or restarting:
the level reverts to the configured one when the window elapses. This does not
change `config.yaml`, so a restart returns to `logging.level`.

Saved logs survive a restart. The server writes every line the live view shows,
already redacted the same way, to `<data_dir>/logs/owncord-YYYY-MM-DD.log`
(one JSON object per line), starting a new file each day (UTC) and whenever a
file reaches 50 MB. The Logs page's **History** tab searches them on the
server by time range, level and text. Backups do not include them. If the
folder cannot be written, the server logs one warning and stops saving until
the next day; the live view keeps working.

### Moderation (`moderation`)

How long report content and moderation actions are kept. The `reports` row
itself is never deleted: it records the outcome, for `VIEW_AUDIT_LOG` holders
and for unlinking after an account is erased. Only the report's content is
deleted after the window.

| Key                                | Type | Default | Description                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `moderation.report_retention_days` | int  | `180`   | Days after a report closes before its evidence snapshot, internal notes and free-text detail are deleted; the row stays. `0` = never prune content. Open reports (not yet closed) are never touched. A negative value falls back to the default with a warning.                                     |
| `moderation.action_retention_days` | int  | `90`    | Days after `acknowledged_at` (a warning) or `expires_at`/`lifted_at` (a timeout) before the row retires, unless an appeal references it or it still owns a voice mute. `0` = never retire. Ban, kick and removal rows are never touched. A negative value falls back to the default with a warning. |

### Roles that gain a permission on upgrade

A migration that adds a permission bit grants it only to the default roles
that are still exactly as they shipped. A role that was renamed or had its
permissions edited gets nothing, so after upgrading, grant the bit by hand in
the admin panel's role grid to the roles that should have it:

| Bit                | Granted automatically to                                    | Migration |
| ------------------ | ----------------------------------------------------------- | --------- |
| `MODERATE_MEMBERS` | the untouched default Moderator role                        | 048       |
| `MANAGE_NICKNAMES` | the untouched default Moderator role (Admin already has it) | 078       |

Migration 078 also clears `MANAGE_NICKNAMES` from every role other than the
Owner, the untouched Admin and the untouched Moderator, so only the intended
roles hold it until you grant it. A renamed Admin role loses it too, so tick
it again on that role. "Manage Nicknames" lets a role change the
nickname of any member it outranks.

### Admin attention panel (`attention`)

Warning floors for the Dashboard's attention panel. The server samples
each signal once a minute. The first disk level shows at once and a stopped
dispatch loop as soon as it is seen; any other disk or rate level must hold for two samples to raise
or clear, a raised rate clears only below half its threshold, and a disk
warning clears only 10% above its floor. Each rate learns a baseline over ten samples,
skipping the first measured minute (the resume burst after a restart), and
then raises at this floor or three times that baseline, whichever is higher.
During those ten samples reconnects raise nothing, while writer wait and
delivery raise at the floor and learn only samples at or below it, so
pressure present at boot is raised rather than learned. Critical disk is
`server.min_free_disk_mb`. The panel also reports the previous run's exit
(`last_exit`), read from the boot marker `data/boot.json`: a run that
was killed or crashed rather than shut down cleanly warns, a clean restart
clears it, and a first start with no marker is unknown. It also reports the
served TLS certificate's expiry (`certificate`): for a self-signed or manual
certificate a warning inside 21 days and critical inside 7; for an ACME
certificate a warning once a third of its renewal window (min(lifetime/3, 30
days) before expiry) has passed unrenewed and critical two thirds in, so 20
and 10 days for a 90-day certificate; and unknown with TLS off or before
ACME's first handshake. Attention state stays
on the server: it is served
only to holders of `VIEW_DIAGNOSTICS` (which `ADMINISTRATOR` also passes)
through `GET /admin/api/attention` and is not exported to telemetry. Below each key's minimum the default applies, with a
warning.

| Key                                | Type | Default | Description                                                                                                                                                                                                                              |
| ---------------------------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attention.disk_warn_free_mb`      | int  | `1024`  | Warn when free space on the data volume is below this many MiB. `0` (or a value at or below `server.min_free_disk_mb`) leaves only the critical level at `server.min_free_disk_mb`; with both at `0` disk space is shown as not checked. |
| `attention.writer_wait_ms_per_min` | int  | `5000`  | Warn when requests spend more than this many ms per minute queueing for the single SQLite writer.                                                                                                                                        |
| `attention.reconnects_per_min`     | int  | `30`    | Warn when clients resume sessions faster than this.                                                                                                                                                                                      |
| `attention.delivery_drops_per_min` | int  | `1`     | Warn when hub broadcast drops, per-channel topic sheds and send-queue overflow disconnects together exceed this rate. Low-priority typing and presence drops are not counted.                                                            |

## Changing settings from the admin panel

The owner, or a role holding `MANAGE_CONFIG`, can change most settings from the
**Server configuration** page in the admin panel, without editing `config.yaml` or opening a shell. The page
writes its values to a JSON file beside the database,
`<server.data_dir>/config-overrides.json`, owned and readable only by the
server's user (mode `0600`).

Precedence, lowest to highest:

1. Compiled defaults.
2. `config.yaml`.
3. Admin-panel overrides (`config-overrides.json`).
4. `OWNCORD_*` environment variables.

The panel is newer, more specific intent than the file, so it wins. The
environment still wins over the panel because it is how a deployment pins a
value: a key set through the environment is shown as locked on the page, and a
save to it is refused (the value would lose at the next boot). An override
takes effect at the next server start; the page offers **Restart now** once
something is pending. The boot log names each overridden key, never its value.

### Restarting from the panel

The page also has a **Restart server** button. It works even with nothing
pending, for example after you edit `config.yaml` on the host. **Restart now**
and **Restart server** open the same dialog. It warns that everyone connected
is disconnected for a moment, and says how this server comes back. It then
waits for the server and reloads the panel.

How the server comes back follows `server.restart_mode`:

- **Docker:** the server exits and the container's restart policy starts it.
  The shipped `docker-compose.yml` sets `restart: unless-stopped`. A container
  run by hand needs `--restart unless-stopped`.
- **systemd or NSSM:** the server exits and the service manager starts it.
- **No supervisor found, or `restart_mode: spawn`:** the server starts its own
  replacement.
- **`restart_mode: supervised` but no supervisor found:** the dialog warns
  that the server may stay stopped.

Other rules:

- The confirm button is disabled while the page has unsaved edits, because
  they would not apply. Save or discard them first.
- Only the Owner or a role holding `MANAGE_CONFIG` can restart
  (`POST /admin/api/restart`).
- A restart is refused while an update or a backup restore is running.
- Only one restart is accepted per run. A second request gets
  `409 RESTART_PENDING`.
- Each restart writes a `server_restart_requested` audit entry naming who
  asked.

### What the page covers

Almost every key is on the page. Each row shows a plain-language name (the
`config.yaml` key beside it), a one-line description, the recommended value and
what changing it affects; this copy ships with the server
(`Server/config/overrides_copy.go`). The four secrets (`gif.api_key`,
`github.token`, `voice.livekit_api_key`, `voice.livekit_api_secret`) are
write-only: the page shows whether one is configured and never sends the value
back. A secret whose rule allows empty (`gif.api_key`, `github.token`) also
offers a **Clear value** button, which sets it to the empty string and turns the
feature off; the LiveKit credentials require a value and offer no such button.
A key whose wrong value could lock you out or move the data the server
runs on (`server.port`, `tls.mode`, `tls.domain`, `server.restart_mode`,
`server.admin_allowed_cidrs`, `server.trusted_proxies`, the
database/backup/uploads/plugins paths, the TLS cert/key/cache paths and the
executed `voice.livekit_binary`) asks for a typed confirmation, and the server
runs its own checks on the configuration the next boot would use before saving.
The update source (`github.owner`, `github.repo`) and the host-only
diagnostics (`server.pprof_*`) are changed here too.

These keys stay off the overrides file:

- `server.bind_address`: a wrong address would take the panel offline, so
  set it in `config.yaml` or the environment.
- `server.data_dir`, shown read-only: the overrides file, and the TOTP,
  erasure and VAPID keys, live inside it. See [Moving
  `server.data_dir`](#moving-serverdata_dir).
- `upload.blocked_extensions` and `upload.allowed_extensions`, which already
  have live rows on the **Settings** page; this page links there.
- `voice.livekit_metrics_url`: set it in `config.yaml` or the environment.
- `voice.restrict_data_publishing`: a voice grant rule read once at start-up,
  set in `config.yaml` or the environment.

`server.name` is likewise not offered a second time: the **Settings** page owns
it and this page links there.

A hand-edited `config-overrides.json` is tolerated: a key the panel does not
own is ignored with a warning rather than preventing the server from starting.

Secrets set from the panel live in the same `0600` `config-overrides.json`, so
treat that file like `config.yaml` in backups; it is never returned, logged or
written to the audit log. The full-archive export already ships it beside
`config.yaml`.

### If a panel change locks you out

A wrong port, TLS mode, admin allowlist, trusted-proxies list, path or restart
mode can put the panel out of reach. `chatserver config reset-overrides` drops
the saved panel settings so `config.yaml` and the environment apply again. Run
it with the server stopped: it takes the database's process lock and refuses
while a server is running. It never writes `config.yaml`, and it
prints the names of the keys it removed, never their values, and the full path
of the overrides file it checked.

It finds the file the same way the server does, so run it the way you run the
server. On bare metal, run it from the server's working directory (where
`config.yaml` is) with the same `OWNCORD_SERVER_DATA_DIR` and
`OWNCORD_DATABASE_PATH` values, if you set them. For a bare `docker run`, pass
the same `-e` flags as the server container. If the path it prints is not the
one you expected, it was looking in the wrong place.

```bash
chatserver config reset-overrides                  # the settings that can lock you out
chatserver config reset-overrides server.port tls.mode   # only the named keys
chatserver config reset-overrides --all            # every saved panel setting
```

- With no arguments it removes the saved values of the lockout-capable keys:
  the ones the panel asks you to confirm by typing the key name (`server.port`,
  `tls.mode`, `tls.domain`, `server.admin_allowed_cidrs`,
  `server.trusted_proxies`, `server.restart_mode`, and the path and certificate
  keys). Tuning values and the write-only secrets stay.
- With key names it removes only those keys. A name that is not a
  panel-editable key is refused.
- `--all` removes the whole file. If the file cannot be parsed, it is renamed
  to `config-overrides.json.unreadable-<UTC time>` instead of deleted, because
  it can hold secrets. Without `--all`, the command refuses an unparseable file
  and says so.
- Resetting `server.admin_allowed_cidrs` returns to the `config.yaml` value, or
  to the default private ranges when `config.yaml` has none. It never leaves an
  empty list that `config.yaml` did not ask for.

In Docker the entrypoint is the server binary, so the image needs no shell.
Stop the server first, then run the command against the same volume:

```bash
docker compose stop owncord
docker compose run --rm --no-deps owncord config reset-overrides
docker compose start owncord
```

With a bare `docker run`, stop the server container and pass the same volume
and image tag:

```bash
docker run --rm -v owncord-data:/app/data \
  ghcr.io/j3vb/owncord-server:<same tag> config reset-overrides
```

Without the command, you can still edit `<data_dir>/config-overrides.json` on
the host with the server stopped: delete the offending key, or the whole file.
The file is plain JSON keyed by the dotted config key.

Without touching the file: set the matching `OWNCORD_*` variable (for example
`OWNCORD_SERVER_PORT=8443` or
`OWNCORD_SERVER_ADMIN_ALLOWED_CIDRS=127.0.0.0/8`). The environment always wins
over the panel. Then reach the panel through an SSH tunnel
(`ssh -L 8443:127.0.0.1:8443 host`) and reset the key there.

With `server.restart_mode: supervised` and no supervisor, the server exits at
the next restart and nothing starts it again. Start it by hand, then fix the
key.

Moving the database or uploads from the panel only points the server at a copy
you made. Make that copy from a backup (Backups → download, then restore at the
new path) or with the server stopped. Anything written after the copy stays in
the old location; resetting the key returns to it.

### Moving `server.data_dir`

`server.data_dir` cannot be changed from the panel. The overrides file lives
inside it, so a panel override would move the server away from the file that
holds the override, and the new directory would generate a fresh TOTP key, so
every existing 2FA secret (the owner's included) could no longer be decrypted.
In Docker it is the `owncord-data` volume, and a move needs a shell copy
anyway, so the panel would add risk and save no work. To move it:

1. Stop the server.
2. Copy the whole directory, including `totp.key`, `erasure.key`,
   `push_vapid.key` and `config-overrides.json`, to the new location.
3. Set `server.data_dir` in `config.yaml`, or `OWNCORD_SERVER_DATA_DIR`.
4. Start the server. If you moved the database, uploads, certificates,
   backups or plugins too, point their separate keys at the moved files.

### Moving a misplaced database

`database.path` and `server.data_dir` may contain `#`, `?` or `%`. Version 3.0.0
and older stopped reading such a path at the first `#` or `?`, and read `%` plus
two hex digits as one character. With `/srv/my#chat/data/chatserver.db` they kept
the database in `/srv/my`. A relative path, such as the default, is only affected
by its own characters, not by those of the folder the server runs in.

A server that finds its database in such a place refuses to start, changes
nothing, and names both files in the log. To fix it:

1. Stop every OwnCord server that uses the file the log names.
2. Move that file to the configured path, and its `-wal` and `-shm` files, if they
   exist, along with it under the new name (`/srv/my-wal` becomes
   `/srv/my#chat/data/chatserver.db-wal`). Leaving the `-wal` file behind can
   lose the newest messages. An empty file at the configured path can be replaced.
3. Start the server.

If two servers used the same file, copy it to each of them first, then move the
original somewhere else. If the file belongs to another server and this one is new,
let that server move it first, or give this one a path without these characters.

Sometimes the log says the configured path holds a database too. That happens when
a backup was restored with an older version, which never used it, or when an older
version was started again after the move. The log shows when each was last changed.
Keep a copy of both, stop the server, and choose:

- **The other file has the data you want:** move the database at the configured
  path, with its `-wal` and `-shm` files, somewhere safe, then follow the steps
  above.
- **The configured path has the data you want, and the other file is a later or
  earlier state of the same server:** leave both where they are and make an empty
  file beside the configured one, with `.path-confirmed` added to its name
  (`chatserver.db.path-confirmed`; replace it if it exists). The server takes the
  records of accounts deleted since from the other file. After that start you can
  move the other file away.
- **The configured path has the data you want, and the other file started out
  empty or belongs to something else:** move the other file, with its `-wal` and
  `-shm` files, somewhere else first. Do not make the empty file: accounts deleted
  there would be deleted here too, by their number. If `server.data_dir` has such
  a character too and leads to yet another place (`/srv/b` for `/srv/b#2/data`),
  move the file there away as well.

The server asks again when the other file changes later.

Records of deleted accounts that ended up in the database file are moved to
`erasure/markers.sqlite` at the next start by themselves.

To go back to version 3.0.0 or older, stop the server and look at the place where
that version expects the database (`/srv/my` in the example). Move any file there,
with its `-wal` and `-shm` files, somewhere else first, because SQLite would mix an
old `-wal` file into your database. Then move your database there with its own
`-wal` and `-shm` files.

SQLite options after a `?` need `database.path` written as a `file:` URI, in which
`#`, `?` and `%` in the path itself are written as `%23`, `%3F` and `%25`.

## Key index (generated)

<!-- gendocs:config:start -->

Generated from the `yaml` tags of `config.Config` by `cd Server && go run -tags otel,wazero ./cmd/gendocs` — do not edit by hand; `make docs-verify` fails when it drifts, and the tool exits non-zero when a key is documented nowhere above. 85 keys.

| Key                                         | Documented in                           |
| ------------------------------------------- | --------------------------------------- |
| `attention.delivery_drops_per_min`          | Admin attention panel (`attention`)     |
| `attention.disk_warn_free_mb`               | Admin attention panel (`attention`)     |
| `attention.reconnects_per_min`              | Admin attention panel (`attention`)     |
| `attention.writer_wait_ms_per_min`          | Admin attention panel (`attention`)     |
| `backup.dir`                                | Backups (`backup`)                      |
| `database.max_readers`                      | Database (`database`)                   |
| `database.path`                             | Database (`database`)                   |
| `database.type`                             | Database (`database`)                   |
| `event_persistence.batch_flush_ms`          | Event Persistence (`event_persistence`) |
| `event_persistence.batch_size`              | Event Persistence (`event_persistence`) |
| `event_persistence.enabled`                 | Event Persistence (`event_persistence`) |
| `event_persistence.pruner_interval_minutes` | Event Persistence (`event_persistence`) |
| `event_persistence.replay_cold_limit`       | Event Persistence (`event_persistence`) |
| `event_persistence.replay_ring_size`        | Event Persistence (`event_persistence`) |
| `event_persistence.retention_hours`         | Event Persistence (`event_persistence`) |
| `gif.api_key`                               | GIF Picker (`gif`)                      |
| `github.owner`                              | GitHub / Updates (`github`)             |
| `github.repo`                               | GitHub / Updates (`github`)             |
| `github.token`                              | GitHub / Updates (`github`)             |
| `link_previews.enabled`                     | Link previews (`link_previews`)         |
| `link_previews.thumbnail_cache_mb`          | Link previews (`link_previews`)         |
| `link_previews.thumbnail_unused_days`       | Link previews (`link_previews`)         |
| `logging.history_days`                      | Logging (`logging`)                     |
| `logging.history_max_mb`                    | Logging (`logging`)                     |
| `logging.level`                             | Logging (`logging`)                     |
| `moderation.action_retention_days`          | Moderation (`moderation`)               |
| `moderation.report_retention_days`          | Moderation (`moderation`)               |
| `plugins.cpu_budget_ms`                     | Plugins (`plugins`)                     |
| `plugins.directory`                         | Plugins (`plugins`)                     |
| `plugins.enabled`                           | Plugins (`plugins`)                     |
| `plugins.http_allowlist`                    | Plugins (`plugins`)                     |
| `plugins.max_memory_mb`                     | Plugins (`plugins`)                     |
| `push.contact`                              | Web Push (`push`)                       |
| `push.enabled`                              | Web Push (`push`)                       |
| `push.subscription_ttl_days`                | Web Push (`push`)                       |
| `security.auth_rate_limit_multiplier`       | Security (`security`)                   |
| `security.expensive_auth_concurrency`       | Security (`security`)                   |
| `server.admin_allowed_cidrs`                | Server (`server`)                       |
| `server.allowed_origins`                    | Server (`server`)                       |
| `server.bind_address`                       | Server (`server`)                       |
| `server.browser_client_enabled`             | Server (`server`)                       |
| `server.data_dir`                           | Server (`server`)                       |
| `server.livekit_webhook_allowed_cidrs`      | Server (`server`)                       |
| `server.max_ws_connections`                 | Server (`server`)                       |
| `server.metrics_allowed_cidrs`              | Server (`server`)                       |
| `server.min_free_disk_mb`                   | Server (`server`)                       |
| `server.name`                               | Server (`server`)                       |
| `server.port`                               | Server (`server`)                       |
| `server.pprof_block_profile_rate`           | Server (`server`)                       |
| `server.pprof_enabled`                      | Server (`server`)                       |
| `server.pprof_mutex_profile_fraction`       | Server (`server`)                       |
| `server.reachability_report_enabled`        | Server (`server`)                       |
| `server.restart_mode`                       | Server (`server`)                       |
| `server.trusted_proxies`                    | Server (`server`)                       |
| `server.waf_crs_mode`                       | Server (`server`)                       |
| `server.waf_enabled`                        | Server (`server`)                       |
| `server.waf_paranoia_level`                 | Server (`server`)                       |
| `telemetry.enabled`                         | Telemetry / OpenTelemetry (`telemetry`) |
| `telemetry.exporter`                        | Telemetry / OpenTelemetry (`telemetry`) |
| `telemetry.otlp_endpoint`                   | Telemetry / OpenTelemetry (`telemetry`) |
| `telemetry.otlp_insecure`                   | Telemetry / OpenTelemetry (`telemetry`) |
| `telemetry.service_name`                    | Telemetry / OpenTelemetry (`telemetry`) |
| `tls.acme_cache_dir`                        | TLS (`tls`)                             |
| `tls.cert_file`                             | TLS (`tls`)                             |
| `tls.domain`                                | TLS (`tls`)                             |
| `tls.key_file`                              | TLS (`tls`)                             |
| `tls.mode`                                  | TLS (`tls`)                             |
| `upload.allowed_extensions`                 | Uploads (`upload`)                      |
| `upload.blocked_extensions`                 | Uploads (`upload`)                      |
| `upload.import_max_mb`                      | Uploads (`upload`)                      |
| `upload.max_size_mb`                        | Uploads (`upload`)                      |
| `upload.storage_dir`                        | Uploads (`upload`)                      |
| `upload.user_quota_mb`                      | Uploads (`upload`)                      |
| `voice.advertise_internal_ip`               | Voice / LiveKit (`voice`)               |
| `voice.auto_download_livekit`               | Voice / LiveKit (`voice`)               |
| `voice.livekit_api_key`                     | Voice / LiveKit (`voice`)               |
| `voice.livekit_api_secret`                  | Voice / LiveKit (`voice`)               |
| `voice.livekit_binary`                      | Voice / LiveKit (`voice`)               |
| `voice.livekit_metrics_url`                 | Voice / LiveKit (`voice`)               |
| `voice.livekit_url`                         | Voice / LiveKit (`voice`)               |
| `voice.livekit_version`                     | Voice / LiveKit (`voice`)               |
| `voice.node_ip`                             | Voice / LiveKit (`voice`)               |
| `voice.quality`                             | Voice / LiveKit (`voice`)               |
| `voice.restrict_data_publishing`            | Voice / LiveKit (`voice`)               |
| `voice.udp_port`                            | Voice / LiveKit (`voice`)               |

<!-- gendocs:config:end -->

## Environment Variable Overrides

You can override any config key with an environment variable. The name starts
with `OWNCORD_`.

**Format:** `OWNCORD_<SECTION>_<KEY>`, in capitals. The first `_` after the
prefix stands for the dot between section and key. For example,
`server.port` becomes `OWNCORD_SERVER_PORT`. The two sections with an
underscore in their name keep it: `OWNCORD_EVENT_PERSISTENCE_<KEY>` and
`OWNCORD_LINK_PREVIEWS_<KEY>`. This works for **every** key. The
table below is only a sample.

**Values:**

- A list key takes a comma-separated list. For example,
  `OWNCORD_SERVER_TRUSTED_PROXIES=10.0.0.2/32,10.0.0.3/32` is two entries.
  Spaces around each entry are trimmed.
  Blank entries are dropped. A value that is empty (or only commas and spaces)
  is ignored with a start-up warning, and the list keeps its `config.yaml` or
  default value: a blank variable can neither lock you out of the admin panel
  nor switch its address allowlist off. To clear a list, set it to `[]` in
  `config.yaml`.
- Every other key takes one value of its own type.
- A value of the wrong type stops the server at start-up, naming the variable.
  It is never silently changed or ignored.

**YAML types are exact.** Write `port: 8443`, never `port: "8443"`. The quoted
form is text, not a number, and stops start-up with the file, the line and the
value. The same goes for true/false: `"true"` is not `true`. Only quote values
that are meant as text, such as `tls.domain` or a version number.

| Environment Variable                        | Config Path                         |
| ------------------------------------------- | ----------------------------------- |
| `OWNCORD_SERVER_PORT`                       | `server.port`                       |
| `OWNCORD_SERVER_NAME`                       | `server.name`                       |
| `OWNCORD_SERVER_DATA_DIR`                   | `server.data_dir`                   |
| `OWNCORD_SERVER_MIN_FREE_DISK_MB`           | `server.min_free_disk_mb`           |
| `OWNCORD_SERVER_RESTART_MODE`               | `server.restart_mode`               |
| `OWNCORD_DATABASE_PATH`                     | `database.path`                     |
| `OWNCORD_TLS_MODE`                          | `tls.mode`                          |
| `OWNCORD_TLS_CERT_FILE`                     | `tls.cert_file`                     |
| `OWNCORD_TLS_DOMAIN`                        | `tls.domain`                        |
| `OWNCORD_UPLOAD_MAX_SIZE_MB`                | `upload.max_size_mb`                |
| `OWNCORD_UPLOAD_STORAGE_DIR`                | `upload.storage_dir`                |
| `OWNCORD_UPLOAD_USER_QUOTA_MB`              | `upload.user_quota_mb`              |
| `OWNCORD_PUSH_ENABLED`                      | `push.enabled`                      |
| `OWNCORD_PUSH_SUBSCRIPTION_TTL_DAYS`        | `push.subscription_ttl_days`        |
| `OWNCORD_PUSH_CONTACT`                      | `push.contact`                      |
| `OWNCORD_VOICE_LIVEKIT_API_KEY`             | `voice.livekit_api_key`             |
| `OWNCORD_VOICE_LIVEKIT_API_SECRET`          | `voice.livekit_api_secret`          |
| `OWNCORD_VOICE_LIVEKIT_URL`                 | `voice.livekit_url`                 |
| `OWNCORD_VOICE_NODE_IP`                     | `voice.node_ip`                     |
| `OWNCORD_VOICE_ADVERTISE_INTERNAL_IP`       | `voice.advertise_internal_ip`       |
| `OWNCORD_VOICE_QUALITY`                     | `voice.quality`                     |
| `OWNCORD_GITHUB_TOKEN`                      | `github.token`                      |
| `OWNCORD_EVENT_PERSISTENCE_ENABLED`         | `event_persistence.enabled`         |
| `OWNCORD_EVENT_PERSISTENCE_RETENTION_HOURS` | `event_persistence.retention_hours` |
| `OWNCORD_TELEMETRY_ENABLED`                 | `telemetry.enabled`                 |
| `OWNCORD_TELEMETRY_EXPORTER`                | `telemetry.exporter`                |
| `OWNCORD_TELEMETRY_OTLP_ENDPOINT`           | `telemetry.otlp_endpoint`           |
| `OWNCORD_TELEMETRY_SERVICE_NAME`            | `telemetry.service_name`            |
| `OWNCORD_PLUGINS_ENABLED`                   | `plugins.enabled`                   |
| `OWNCORD_PLUGINS_DIRECTORY`                 | `plugins.directory`                 |
| `OWNCORD_GIF_API_KEY`                       | `gif.api_key`                       |
| `OWNCORD_SERVER_BROWSER_CLIENT_ENABLED`     | `server.browser_client_enabled`     |
| `OWNCORD_SERVER_WAF_ENABLED`                | `server.waf_enabled`                |
| `OWNCORD_DATABASE_TYPE`                     | `database.type`                     |
| `OWNCORD_TELEMETRY_OTLP_INSECURE`           | `telemetry.otlp_insecure`           |
| `OWNCORD_LOGGING_LEVEL`                     | `logging.level`                     |
| `OWNCORD_MODERATION_REPORT_RETENTION_DAYS`  | `moderation.report_retention_days`  |

## Example config.yaml

The best example is the file the server writes itself. On first start, it
writes `config.yaml` into its working folder, with comments.
That template lives in `Server/config/defaults.go` (`defaultYAML`).

`Server/config.yaml.example`, which the Docker quick start copies, is an exact
copy of that template. A test keeps them identical
(`TestConfigExampleMatchesGeneratedTemplate` in
`Server/config/parity_test.go`).

## See Also

- [Deployment Guide](deployment.md) — running a server for real
- [LiveKit Setup](livekit-setup.md) — voice and video setup
- [Quick Start](quick-start.md) — getting started
