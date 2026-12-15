# OwnCord Server (Go)

Go 1.27, module `github.com/J3vb/OwnCord/Server`. Key deps: chi (HTTP),
go.yaml.in/yaml/v3 (config), sqlc-generated SQLite layer, LiveKit server SDK,
coraza WAF, prometheus.

## Layout

- `api/` REST handlers · `ws/` WebSocket hub · `auth/` sessions/TOTP ·
  `permissions/` role checks · `service/` domain logic shared by both entry points
- `db/` hand-written query wrappers; `db/dbgen/` is generated (see `db-change`)
- `cmd/` executable tooling, one `package main` per subdirectory:
  `genprotocol/` (protocol constants from `protocol/schema.json`), `gendocs/`
  (the index blocks in `docs/`; run as `go run -tags otel,wazero ./cmd/gendocs`),
  `seed/` (dev database: `go run ./cmd/seed -confirm-dev`; `-profile alpha`
  feeds `testdata/snapshots/v1.2.0-alpha.4.sqlite`, regenerated only
  deliberately, per its README), `dbinventory/` (the `db`-importer table for
  `docs/architecture/server-boundaries.md`), `notices/` (the admin panel's
  gitignored third-party notices, run by release.yml and the Dockerfile before
  `go build`), `loadscale/` and `voiceprobe/` (load-baseline.yml's scale
  driver and voice relay-delay probe). `scripts/` holds shell/JS tooling only.
- `admin/` web admin panel · `updater/` self-update + signature verification ·
  `plugin/` WASM plugin runtime (`-tags wazero`) · `telemetry/` OTel (`-tags otel`)
- `safefetch/` is the one bounded boundary for fetching content the server did
  not choose: the GIF proxy, Web Push dispatch, and the external-content broker
  (`externalcontent/`, which serves the browser client's external images and
  embeds, and the link previews in `unfurl/`). A new outbound content path
  adopts it rather than reaching for `http.Client`.
- `syncutil/` lock helpers that gain deadlock detection under `-tags deadlock`

## Guardrails (Go)

- **No naked returns.** Every `return` names its values, even in a function
  with named results. A naked return hides which value is live at that point.
  `nakedret` fails one at any function length (`max-func-lines: 0`).
- **Wrap every error you pass up with `%w`:** `fmt.Errorf("<op>: %w", err)`
  for context, `fmt.Errorf("%w: <detail>", ErrX)` for a sentinel. Callers
  use `errors.Is`/`errors.As`. `errorlint` fails `%v`/`%s` on an error and
  `==` on a wrapped one (docs/code-style.md, "Error wrapping").
