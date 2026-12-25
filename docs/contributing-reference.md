# Contributor reference

The full detail behind [Contributing](contributing.md): every command, the
git hooks, how CI picks its jobs, the test tiers and the dependency rules.
Most changes never need this page.

## Generated code

Never hand-edit these. CI fails on drift, and the next run of the generator
discards your edit. `npm run generate` from the root runs all four generators.

| Generated                                                                                         | Source of truth                                                      | How to regenerate                                     |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `Server/db/dbgen/`                                                                                | `Server/db/queries/sqlite/*.sql`, `Server/migrations/`               | `cd Server && make sqlc-generate`                     |
| `Server/ws/message_types.go`, `Server/httperr/codes.go` **and** `Client/src/lib/protocolTypes.ts` | `protocol/schema.json`                                               | `cd Server && make protocol-generate`                 |
| `Client/src/lib/net/wireShapes.ts`, `Client/src/lib/net/restShapes.ts`                            | `Client/src/lib/wire*.ts` payload types, `lib/net/restReplies.ts`    | `cd Client && npm run gen:wire`                       |
| `gendocs:*` blocks in `docs/api.md`, `docs/schema.md`, `docs/server-configuration.md`             | `Server/api/route_groups.go`, `Server/migrations/`, `Server/config/` | `cd Server && go run -tags otel,wazero ./cmd/gendocs` |

## Commands

### Root commands (one entry point)

Run these from the repository root. They call the per-stack commands listed
further down. They are a convenience, not a replacement. None of them needs
`make`, and they work the same on Windows and Linux. macOS is not a supported target.

