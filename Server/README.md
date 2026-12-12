# OwnCord Server

The OwnCord server is a Go program. It serves a REST API and a WebSocket
connection over a SQLite database. Voice and video go through LiveKit. It is a
single binary (`chatserver`) that creates its own `config.yaml` on first start.

For the detail agents and maintainers need (rules, build tags, gotchas), read
[CLAUDE.md](CLAUDE.md). For running a server as an operator, read
[docs/quick-start.md](../docs/quick-start.md).

For a task-to-code map across the server, client, native code and admin panel,
start with [Starting a change](../docs/contributing.md#starting-a-change).

## Folder map

| Folder                  | What is in it                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.go`               | Entry point. Also the offline subcommands: `healthcheck`, `token`, `restore`, `config` and `owner-recovery`.                                                                          |
| `token_cli.go`          | `chatserver token`: mint, list and revoke API tokens.                                                                                                                                 |
| `restore_*.go`          | `chatserver restore`: put a `.db` backup or a `.zip` archive back (`restore_archive*.go` is the archive path).                                                                        |
| `config_cli.go`         | `chatserver config reset-overrides`: drop settings saved from the admin panel.                                                                                                        |
| `owner_recovery_cli.go` | `chatserver owner-recovery`: one-time recovery credential for a locked-out owner.                                                                                                     |
| `offline_args.go`       | Parses and dispatches the offline subcommands before the server starts.                                                                                                               |
| `api/`                  | REST handlers.                                                                                                                                                                        |
| `ws/`                   | WebSocket hub: fan-out, send queues, replay and voice state.                                                                                                                          |
| `auth/`                 | Sessions, passwords and TOTP.                                                                                                                                                         |
| `permissions/`          | Role and permission checks. The only place that reads raw permission bits.                                                                                                            |
| `service/`              | Domain logic shared by the REST and WebSocket entry points.                                                                                                                           |
| `db/`                   | Hand-written query wrappers over SQLite.                                                                                                                                              |
| `db/dbgen/`             | **Generated** by sqlc. Do not edit. Use the `db-change` skill.                                                                                                                        |
| `migrations/`           | SQL migrations. They only go forward.                                                                                                                                                 |
| `rollback/`             | Hand-run SQL that reverses later migrations, and the order to run it in.                                                                                                              |
| `config/`               | Loads `config.yaml` and environment overrides.                                                                                                                                        |
| `storage/`              | Validates and stores file uploads.                                                                                                                                                    |
| `admin/`                | The web admin panel (`admin/static/`, plain JS, no build step).                                                                                                                       |
| `updater/`              | Self-update and signature checks.                                                                                                                                                     |
| `plugin/`               | WASM plugin runtime. The real sandbox needs build tag `wazero`; the default build has a stub.                                                                                         |
| `telemetry/`            | OpenTelemetry. The SDK wiring needs build tag `otel`; the default build has a stub.                                                                                                   |
| `safefetch/`            | The one bounded path for outbound fetches of content the server did not choose.                                                                                                       |
| `invariants/`           | Tests that enforce architecture rules, such as the `db` import boundary.                                                                                                              |
| `cmd/`                  | Extra programs: `genprotocol`, `gendocs`, `dbinventory`, `seed`, `smoke`, `notices` (third-party licence file), `loadscale` (load driver) and `voiceprobe` (voice relay delay probe). |
| `scripts/`              | Shell and JS tooling: coverage floor, Docker smoke, k6 and load scripts.                                                                                                              |
| `testdata/`             | Test fixtures, including the SQLite snapshots.                                                                                                                                        |
| `internal/app/`         | Server wiring and start-up, called from `main.go`.                                                                                                                                    |
| `internal/alphasnap/`   | Gives tests a private copy of the committed alpha dataset.                                                                                                                            |
| `internal/archivebin/`  | Pulls one executable out of a downloaded release archive, for the updater and LiveKit download.                                                                                       |
| `internal/timering/`    | The fixed ring of timed samples the stats samplers share.                                                                                                                             |
| `httperr/`              | Standard JSON error reply for handlers outside `api` and `admin`. `codes.go` is **generated**.                                                                                        |
| `webclient/`            | Embeds the browser client bundle served when `server.browser_client_enabled` is on.                                                                                                   |
| `invitepage/`           | Embeds the page an `https` invite link opens (`/invite/<code>`).                                                                                                                      |

Small helper packages, all imported by the packages above:

| Package            | What it does                                                                          |
| ------------------ | ------------------------------------------------------------------------------------- |
| `clientip/`        | Works out the real client IP of a request, behind trusted proxies.                    |
| `origincheck/`     | Decides whether a browser `Origin` may reach an endpoint (WS, voice, setup, files).   |
| `logctx/`          | A `slog` handler that adds request context to every log record.                       |
| `syncutil/`        | Mutex types that detect deadlocks under `-tags deadlock`.                             |
| `stackutil/`       | Goroutine stack capture that is safe to log, and panic helpers.                       |
| `diskutil/`        | Free disk space for a path, per operating system.                                     |
| `netclass/`        | Classifies an IP address by how far it can be reached. Opens no socket.               |
| `metrics/`         | Small in-process counters that work without the OpenTelemetry SDK.                    |
| `dbtime/`          | The two timestamp text layouts the database stores, and a reader for either.          |
| `redact/`          | Strips credentials from strings before they are logged or traced.                     |
| `imgthumb/`        | Scales images down to a bounding box, for upload and link preview thumbnails.         |
| `sysstats/`        | CPU and memory of this process and machine, with a reader per operating system.       |
| `lkstats/`         | Reads a LiveKit server's Prometheus page for the admin Dashboard's LiveKit card.      |
| `livekitproc/`     | Runs the companion `livekit-server` process: config, download, restart, health.       |
| `externalcontent/` | Fetches previews, oEmbed titles and images for browser clients, through `safefetch/`. |
| `unfurl/`          | Builds link preview cards: a worker pool fetches each new link in a sent message.     |
| `linkpreview/`     | Stores those cards: text in SQLite, thumbnails as files in the data folder.           |
| `linkwire/`        | Only the wire shape of a card, so `db` and `linkpreview` need not import each other.  |

These helpers stay at the top level on purpose. Moving them would change every
import path.

Other notable files at this level: `.env.example`, `Dockerfile`, `docker-compose.yml`,
`config.yaml.example`, `livekit.yaml.example`, `Makefile`, `sqlc.yaml` and
`coverage-floor.json`. The local tracing and metrics stack (`make otel-up`) lives in
`deploy/docker/`.

## Run it

You need Go 1.27 (see [docs/contributing.md](../docs/contributing.md#prerequisites)).
From this folder:

```bash
CGO_ENABLED=0 go build -o chatserver -ldflags "-s -w -X main.version=dev" .
./chatserver            # reads config.yaml in the working directory
./chatserver --help     # lists the subcommands
```

On Windows, build with `go build -o chatserver.exe -ldflags "-s -w -X main.version=dev" .`.
[docs/quick-start.md](../docs/quick-start.md) has the full first-run steps.

To fill a development database, run `go run ./cmd/seed -confirm-dev`.

## Test it

From this folder:

```bash
make test           # go test -race -timeout 20m ./...
make test-deadlock  # go test -tags deadlock -count=1 ./...
go test ./...       # quick run
```

CI also builds four tag variants: default, `-tags otel`, `-tags wazero` and
`-tags otel,wazero`. To run the main server CI checks from the repository
root, use `npm run check:server`.

Other `make` targets (`sqlc-generate`, `protocol-generate`, `docs-verify` and
more) are listed in [docs/contributing.md](../docs/contributing.md#server-go)
and at the top of the [Makefile](Makefile).