- **Every new goroutine takes a `context.Context` and exits on `ctx.Done()`.**
  Bounded work gets `context.WithTimeout`/`WithDeadline` with its `cancel`
  deferred; a long-lived loop takes its owner's lifecycle context
  (`ws/event_persister.go`'s `go p.run(ctx)` is the pattern). A bare
  `go func() { … }()` with no context and no exit path is a leak. In `api`,
  `admin`, `service` and `ws`, `invariants/request_path_go.go` fails any `go`
  statement not inventoried in `GoAllow`; elsewhere review rejects it.
  `contextcheck` fails a dropped or replaced context.

## Gotchas

- Build tags gate whole files, so all four variants must compile: default,
  `-tags otel`, `-tags wazero`, `-tags otel,wazero`. Tests must also pass under
  `-race` and under `-tags deadlock`. The `ci-check` skill runs all of them.
- `admin/static/` (the admin panel: `index.html`, `admin.css`, and classic
  scripts under `js/` with no build step) is server-owned. Text-level
  invariants are locked by `admin/perm_grid_test.go`,
  `admin/panel_wiring_test.go` and `admin/emoji_section_test.go`,
  execution-level ones by `Client/tests/contract/` (Go has no JS engine). Do
  not rewrite that contract test as a regex. Its CSP is `script-src 'self'`:
  no inline `<script>` or `on*=` handler; a control names a handler registered
  in `ACTIONS` (`js/core.js`) through `data-action`.
- `ws` is the hub: broadcast fan-out, per-client send queues, replay, and voice
  state all interact under several locks. Sequenced frames share one per-client
  FIFO because clients ack only `max(seq)` — a frame that skips the queue, or a
  seq allocated for a frame that is then dropped, is silently unrecoverable.
- Every WebSocket frame's handler runs under a 10 s deadline (`ws/command_deadline.go`),
  and a failure after it expires answers `REQUEST_TIMEOUT` meaning "not applied". Keep
  that true: a handler's post-commit work (audit, mention badges, push, broadcasts)
  must run on `context.WithoutCancel(ctx)`, never on the frame's context, and a new
  handler that pairs a write with a LiveKit or plugin call is declared `"deadline": "exempt"`
  (with a reason) on its `client_to_server` entry in `protocol/schema.json`.
- A new REST route needs one row in `api/route_facts_*.go` (`public.go`, `admin.go`,
  `member.go`): auth, deadline (`.exempt(reason)` for a stream or long-running route),
  WAF body (`.skipWAF(reason)`), and `.optional(family)` if a config or build tag mounts
  it. Nothing else lists routes: the posture, deadline and WAF-skip tests, the request
  deadline's exempt table and the `docs/api.md` route index all read the table. A
  public row can only shrink (a product decision, `docs/trust-model.md` first); a
  webhook route needs a row under `/api` and `/api/v1`. Mounting a route does not add
  the row for you: `TestRouteFacts_*` fail until you do.
- `ws` tests are parallel by default (`paralleltest`, `tparallel`). A test that
  sets package-level state (a hook, a timeout var, the default logger) or counts
  goroutines stays serial with `//nolint:paralleltest // <what it touches>`.
  `invariants/ws_parallel_state.go` fails a parallel test that reaches such a write, through helpers too.
- Prefer the standard library. `syncutil` exists so lock usage is uniform and
  detectable; do not hand-roll around it. `Server/invariants/` enforces this
  at `go test` time; exceptions are greppable via `grep -rn "invariant:allow" Server/`.
- Only `db/` and `service/` import `db` freely. Any other production file that
  imports it needs a row in `invariants/db_import_boundary.go` (`DBImportAllow`)
  with a disposition and reason; that list only shrinks. New persistence goes
  behind a service, not into a handler. Each service takes the interface it
  declares beside its type (`blockStore` in `service/block.go`); `Store` is
  only their union, and only `service.New` takes it
  (`service/datastore_consumers_test.go` also pins each service's method
  count). A new call adds a line to that service's interface. New REST
  response DTOs live in `api` or `service`, not `db/models.go`;
  `service/datastore_ratchet_test.go` pins the `Store` surface and the
  `models.go` json tags, so lower the pin when you shrink them.
- Only `permissions/` calls the raw permission bit helpers (`HasPerm`,
  `HasAnyPerm`, `HasServerPerm`, `HasAdmin`, `EffectivePerms`,
  `EffectiveChannelPerms`). Everywhere else resolves a `permissions.Subject`
  and asks the predicate that owns the property (`CanViewChannel`,
  `CanAdmitSession`, `CanSendMessage`, `CanType`, `CanJoinVoice`,
  `CanPassChannelPassword`, `CanModerateVoice`), one predicate per security
  property. Older call sites are frozen by symbol in
  `invariants/authz_chokepoint.go` (`AuthzResidueAllow`) at their exact helper
  calls: a row is an inventory, not a licence, so a second raw call inside a
  listed function still fails. That list only shrinks too.

## Coverage floor

`coverage-floor.json` holds the aggregate floor, one floor per core package
(`ws`, `service`, `permissions`, `auth`, `db`, `api`; the script exits 2 if one
is missing) and floors for other packages worth pinning (`clientip`,
`origincheck`, `safefetch`, `ws/voicestate` and more). A key is the exact
package directory, so `ws` does not cover `ws/voicestate`. `db/dbgen` and
`cmd/` are excluded, spelled without a trailing slash (`cmd`, not `cmd/`). CI checks it in
the `Server Coverage Floor` job over the merged profile of the two Linux race
runs (local commands: the `ci-check` skill's `references/details.md`).

**Ratchet.** A floor is the **lowest Linux figure observed** for that package,
truncated to 0.1, **minus 0.1 where the package varied between runs** — `ws`
and the aggregate do vary, because a few `-race` branches in `ws` are
timing-dependent. The script prints only the packages it has floors for; for
a new one, read `go test -cover`'s figure in the race job logs, which is
rounded rather than truncated, so take 0.1 off it. A PR that raises a figure raises that floor in the same PR;
the number in the file is what the branch measured, not a stale one. Nobody
lowers a floor without a hold-point (HP) entry recording why. The floors track
Linux only; on Windows the script reports `aggregate` and `ws` under floor, by
design.