| Command                       | What it does                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm run bootstrap`           | `npm ci` in all three package roots                                                                             |
| `npm run check`               | CI's static, unit and drift gates for docs, hygiene, server, client and Rust                                    |
| `npm run check:server`        | Server only: four build variants, vet, race tests, deadlock pass, lint, generated-output drift                  |
| `npm run check:client`        | Client only: typecheck, lint, knip, mutation-shard check, quarantine check, tests with coverage, bundle budgets |
| `npm run check:rust`          | Tauri backend: `cargo fmt --check`, `cargo test --lib` and clippy                                               |
| `npm run check:docs`          | Doc counts and citations, the migrations check, and the findings ledger render                                  |
| `npm run check:hygiene`       | Prettier, shellcheck, actionlint and the script self-tests the Repository Hygiene job runs                      |
| `npm run format`              | Prettier over the whole repository, `gofmt -w` over the server, `cargo fmt` over the Rust code                  |
| `npm run generate`            | Regenerate protocol constants, the sqlc query layer, and the generated doc blocks                               |
| `npm run release:preflight`   | `check`, plus a client production build                                                                         |
| `node scripts/run.mjs --list` | Print the exact command every task runs, and where                                                              |

`npm run check` does not run the Playwright suites, `govulncheck`, `npm audit`
or the coverage-floor scripts. CI runs those.

Some tools CI installs may be missing on your machine: `golangci-lint`, `sqlc`,
`shellcheck`, `actionlint` and `gofmt`. The root commands skip them and print
why, instead of failing.

**Working on the server only? You never need Node.** Each root command prints
the command it runs and the folder it runs in. Those are the commands in the
next section, and running them directly is just as correct.

### Server (Go)

Run these from `Server/`.

| Command                                                   | What it does                            |
| --------------------------------------------------------- | --------------------------------------- |
| `go build -o chatserver.exe -ldflags "-s -w" .`           | Build the server binary (Windows)       |
| `CGO_ENABLED=0 go build -o chatserver -ldflags "-s -w" .` | Build the server binary (Linux)         |
| `go build -tags otel .`                                   | Build with the OpenTelemetry SDK        |
| `go build -tags wazero .`                                 | Build with the Wazero plugin runtime    |
| `go test ./...`                                           | Run all server tests                    |
| `go test ./api/ -run TestName`                            | Run one package, or one test by name    |
| `go test ./... -cover`                                    | Run server tests with coverage          |
| `go test -race ./...`                                     | Run server tests with the race detector |

**Make targets** (run from `Server/`):

| Command                  | What it does                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `make test`              | Run the tests the way CI does (`-race`, 20 minute timeout)                         |
| `make test-deadlock`     | Run the deadlock-detection pass CI also runs (`-tags deadlock`)                    |
| `make fuzz`              | Fuzz every `Fuzz*` target, one at a time (local only, 30 s each by default)        |
| `make sim`               | Long run of the seeded hub simulation (20 seeds at 10,000 steps)                   |
| `make bench-baseline`    | Record the benchmark baseline (local only, never gated)                            |
| `make cover`             | Per-package coverage (what CI uploads) and a function summary                      |
| `make cover-all`         | Cross-package coverage, the honest number. Also lists 0.0% functions               |
| `make sqlc-install`      | Install the pinned sqlc version into `$GOBIN`                                      |
| `make sqlc-generate`     | Regenerate the Go query layer in `db/dbgen/`                                       |
| `make sqlc-verify`       | Fail if the committed `db/dbgen/` output is stale (used by CI)                     |
| `make protocol-generate` | Regenerate the WebSocket message constants (Go and TS) from `protocol/schema.json` |
| `make protocol-verify`   | Fail if the committed protocol constants are stale (used by CI)                    |
| `make docs-generate`     | Regenerate the `gendocs` blocks in `docs/`                                         |
| `make docs-verify`       | Fail if the generated doc blocks are stale                                         |
| `make otel-up`           | Start Jaeger (traces) and Prometheus (metrics) in Docker for OTel work             |
| `make otel-down`         | Stop and remove those OTel containers                                              |

### Client (Tauri v2)

Run these from `Client/`.

**Build and dev**

| Command                      | What it does                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                | Start the Vite dev server with hot reload (alias for `dev:desktop`)                                                   |
| `npm run dev:desktop`        | Vite dev server with the Tauri overlay (`vite.config.desktop.ts`)                                                     |
| `npm run build`              | TypeScript check and Vite production build (alias for `build:desktop`)                                                |
| `npm run build:desktop`      | TypeScript check and production build of the Tauri target                                                             |
| `npm run build:budget`       | Scratch `--manifest` build into `dist-budget/` (input to `check:budgets`)                                             |
| `npm run check:budgets`      | Bundle budget gate: gzip ceilings in `bundle-budgets.json`, plus the growth against `origin/dev` as a warning         |
| `npm run preview`            | Serve the production build with `vite preview`                                                                        |
| `npm run tauri dev`          | Launch the Tauri app in dev mode                                                                                      |
| `npm run tauri build`        | Build the release installer (NSIS on Windows, AppImage and deb on Linux)                                              |
| `npm run screenshots:readme` | Retake the four README images in `.github/images/` from a real server with demo data (about 3 minutes; not run by CI) |

**Linux build prerequisite: native voice.** The Linux client links LiveKit's
Rust SDK (`livekit`). Its `webrtc-sys` crate compiles C++ against Chromium's
own libc++. So it needs **clang 21 or newer** and a prebuilt **libwebrtc**
(about 148 MB to download, about 800 MB unpacked). GCC does not work.

Run this in each shell you build from, before any Linux Rust build
(`cargo test`, `cargo clippy`, `tauri build`):

```bash
eval "$(Client/scripts/linux-webrtc-toolchain.sh)"
```

How the script finds a compiler:

1. If `CC` and `CXX` are both set, it uses them. Both must be clang 21 or newer,
   or it stops with an error.
2. Otherwise it uses an installed `clang++-21`, or a `clang++` that reports
   version 21 or newer.
3. Only if neither exists does it install clang-21 from apt.llvm.org. It does
   this once, system-wide, and only on the Debian and Ubuntu releases
   apt.llvm.org publishes. Elsewhere, install clang 21 or newer yourself.

It downloads libwebrtc and the CUDA headers (for NVIDIA hardware H.264) once
into `~/.cache/owncord-linux-webrtc`. After pulling this change, run
`cargo clean -p webrtc-sys` once so the crate rebuilds with them. It prints the
settings (`CC`, `CXX`, `LK_CUSTOM_WEBRTC`) for the current shell only, so a new
terminal needs the `eval` again. In CI it writes them to `$GITHUB_ENV`. CI
caches the libwebrtc folder and installs clang fresh on each run.

Windows client builds and server-only work need none of this. Design and
reasons: [docs/architecture/voice-e2ee.md](architecture/voice-e2ee.md).

**Linux build prerequisite: camera.** The Linux client captures the camera
with GStreamer (`src-tauri/src/native_voice/camera.rs`). So a Linux Rust build
also needs the GStreamer development headers:

```bash
sudo apt-get install -y libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
```

The GStreamer runtime libraries already come with WebKitGTK. The `.deb`
declares them and the camera plugins, and the AppImage bundles its own. Only
the `-dev` headers are an extra build-time need. They matter only on the same
Linux Rust builds that compile `webrtc-sys`. Every CI Linux job that builds the
client installs them, and `scripts/checks/check-workflow-guards.mjs` fails a workflow
whose Tauri build step leaves them out.

**Tests**

`npm test` takes about 3 minutes and `npm run check:client` about 6 to 7 on a
typical cloud Linux machine. `make test` in `Server/` takes about 16 to 17.
`npm test` prints many jsdom `Not implemented` lines for media. They are
expected.

The browser suites (`test:browser` and every `test:e2e*`) need Chromium. Run
`npx playwright install chromium` in `Client/` once first. CI uses
`scripts/ci/playwright-install.sh`.

| Command                         | What it does                                                 |
| ------------------------------- | ------------------------------------------------------------ |
| `npm test`                      | Run all vitest tests (unit, integration and contract)        |
| `npx vitest run <file>`         | Run one test file, e.g. `tests/unit/settings-search.test.ts` |
| `npm run test:unit`             | Unit tests only                                              |
| `npm run test:integration`      | Integration tests only                                       |
| `npm run test:contract`         | Cross-component contract tests only                          |
| `npm run test:coverage`         | All vitest tests with a coverage report                      |
| `npm run test:watch`            | Vitest watch mode                                            |
| `npm run test:browser`          | Vitest browser-mode tests                                    |
| `npm run test:e2e`              | Playwright E2E, full suite (mocked Tauri)                    |
| `npm run test:e2e:smoke`        | Playwright smoke subset (mocked Tauri)                       |
| `npm run test:e2e:prod`         | Playwright E2E against a production build                    |
| `npm run test:e2e:ui`           | Playwright UI mode                                           |
| `npm run test:e2e:admin`        | Playwright E2E against a real Go server and the admin SPA    |
| `npm run test:e2e:fullstack`    | Playwright E2E against a real server and real media          |
| `npm run test:e2e:soak`         | Long-session soak against a real server (about an hour)      |
| `npm run test:e2e:native`       | Playwright E2E against the real Tauri exe over CDP           |
| `npm run test:e2e:native-voice` | Linux native-voice interop against a local LiveKit server    |
| `npm run test:e2e:artifact`     | Installed release artifact smoke (CI only)                   |
| `npm run test:e2e:build-server` | Build the Go server the real-server suites use               |
| `npm run test:mutate`           | Stryker mutation testing                                     |
| `npm run test:mutate:dry`       | Stryker dry run (no mutations applied)                       |

**Mutation testing in CI.**

- **On a PR:** CI runs a narrow mutation check on `src/lib/permissions.ts`
  (`Client/tests/mutation/stryker.ci.config.mjs`). It is a step in Client Static Checks. It
  runs only when a PR touches that file, its unit test or the Stryker configs.
- **Nightly:** the full client baseline is the sharded `mutation` job in
  `.github/workflows/nightly-test-depth.yml`. It covers the base config's
  surface. The shards are computed, not listed: `Client/tests/mutation/packShards.mjs`
  packs the surface into shards of about `targetMinutes` of mutation work from the
  per-file minutes in `Client/tests/mutation/shard-costs.json` and the area rules
  in `Client/tests/mutation/shardAreas.mjs`. A new source file needs no edit: it
  lands in its area with a cost estimated from its lines. To prove a fix on some
  shards in CI, dispatch it on `dev` with `-f shards=<name>,<name>` (that run
  skips the full score). To run one shard locally (names are `<area>-<n>`, for
  example `livekit-3`; `node scripts/list-mutation-shards.mjs` prints them all):

  ```bash
  cd Client
  STRYKER_SHARD=livekit-3 npx stryker run tests/mutation/stryker.shard.config.mjs
  ```

- **Which shards run.** Full runs (every shard, and the full-surface score the
  release gate counts) happen on Sunday and Wednesday nights (UTC) and on a manual
  dispatch with no `shards` input. Other nights run only the shards holding a file
  changed since the last full night began (a changed test counts for the sources it
  names or imports) plus one rotating shard, and are not counted by the gate. A
  change to the lockfile, a Stryker or Vitest config, `tests/helpers/` or
  `tests/mutation/`, or a history the script cannot read, runs everything.
  `Client/scripts/list-mutation-shards.mjs` holds the rules. Before a release,
  dispatch a full run on the exact code.
- `Client/scripts/check-mutation-shards.mjs` proves the shards together cover
  the whole surface, hold no file twice and stay under a per-shard ceiling. It
  runs in Client Static Checks on every PR.
- To refresh the costs from a nightly run (when a shard nears its timeout, or
  after a large change), run
  `node scripts/update-mutation-costs.mjs --run <Nightly Test Depth run id> --overhead 5`
  in `Client/` (needs `gh`; `--summary` weights by mutant count when you have the
  run's `summary.json`). Commit the new `shard-costs.json`. Lowering
  `targetMinutes` there makes shards smaller. A rename or delete needs no
  cost-file edit: entries for missing files are ignored.
- The measured score is recorded in `docs/archive/plans/b7-8-mutation-baseline-*.md`.

**Type checking and linting**

| Command                     | What it does                                                            |
| --------------------------- | ----------------------------------------------------------------------- |
| `npm run typecheck`         | Full typecheck (all sources)                                            |
| `npm run typecheck:build`   | Typecheck the build config only                                         |
| `npm run typecheck:e2e`     | Typecheck the E2E tests (`tsconfig.e2e.json`)                           |
| `npm run check:admin-types` | Check the Server-owned admin panel (`checkJs`, shrink-only baseline)    |
| `npm run lint`              | oxlint (warnings denied), the import-cycle check, then ESLint on `src/` |
| `npm run lint:fix`          | ESLint auto-fix                                                         |
| `npm run lint:ox`           | oxlint only. Any warning under `Client/src/` fails                      |
| `npm run lint:cycles`       | Import-cycle check only                                                 |
| `npm run knip`              | Find dead code and unused exports                                       |

The client has no format script of its own. Prettier is set up once at the
repository root, so run `npm run format` from the root.

### Android

The Android app is the same client and Rust crate, built by Tauri into an APK.
The Gradle project is committed under `Client/src-tauri/gen/android/`; edit it
there (the manifest, `app/build.gradle.kts`), never regenerate it with
`tauri android init`, which would overwrite those edits.
`app/build.gradle.kts` also lifts libraries Tauri's own Android module brings
in at an older version (Jackson, in its `constraints` block); each says when
it can go, and each needs a row in `Client/scripts/third-party-notices.mjs`.

- **Get an APK:** every PR that touches the client source or the Rust shell
  runs the `Android APK` job in CI. It builds a signed arm64 APK and uploads it
  as the `owncord-android-<sha>` artifact (kept 14 days) on the run's Summary
  page. Runs from a fork or from Dependabot have no signing secrets, so they
  build an unsigned APK as a compile check and upload nothing. The same job
  runs the Kotlin unit tests (Robolectric) once per SDK level listed in
  `app/src/test/resources/robolectric.properties`, on Java 21, then Android
  Lint (`:app:lintArm64Debug`, configured in the `lint` block of
  `app/build.gradle.kts`). Any Lint error fails the job, including a call to
  an API above minSdk 28 without an `SDK_INT` check (`NewApi`, `InlinedApi`);
  the reports are uploaded as the `android-lint-<sha>` artifact.
  `app/lint-baseline.xml` lists accepted errors; it is empty and may only
  shrink: a new entry needs the `raise-baseline` label.
- **Started on an emulator:** `android-emulator-smoke.yml`, called by Nightly
  Test Depth and by `release.yml` (whose `publish` job needs it), builds the
  release APK for x86_64, installs it on an x86_64 emulator and fails unless
  the page renders and the app stays up with no crash or ANR
  (`scripts/ci/android-smoke.mjs`). On a failure the run keeps
  logcat, the UI tree and a screenshot as the `android-emulator-smoke-*`
  artifact.
- **Local development:** JDK 17, the Android SDK with an NDK, `ANDROID_HOME`
  and `NDK_HOME` set, and `rustup target add aarch64-linux-android` (add
  `x86_64-linux-android` for an emulator). Then `npx tauri android dev` from
  `Client/` runs the app on an emulator or a USB-connected phone against the
  vite dev server. Debug builds allow plain http so the phone can reach it.
- **Release builds** are signed in CI only, with a keystore kept in repository
  secrets. Never build a release APK locally for distribution, and never commit
  a keystore or `keystore.properties` (both are gitignored). `release.yml`'s
  `release-client-android` job publishes `OwnCord_<v>_arm64.apk` and its
  updater `.sig` on every release; the keystore must never change, or
  installed apps can no longer take an update.
- **Updates:** the app asks its server's client-update endpoint for the
  `android-aarch64-apk` target, checks the `.sig` with the desktop updater
  key, and opens Android's package installer
  (`update_commands/android.rs` and `ApkInstallerPlugin.kt`). Android always
  shows its own Install prompt for an app installed outside a store. The
  install permission is asked before the download; the verified APK stays in
  the cache `updates/` folder so a Retry reopens the installer without
  downloading again (`update_commands/apk_cache.rs`), and it is removed when a
  different offer replaces it or once the update has gone in. The installer
  and the permission page open only while the app is on screen.
- **Rust:** code that only exists on desktop (tray, unread badge, window
  helpers, game detection) is behind `#[cfg(desktop)]`. CI runs
  `cargo clippy --target aarch64-linux-android -- -D warnings`, so an item that
  is only used from desktop code needs the same gate.

