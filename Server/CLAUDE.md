# OwnCord Server (Go)

Go 1.27, module `github.com/J3vb/OwnCord/Server`. Key deps: chi (HTTP),
go.yaml.in/yaml/v3 (config), sqlc-generated SQLite layer, LiveKit server SDK,
coraza WAF, prometheus.

## Layout

- `api/` REST handlers · `ws/` WebSocket hub · `auth/` sessions/TOTP ·
  `permissions/` role checks · `service/` domain logic shared by both entry points
- `db/` hand-written query wrappers; `db/dbgen/` is generated (see `db-change`)
- `cmd/` executable tooling, one `package main` per subdirectory —
  `cmd/genprotocol/` regenerates the protocol constants from `protocol/schema.json`,
  `cmd/seed/` fills a dev database (`go run ./cmd/seed -confirm-dev`; add
  `-profile alpha` for the deterministic B3-7 dataset behind
  `Server/testdata/snapshots/v1.2.0-alpha.4.sqlite` — regenerate that snapshot
  only deliberately, per its README),
  `cmd/dbinventory/` prints the `db`-importer table for
  `docs/architecture/server-boundaries.md` (exits 1 on an unlisted importer).
  `cmd/gendocs/` rewrites the route, table and config-key index blocks in
  `docs/` and must be run as `go run -tags otel,wazero ./cmd/gendocs`
  (`make docs-verify` fails on drift).
  `cmd/notices/` writes the admin panel's third-party notices
  (`admin/static/third-party-notices.json`, gitignored) from the modules the
  binary compiles; release.yml and the Dockerfile run it before `go build`.
  `scripts/` holds shell/JS tooling only; no Go entry point lives there
- `admin/` web admin panel · `updater/` self-update + signature verification ·
  `plugin/` WASM plugin runtime (`-tags wazero`) · `telemetry/` OTel (`-tags otel`)
- `safefetch/` the one bounded outbound-content boundary (C-09 clauses 2-6).
  Every server fetch of content the server did not choose goes through it —
  the GIF proxy, Web Push dispatch and the external-content broker
  (`externalcontent/`, which serves the browser client's external images and
  embeds, and the server-side link previews in `unfurl/`). A new outbound
  content path adopts it rather than reaching for `http.Client`
- `syncutil/` lock helpers that gain deadlock detection under `-tags deadlock`

## Gotchas

- Build tags gate whole files, so all four variants must compile: default,
  `-tags otel`, `-tags wazero`, `-tags otel,wazero`. Tests must also pass under
  `-race` and under `-tags deadlock`. The `ci-check` skill has the commands.
- `admin/static/` (the admin panel: `index.html`, `admin.css`, and classic
  scripts under `js/` with no build step) is server-owned, and its invariants
  are locked from two places: text-level ones from `admin/perm_grid_test.go`,
  `admin/panel_wiring_test.go` and `admin/emoji_section_test.go`,
  execution-level ones from `Client/tests/contract/` — Go has no JS engine, so
  a Go port could only grep. Do not "fix" that split by rewriting the contract
  test as a regex. Its CSP is `script-src 'self'`: no inline `<script>` or
  `on*=` handler; a control names a handler registered in `ACTIONS`
  (`js/core.js`) through `data-action`.
- `ws` is the hub: broadcast fan-out, per-client send queues, replay, and voice
  state all interact under several locks. Sequenced frames share one per-client
  FIFO because clients ack only `max(seq)` — a frame that skips the queue, or a
  seq allocated for a frame that is then dropped, is silently unrecoverable.
- Every WebSocket frame's handler runs under a 10 s deadline (`ws/command_deadline.go`),
  and a failure after it expires answers `REQUEST_TIMEOUT` meaning "not applied". Keep
  that true: a handler's post-commit work (audit, mention badges, push, broadcasts)
  must run on `context.WithoutCancel(ctx)`, never on the frame's context, and a new
  handler that pairs a write with a LiveKit or plugin call joins the exempt set.
- Prefer the standard library. `syncutil` exists so lock usage is uniform and
  detectable; do not hand-roll around it. `Server/invariants/` enforces this
  at `go test` time; exceptions are greppable via `grep -rn "invariant:allow" Server/`.
- Only `db/` and `service/` import `db` freely. Any other production file that
  imports it needs a row in `invariants/db_import_boundary.go` (`DBImportAllow`)
  with a disposition and reason — the B3 inventory, which only shrinks. New
  persistence goes behind a service, not into a handler.
  Each service takes the interface it declares beside its type (`blockStore` in
  `service/block.go`); `Store` is only their union, and only `service.New` takes
  it (`service/datastore_consumers_test.go`, which also pins each service's
  method count). A new call adds a line to that service's interface. New REST
  response DTOs live in `api` or `service`, not `db/models.go`.
  `service/datastore_ratchet_test.go` pins the `Store` surface and the
  `models.go` json tags; lower the pin when you shrink them.
- Only `permissions/` calls the raw permission bit helpers (`HasPerm`,
  `HasAnyPerm`, `HasServerPerm`, `HasAdmin`, `EffectivePerms`,
  `EffectiveChannelPerms`). Everywhere else resolves a `permissions.Subject`
  and asks the predicate that owns the property (`CanViewChannel`,
  `CanAdmitSession`, `CanSendMessage`, `CanType`, `CanJoinVoice`,
  `CanPassChannelPassword`, `CanModerateVoice`) — one predicate per security property, so a call site
  cannot re-derive half a rule. The residue that predates B2-5 is listed by
  symbol in `invariants/authz_chokepoint.go` (`AuthzResidueAllow`) with a
  class, a reason, and the exact helper calls it is frozen at — a row is an
  inventory, not a licence for the function, so a second raw call inside a
  listed one still fails. That list only shrinks too.

## Coverage floor

`coverage-floor.json` holds the aggregate floor and one floor per core package
(`ws`, `service`, `permissions`, `auth`, `db`); `db/dbgen` and `cmd/` are
excluded there because they are generated or entry points, and an exclusion is
spelled without a trailing slash (`cmd`, not `cmd/`). CI checks it in the
`Server Coverage Floor` job, over the merged profile of the two Linux race
runs. Locally, from `Server/`:

```bash
go test -race ./... -coverprofile=coverage.out -cover
bash scripts/coverage-floor.sh coverage.out
```

**Ratchet.** A floor is the **lowest Linux figure observed** for that package,
truncated to 0.1, **minus 0.1 where the package varied between runs** — `ws`
and the aggregate do vary, because a few `-race` branches in `ws` are
timing-dependent and move four or so statements per run. A PR that raises a
figure raises that floor in the same PR; the number in the file is what the
branch measured, not a stale one. Nobody lowers a floor without a hold-point
(HP) entry recording why. Coverage also differs between the Linux and Windows
legs, so the floors track the Linux figure and the check runs only there — on
Windows the script will report `aggregate` and `ws` under floor, by design.