### Git hooks (recommended)

The hooks in `.githooks/` catch the most common CI failures on your machine.
Turn them on once per clone, from the repository root:

```bash
npm run hooks:install    # runs: git config core.hooksPath .githooks
```

It also registers the findings-ledger merge driver (`scripts/merge-ledger.mjs`,
named in `.gitattributes`), so merging `dev` into a branch that added ledger
entries keeps both sides' entries instead of conflicting. If both sides took the
same new id, the branch's entry is renumbered and the driver prints the rename.

**`pre-commit`** looks only at staged files:

- Go files staged: `gofmt` and `go vet`.
- sqlc inputs staged: checks that `db/dbgen/` is up to date.
- `protocol/schema.json` staged: checks the generated protocol constants.
- Server routes, migrations or config staged: checks the generated doc blocks.
- Findings ledger staged: validates it.
- Any file staged: Prettier, when the root `node_modules` exists.
- Client TypeScript staged: oxlint (warnings denied under `Client/src/`) and
  `tsc --noEmit`.

**`pre-push`** compares your branch with `origin/dev` or `origin/main`,
whichever is nearer. It skips Markdown-only changes.

- Server changed: builds all four build-tag variants. Set
  `OWNCORD_PREPUSH_TESTS=1` to also run `go test -race ./...`.
- Client changed: client typecheck and type-aware ESLint.

To skip a hook, use `--no-verify` or set `OWNCORD_SKIP_HOOKS=1`. CI still
checks everything.

Neither hook needs `make`, and neither needs Node for the Go checks.

**`core.hooksPath` replaces your other hooks.** Once it is set, Git looks for
every hook in `.githooks/` and never in `.git/hooks/`. `.githooks/` has only
`pre-commit` and `pre-push`. So `hooks:install` silently turns off any other
hook you had in `.git/hooks/` (`post-commit`, `post-checkout`, and so on).
Nothing warns you. Either move that hook into `.githooks/` (it stays untracked,
so it stays yours), or skip `hooks:install` and run `npm run check` before you
push.

## How CI picks its jobs

- **Some jobs are skipped on a PR into `dev`.** The Server Docker Build and
  Tauri Full Build jobs run only for `main`. On a PR into `dev` they show as
  _skipped_. That is expected, not a failure.
- **Which other jobs run depends on your diff, but only on a PR into `dev`.**
  A plan or prose change runs neither the server jobs nor the browser suites.
  A change to `.github/`, `scripts/`, a lockfile, or any path the selector does
  not know runs everything. The rules, and the cross-boundary links behind
  them, are in [`scripts/ci-select.mjs`](../scripts/ci-select.mjs). Its unit
  tests run in the Repository Hygiene check. To see what your branch selects:

  ```bash
  git diff --name-status -M origin/dev...HEAD > "$TMPDIR/changed-paths.txt"
  node scripts/ci-select.mjs --paths-file "$TMPDIR/changed-paths.txt"
  ```

  That diff sees only committed work. Uncommitted changes give an empty list,
  and an empty list selects every capability. Commit first, or use
  `git diff --name-status -M origin/dev` (no `...HEAD`) to include tracked
  files you have changed but not committed. New untracked files are in neither
  form until you `git add` them.

  The file must hold `git diff --name-status` lines. A bare list of paths reads
  as no paths, and an empty or unreadable diff or an unknown path selects
  every capability. The selector prints one `name=true` or `name=false` line
  per name, then a last line that starts `ci-select: N path(s) ->` and holds
  the same answer as JSON. This is what each name runs:

  | Name          | CI job(s) it gates                                                                                                                                                                                                   | Run it locally                                                                           | Covered by `npm run check`?                                      |
  | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
  | `server`      | Server Lint & Invariants; Server Deadlock & Tag Tests; Server Race Tests (db, service, api), its shards and its Windows job; Server Coverage Floor; the steps of Server Build & Test (ubuntu-latest, windows-latest) | `npm run check:server`                                                                   | Yes, except the optional `golangci-lint` and `sqlc`; one OS only |
  | `client`      | Client Static Checks; Client Unit Tests; Client Unit Tests (half-hour time zone); Node policy (refused major)                                                                                                        | `npm run check:client`                                                                   | Mostly. Not run: the npm security audit and `typecheck:e2e`      |
  | `rust`        | Rust Unit Tests; Client Rust checks (Windows)                                                                                                                                                                        | `npm run check:rust`                                                                     | Yes, on your OS only. Linux also needs the WebRTC toolchain      |
  | `browser`     | Client E2E (Playwright); Client E2E (parity subset, blocking); Client E2E (Deck)                                                                                                                                     | In `Client/`: `npm run test:e2e:smoke`, `test:browser`, `test:e2e:prod`, `test:e2e:deck` | No                                                               |
  | `integration` | Client E2E (real server and media); Admin Panel E2E (real server)                                                                                                                                                    | In `Client/`: `npm run test:e2e:fullstack`, `npm run test:e2e:admin`                     | No                                                               |
  | `native`      | Client E2E (Windows native)                                                                                                                                                                                          | Windows only: `npm run test:e2e:native` in `Client/` after a Tauri build                 | No. No local equivalent off Windows                              |
  | `webclient`   | Client E2E (web portal)                                                                                                                                                                                              | In `Client/`: `npm run test:e2e:web`                                                     | No                                                               |
  | `android`     | Android APK (a signed arm64 build of the client). Gated by `Client/src/`, `Client/src-tauri/`, `Client/public/` and the client build configs; a test-only change skips it                                            | See [Android](#android). Needs the Android SDK and NDK                                   | No                                                               |
  | `workflows`   | Workflow Security Lint                                                                                                                                                                                               | `zizmor --offline .github/workflows/`                                                    | No. `actionlint` runs in `check:hygiene` if installed            |
  | `deps`        | Supply-chain Scan                                                                                                                                                                                                    | `osv-scanner` and `cargo deny`; see `osv-scanner.toml`                                   | No                                                               |
  | `permissions` | The "Permissions mutation hotspot" step of Client Static Checks                                                                                                                                                      | In `Client/`: `npx stryker run tests/mutation/stryker.ci.config.mjs`                     | No                                                               |
  | `changelog`   | The "Changelog gate" step of Server Build & Test (ubuntu-latest); Server Lint & Invariants                                                                                                                           | In `Server/`: `go test -count=1 -run TestBundledChangelog ./admin/`                      | Yes, as part of `check:server`                                   |

  Docs & Ledger Consistency and Repository Hygiene always run. So does
  Baseline Raise Label, from its own workflow (`baseline-label.yml`) on every
  PR into `dev` and on each label change: it fails when the PR loosens a
  baseline without the `raise-baseline` label
  ([Raising a baseline](contributing.md#raising-a-baseline-the-raise-baseline-label)).
  It never runs on a push, so release evidence does not ask for it. A skipped
  optional tool is a verification limitation, not a pass: `run.mjs` names it
  at the end of the task.

  A PR into `main` always runs every job. Release evidence needs every
  required check to pass on the tagged commit, so a skipped check would block
  the release. A **push to `dev`** makes sure every job has run on the
  squash-merged tree, which catches two PRs that are green alone but red
  together. When a green PR run already tested exactly those files (`dev` had
  not moved since), the push runs only the jobs that PR run left out; otherwise
  it runs them all. `scripts/ci/passed-tree.mjs` decides, and the run's summary
  links the PR run it counted. A change to a lockfile, a workflow or another
  file in a cache key always runs everything, so that `dev` saves the caches
  other PRs restore. While a `dev` → `main` release PR is open, a push to `dev`
  starts a second run for the PR update. That is accepted for that short window.

## Testing in detail

**Coverage floors.** Never lower a floor to make a change fit.

- **Client:** `Client/coverage-floor.json` holds every client floor: the
  totals (`aggregate` is statements, **95%** today; branches 90%,
  functions 93%, lines 96%) and per-glob floors for the voice E2EE,
  WebSocket, session, credential, identity and permission code, each over the
  files its glob matches taken together. `vitest.config.ts` turns them all into
  coverage thresholds through `Client/scripts/coverage-floors.mjs`, which
  refuses a missing floor or a glob that matches no source file.
  `Client/scripts/coverage-floor.sh` checks the statements floor again in CI.
  The totals are whole numbers with 0.2 to 0.8 points of headroom, because
  PRs merge to `dev` without rebasing on each other and two that each pass
  alone must not together drop `dev` below a floor. A glob floor is the CI
  figure truncated to 0.1; one whose figure CI does not print (it spans
  several files) is an estimate and sits 0.5 lower. A PR that raises a figure
  may raise its floor.
- **Server:** `Server/coverage-floor.json` sets an aggregate floor, a floor
  for each core package (`ws`, `service`, `permissions`, `auth`, `db`, `api`),
  which the script requires, and floors for further packages such as
  `clientip`, `origincheck`, `safefetch` and `ws/voicestate`. Ratchet rule:
  `Server/CLAUDE.md`. `Server/scripts/coverage-floor.sh` checks them in Server Coverage Floor,
  over the merged profile of the Linux race runs (Server Build & Test
  (ubuntu-latest) and the server race shards). It fails closed: an empty or unreadable profile exits 2
  instead of passing.
- A PR that raises coverage also raises the floor in the same PR. The rule is
  in `Server/CLAUDE.md`. Use `make cover-all` to see the honest cross-package
  number.

Write tests first where you can.

### Tiers

| Tier                              | Command                         | CI job                                                                             | Blocks merge?          |
| --------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| `Client/tests/unit`               | `npm run test:unit`             | Client Unit Tests                                                                  | yes                    |
| `Client/tests/integration`        | `npm run test:integration`      | Client Unit Tests                                                                  | yes                    |
| `Client/tests/contract`           | `npm run test:contract`         | Client Unit Tests                                                                  | yes                    |
| `Client/tests/browser`            | `npm run test:browser`          | Client E2E (Playwright)                                                            | yes                    |
| `Client/tests/e2e`                | `npm run test:e2e`              | Client E2E (Playwright)                                                            | yes                    |
| `Client/tests/e2e` (prod build)   | `npm run test:e2e:prod`         | Client E2E (parity subset, blocking)                                               | yes                    |
| `Client/tests/e2e` (Command Deck) | `npm run test:e2e:deck`         | Client E2E (Deck)                                                                  | yes                    |
| `Client/tests/e2e/native`         | `npm run test:e2e:native`       | Client E2E (Windows native)                                                        | yes                    |
| `Client/tests/e2e/native-voice`   | `npm run test:e2e:native-voice` | Rust Unit Tests                                                                    | yes                    |
| `Client/tests/e2e/artifact-smoke` | `npm run test:e2e:artifact`     | Desktop Artifact Smoke (`client-artifact-smoke.yml`, nightly and before `publish`) | no (gates the release) |
| `Client/tests/e2e/admin`          | `npm run test:e2e:admin`        | Admin Panel E2E (real server)                                                      | yes                    |
| `Client/tests/e2e/fullstack`      | `npm run test:e2e:fullstack`    | Client E2E (real server and media)                                                 | yes                    |
| `Server/**/*_test.go`             | `make test`                     | Server Build & Test                                                                | yes                    |
| `Client/src-tauri`                | `cargo test --lib`              | Rust Unit Tests                                                                    | yes                    |

On a PR, Client E2E (Playwright) always runs the smaller smoke set
(`npm run test:e2e:smoke`) against the Vite dev server. The full suite runs in
Client E2E (parity subset) against the production bundle.

`npm test`, not `npm run test:unit`, is the command that includes
`tests/contract`. CI runs it as `vitest run --coverage`, and
`npm run check:client` runs the same thing through `npm run test:coverage`.

### What belongs in `tests/contract`

A test is a **contract test** when its assertions read, import or run a file
owned by a _different top-level component_ (`Server/`, `Client/`, root
`protocol/`) from the one its test runner lives in. A comment that mentions
the other side does not count.

1. **Placement follows what can run it, not who owns it.** A contract test
   lives in the tier whose runtime can run or parse the file. If the owning
   component can run it, it stays in that component's own suite. For example,
   `Server/updater/tauri_key_contract_test.go` reads
   `Client/src-tauri/tauri.conf.json` and stays in Go. Go parses JSON fine, and
   the assertion is about a server constant.
2. **Ownership is shown in the name, never in the folder.** The file name and
   the top-level `describe` or `Test` name must name the owned file's path.
3. **A contract test may only live in a blocking tier.** A non-blocking job is
   not coverage. Blocking means the tier's CI job is in the required checks
   for `dev`, recorded in `docs/plans/b0-dev-branch-protection.sh` (the owner
   applies that list by running it). A job in
   `.github/workflows/ci.yml` that fails hard but is not on that list still
   blocks nothing. Every tier marked "yes" above is on it. The admin, real-media
   and Windows native jobs joined the list in #1563.
4. **`Client/` is one component.** Its TypeScript frontend and its thin Rust
   backend in `src-tauri/` are the same side of the boundary. So a
   `tests/unit` test that reads `src-tauri/tauri.conf.json` is an ordinary unit
   test. The same goes for a Go test that reads its own package's embedded
   files (`Server/admin/perm_grid_test.go`).

E2E tests couple at runtime, not through files, so they stay in `tests/e2e`.

If a tier ever gets its own runner, copy the empty-scope guard in
`Server/invariants/invariants_test.go`. It fails loudly when a configured
scope matches nothing, instead of passing on an empty set.

For what makes a good regression test, and the full list of local and CI test
lanes, see [testing-behavior.md](testing-behavior.md).

## Dependency policy in detail

These rules sit behind what the lockfiles already enforce. They were decided
on 2026-08-05.

- **Lockfiles are the authority.** `package-lock.json`, `go.sum` and
  `Cargo.lock` pin every transitive dependency. CI installs only from them
  (`npm ci`, and module or registry verification). Never use a bare
  `npm install` in CI or hooks. `package.json` keeps normal caret ranges.
  Pinning exact versions there would repeat the lockfile's job and turn every
  security patch into a manual edit.
- **Upgrades arrive as reviewed PRs, not silent drift.** Dependabot runs
  weekly for each ecosystem and package root (`.github/dependabot.yml`).
  - Each one opens a single grouped PR, so families with exact peer pins
    (such as `vitest` and `@vitest/*`, or `@stryker-mutator/*`) move together.
  - Major version updates are ignored everywhere. A human adopts a major
    deliberately, after reading the changelog.
  - `target-branch: dev` covers version updates only. Dependabot _security_
    updates always open against the default branch (`main`). Before you close
    one, open a matching PR against `dev` and track it. The weekly grouped
    update ignores majors and some packages, so it may never ship the fix.
- **Security checks run in CI** when the matching part of the repository
  changes:
  - `npm audit --omit=dev --audit-level=high` in Client Static Checks. It
    covers shipped dependencies only. Dev-tool advisories are triaged in the
    workflow comment instead of blocking on pins that cannot be fixed.
  - `govulncheck` for Go, in Server Build & Test.
  - `osv-scanner` over every lockfile and `cargo-deny` for Rust, in the
    Supply-chain Scan job, when a manifest or lockfile changes.
  - `osv-scanner` over the Gradle dependencies the Android build resolves, in
    Android APK and the release Android build, and over the server image's
    contents (the bundled LiveKit binary and the distroless base included),
    in the weekly scan and the release image smoke.
  - `cargo audit` for Rust, in Tauri Full Build, on PRs into `main`.
  - `knip` refuses unused client dependencies.
- **Tool versions are pinned too.**
  - Node: `Client/.nvmrc`, every `actions/setup-node` in CI, and an `engines`
    block in all three `package.json` files say Node 26. Each package's
    `.npmrc` sets `engine-strict=true`, so a different major fails the install
    instead of warning.
  - Three things stop those Node statements drifting apart. `Client/.nvmrc` is
    the single source of truth. `node scripts/checks/check-node-policy.mjs` fails the
    Repository Hygiene job when another statement disagrees. And the
    `node-policy` CI job installs a wrong major on purpose to prove all three
    roots refuse it.
  - `Server/sqlc.version` pins sqlc. Go is pinned by `go.mod`
    (`GOTOOLCHAIN=auto`). Rust is pinned by
    `Client/src-tauri/rust-toolchain.toml`. GitHub Actions are pinned by
    commit SHA, and Dependabot bumps the pins.
  - The one deliberate exception is the plugin toolchain. TinyGo and Binaryen
    are _documented_ rather than pinned in a file, because no check installs
    them and nothing would read the pin. The example plugin's README is their
    single source of truth.
- **Three package roots, not an npm workspace.** This was measured on
  2026-08-26 (npm 11.17, Node 26), not decided on principle. Turning `/`,
  `/Client` and `/tools/mcp-introspect` into npm workspaces would give one
  298 KB lockfile instead of three (17 KB, 253 KB and 42 KB). It would dedupe
  614 resolved packages to 582, a saving of 32 packages (5.2%). Client install
  time would not change (5642 ms against 5667 ms).

  The things you might expect to break do not. `npm ci` inside `Client/` still
  works. `npm run <script>` still finds the hoisted binaries, because npm adds
  every parent `node_modules/.bin` to `PATH`. And `engine-strict` still fails
  the install on a wrong Node major.

  The real costs:
  - Twelve CI steps key their cache on `Client/package-lock.json` (nine in
    `ci.yml`, three in `nightly-test-depth.yml`). That file would stop
    existing.
  - Repository Hygiene installs only the root packages on purpose, because
    Prettier is all it needs. Under workspaces that install grew from 970 ms
    to 6172 ms and from 39 to 318 packages, unless every call adds
    `--workspaces=false`. That fix works (1112 ms, 38 packages), but everyone
    would have to remember it forever.
  - One lockfile would put all three npm Dependabot groups back into the same
    file. Today they rewrite three separate files. Merging them would bring
    back the merge, rebase, re-run-CI churn that the grouping comment at the
    top of `.github/dependabot.yml` exists to prevent.

  Saving 32 packages does not pay for that. The roots stay separate,
  `npm run bootstrap` installs all three, and Dependabot covers all three.

Background: the dependency policy closed audit findings 2026-04-07 #8 and
DC-11.
