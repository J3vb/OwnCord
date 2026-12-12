# Contributing

Thanks for wanting to change OwnCord. This page gets you from a fresh clone
to a merged pull request. Every command and rule in full is in the
[contributor reference](contributing-reference.md). Cutting a release is in the
[maintainer guide](maintainers.md).

## Where things live

| Folder                            | What it is                                                                |
| --------------------------------- | ------------------------------------------------------------------------- |
| [Server/](../Server/README.md)    | The Go server: chat, the API and voice, over SQLite.                      |
| [Client/](../Client/README.md)    | The desktop app (Tauri v2): a TypeScript front end and a small Rust part. |
| [protocol/](../protocol/)         | `schema.json`, the list of WebSocket messages. Code is generated from it. |
| [deploy/](../deploy/)             | The systemd unit, the Unraid template and a local metrics stack.          |
| [docs/](README.md)                | Guides and reference pages. Start at the index.                           |
| [scripts/](../scripts/)           | Repository checks and the root command runner.                            |
| [tools/](../tools/)               | Developer tools.                                                          |
| [.github/](../.github/)           | CI workflows, issue forms and the pull request template.                  |
| [.githooks/](../.githooks/)       | Git hooks. See [Git hooks](#git-hooks).                                   |
| `.claude/`, `.codex/`, `.agents/` | Setup for AI coding agents. You can ignore these.                         |
| [.superpowers/](../.superpowers/) | The shared list of bugs found in bug hunts.                               |

## Starting a change

Find the part you want to change, then the tests that cover it.

| You want to change                 | Start in                                                                                                                    | Tests                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Server REST or WebSocket behaviour | [api/](../Server/api/), [ws/](../Server/ws/), then [service/](../Server/service/)                                           | Tests beside the Go package: [Server (Go)](#server-go)  |
| The desktop app's screens          | [features/](../Client/src/features/), one folder per feature; [client architecture](architecture/client.md) maps the layers | Client tests: [Client (Tauri v2)](#client-tauri-v2)     |
| Native desktop behaviour           | [src-tauri/src/](../Client/src-tauri/src/) and [platform/desktop/](../Client/src/platform/desktop/)                         | Rust tests. Check it on the system it is for.           |
| The server's admin panel           | [admin/static/js/](../Server/admin/static/js/)                                                                              | Server admin tests and the admin tests in `Client/`     |
| A database query or table          | [queries/](../Server/db/queries/) or a new [migration](../Server/migrations/). Never edit generated code.                   | The regenerate check and the service tests              |
| A WebSocket message type           | [protocol/schema.json](../protocol/schema.json), then regenerate                                                            | The regenerate check and the server and client tests    |
| A check, a build or CI             | [scripts/](../scripts/) and [.github/workflows/](../.github/workflows/)                                                     | The script's own tests. These changes run every CI job. |

**Never hand-edit generated code.** CI fails when it drifts, and the next
regenerate throws your edit away. The generated files and how to regenerate
them are listed in [Generated code](contributing-reference.md#generated-code).
`npm run generate` from the root regenerates all of them.

**User-visible text** (labels, messages, errors) lives in the English catalogs
in [Client/src/i18n/](../Client/src/i18n/), not in the component that shows it.
`tests/unit/ui-strings.test.ts` fails on new UI text outside a catalog.

When something fails and you ask for help, include the command, the folder you
ran it in and the error. A check you could not run is something to mention,
not a pass.

## Development setup

### Prerequisites

| System          | Server | Desktop app   |
| --------------- | ------ | ------------- |
| Windows 10+ x64 | Yes    | Yes           |
| Linux x64       | Yes    | Yes           |
| Linux ARM64     | Yes    | Yes (CI only) |

- **Go 1.27** for the server. Go downloads the exact version for you.
- **Node.js 26 and npm 11** for the desktop app and the root scripts. Another
  major version is refused on install. Get Node 26 from
  [nodejs.org](https://nodejs.org/en/download), or with a version manager. The
  version file is `Client/.nvmrc`; there is none at the repository root. So
  `cd Client && nvm install && nvm use` (or `fnm use --install-if-missing`),
  then go back to the root. npm 11 comes with Node 26.
- **Rust** for the desktop app. rustup installs the right version for you. You
  do not need Rust for server-only work.
- **Docker** is optional.

Building the desktop app **on Linux** needs two extras: clang 21 and a prebuilt
WebRTC library for voice, and the GStreamer headers for the camera. One script
sets up the first. Run it in each terminal you build from:

```bash
eval "$(Client/scripts/linux-webrtc-toolchain.sh)"
sudo apt-get install -y libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
```

Details: [Linux build prerequisites](contributing-reference.md#client-tauri-v2).
Windows builds and server-only work need none of this.

### Available Commands

From the repository root. They work the same on Windows and Linux. macOS is
not a supported target: nothing in CI or the scripts covers it.

| Command                                | What it does                                      |
| -------------------------------------- | ------------------------------------------------- |
| `npm run bootstrap`                    | Install everything                                |
| `npm run check`                        | Run the checks CI runs, for the whole repository  |
| `npm run check:server`                 | The server checks only                            |
| `npm run check:client`                 | The desktop app checks only                       |
| `npm run check:rust`                   | The Rust checks only                              |
| `npm run format`                       | Format everything                                 |
| `npm run generate`                     | Regenerate all generated code and doc blocks      |
| `node scripts/run.mjs --list`          | Show the exact command each task runs, and where  |
| `node scripts/run.mjs --strict <task>` | Fail with exit 3 if any optional tool was skipped |

`npm run check` skips the browser test suites and a few security scans. CI
runs those. A tool you do not have installed is skipped with a note.

To make a skip an error, add `--strict` (or set `OWNCORD_STRICT=1`): a task
that skipped a tool ends with `<task>: INCOMPLETE` and exit code 3, listing what
is missing. `release:preflight` is strict by default, since a release must not
rest on checks that never ran; `--no-strict` opts out and prints a loud line
that the result is incomplete. A tool that is installed but fails is always a
failure, strict or not.

#### Server (Go)

You never need Node for server work. From `Server/`:

| Command              | What it does                                 |
| -------------------- | -------------------------------------------- |
| `go build .`         | Build the server                             |
| `make test`          | Run the tests the way CI does (about 17 min) |
| `make test-deadlock` | The deadlock-detection pass CI also runs     |
| `make sqlc-generate` | Regenerate the database code                 |
| `make docs-generate` | Regenerate the generated parts of the docs   |

Times are rough, from a typical cloud Linux machine with 4 cores. Run one
package or one test while you work:
`go test ./api/...` or `go test ./api/ -run TestName` (add `-race` to match CI).
`go build .` leaves a `Server/Server` binary (Linux) that git ignores.

Every make target: [Server commands](contributing-reference.md#server-go).

#### Client (Tauri v2)

From `Client/`:

| Command                                    | What it does                                               |
| ------------------------------------------ | ---------------------------------------------------------- |
| `npm run tauri dev`                        | Run the desktop app with live reload                       |
| `npm run build`                            | Check the types and build the app's web files              |
| `npm test`                                 | Run the unit, integration and contract tests (about 3 min) |
| `npx vitest run tests/unit/<file>.test.ts` | Run one test file (a few seconds)                          |
| `npm run test:e2e`                         | Run the browser tests                                      |
| `npm run typecheck`                        | Check the types                                            |
| `npm run lint`                             | Run the linters                                            |

Do not run `npm run tauri build` on your machine. CI builds the installers.

`npm test` prints many `Not implemented: HTMLMediaElement's play()` lines from
jsdom. They are expected and do not mean a test failed.

The browser tests need a Chromium once per machine. From `Client/`, run
`npx playwright install chromium` (add `--with-deps` on a bare Linux box).

`npm run check:client`, the client checks CI runs, takes about 6 to 7 minutes.

Every script, mutation testing and the Android build:
[Client commands](contributing-reference.md#client-tauri-v2).

### Git hooks

The hooks catch the most common CI failures before you push. Turn them on once
per clone:

```bash
npm run hooks:install
```

Before a commit they format and check the files you staged. Before a push they
build what you changed. Skip them with `--no-verify`; CI still checks
everything.

**This turns off any other git hooks you had in `.git/hooks/`.** Move those
into `.githooks/`, or skip this and run `npm run check` before you push.
Details: [Git hooks](contributing-reference.md#git-hooks-recommended).

## Reporting problems

| Kind                            | Where                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| A bug you can reproduce         | [Issues](https://github.com/J3vb/OwnCord/issues/new/choose)                             |
| A question about setup or usage | [Discussions → Q&A](https://github.com/J3vb/OwnCord/discussions/categories/q-a)         |
| An idea                         | [Discussions → Ideas](https://github.com/J3vb/OwnCord/discussions/categories/ideas)     |
| A security problem              | [Private report](https://github.com/J3vb/OwnCord/security/advisories/new), never public |

### Security reporting

**Never open a public issue, pull request or discussion for a security bug.**
This repository is public, so a commit message, a PR description or a branch
name can give a weakness away. Report it
[privately](https://github.com/J3vb/OwnCord/security/advisories/new) first, and
let the fix be coordinated. The fix itself says what changed, never what was
weak. That includes problems in the repository's own CI and settings.
The policy: [SECURITY.md](../SECURITY.md).

## Branch and PR model

- **Branch from `dev`, and open your pull request against `dev`.** `dev` is
  where all work comes together.
- `main` only holds releases. A release merges `dev` into `main`.

`dev` only takes pull requests. The required checks must pass, but no review
approval is needed, so you can merge your own PR once CI is green.

Good to know:

- **Some CI jobs show as "skipped" on a PR into `dev`.** The Docker and full
  desktop builds only run for `main`. That is expected.
- **CI runs only the jobs your change needs.** A docs change skips the server
  and browser tests. A change to CI, scripts or a lockfile runs everything. How
  to see what your branch will run:
  [How CI picks its jobs](contributing-reference.md#how-ci-picks-its-jobs).
- **A draft PR runs only the quick checks.** Lint, static checks, unit tests
  and the scans report in a few minutes; the server, Rust, Android and browser
  tests wait. Mark the PR ready for review to run everything, and merge only
  after that run is green on the latest commit. The `Full CI gate` check stays
  waiting until then.
- **Squash merge**, with a conventional commit subject.

### Branch Naming

- `feature/<name>` for new features
- `fix/<name>` for bug fixes
- `docs/<name>` for documentation

## Commit Format

Use conventional commits:

```text
feat: add thread support to channels
fix: prevent duplicate WebSocket connections
docs: update quick-start guide
```

Other prefixes: `refactor`, `test`, `chore`, `perf`, `ci`.

For anything more than a small change, the body explains why:

- what was wrong;
- why the obvious fix is wrong, if it is;
- what you did, with numbers where you have them;
- a `Verified:` paragraph showing the problem was there before and is gone
  after.

End with a **`Not included:`** line naming nearby work you chose to leave out,
and why. It shows the gap was seen, not missed.

A change made by an AI agent with no person watching also lists, in the body,
the files it changed, the state it writes (stores, tables, config keys, files)
and the two edge cases it tested.

## Pull Request Process

1. Branch from `dev`.
2. Open the PR against `dev`.
3. Wait for the required checks to pass.
4. Ask for a review if you want one.
5. Squash merge, with a conventional commit subject.

### Raising a baseline: the `raise-baseline` label

Some checks pass against a number or a list kept in the repository: bundle and
installer size budgets, coverage and mutation floors, duplication baselines,
the e2e skip budgets and quarantine, the shrink-only allow lists and caps, and
the lint and scanner ignore lists. The full list, with which way each one
loosens, is `scripts/checks/baseline-inventory.mjs`.

A PR into `dev` that loosens one of them (a budget or cap goes up, a floor goes
down, a list gets a new entry) fails the **Baseline Raise Label** check until
the PR carries the label `raise-baseline`. Tightening never needs it.

- **Who may add it:** any contributor or agent working on the PR. The label
  does not forbid the raise; it makes it visible.
- **What else to do:** say in the PR description why each raise is needed. The
  check lists every raise in its summary, with the label or without.
- **Adding or removing the label** re-runs only that check, not the rest of CI.
- **Before you push:** `node .claude/skills/ci-check/scripts/verify.mjs`
  prints the baselines your branch loosens, so you know the PR will need the
  label. `node scripts/checks/check-baseline-raises.mjs` prints the same list
  on its own.
- **Fork PRs:** only someone with triage rights can label them, so a raise from
  a fork waits for a maintainer to add the label.

**Bundle sizes are judged by the PR's own growth.** The Bundle budgets step of
Client Static Checks builds the client twice, the PR and its base (dev as the
PR would land on it), and compares each budgeted line of
`Client/bundle-budgets.json`. Merging dev into your branch does not change the
verdict, so never push a commit that only raises a bundle number.

- **Growth limit:** a line that grows by more than `growth.limit` (1024 gzip
  bytes), a new or renamed chunk larger than that, or a lazy chunk that now
  loads at startup fails the step unless the PR carries `raise-baseline`. The
  failure names each chunk with its base size, PR size, growth and the limit.
  Add the label, say in the PR description why the chunk grows, and re-run the
  failed job; no new push is needed.
- **Ceilings:** the `budget` numbers are ceilings with about 10 % headroom,
  reviewed once a month, not raised PR by PR. Over a ceiling fails even with
  the label, when the PR grows that line; raising a ceiling is itself a
  loosened baseline and needs the label. A line that dev already has over its
  ceiling does not fail a PR that does not grow it.
- **Locally:** `npm run build:budget && npm run check:budgets` (in `Client/`)
  checks the ceilings and prints the growth against `origin/dev` as a warning.

If a server owner or user would notice your change, add a line to
`CHANGELOG.md` under `## Unreleased`. Follow that file's "How to write an
entry": short, plain, one line per fix, no ids and no file paths.

- **Needs a line:** a fix for a bug people could hit, a new setting, a new
  search word or label people will see, a changed default.
- **Does not:** a refactor, a test, a CI or docs change, a rename inside the
  code.

## Testing

- **Write tests first where you can.**
- **Never lower a coverage floor** to make a change fit. A PR that raises
  coverage raises the floor too.
- **Never make a failing test pass by weakening it.**
- `npm test` in `Client/` and `make test` in `Server/` cover most changes. The
  browser and real-server suites run in CI.

Which tests run where, and which block a merge:
[Testing in detail](contributing-reference.md#testing-in-detail). What makes a
good regression test: [testing-behavior.md](testing-behavior.md).

### What belongs in `tests/contract`

A contract test reads or runs a file from another part of the repository
(`Server/`, `Client/` or `protocol/`). It lives with whichever side can run
it, and its name says which file it checks. The full rules:
[Contract tests](contributing-reference.md#what-belongs-in-testscontract).

## Code Style

The full rules are in [code-style.md](code-style.md). In short:

- **TypeScript:** Prettier, ESLint, oxlint and knip. No `any`.
- **Go:** `gofmt` and `golangci-lint`. Wrap errors with `%w`. Prefer the
  standard library.
- **Rust:** `cargo fmt` and `cargo clippy`. Keep the Rust side small.

## Dependency Policy

- **The lockfiles decide versions.** CI installs only from them.
- **Upgrades come as reviewed PRs.** Dependabot opens one grouped PR a week
  per ecosystem. Major versions are always updated by hand, after reading the
  changelog.
- **Security scans run in CI** when dependencies change.
- **Tool versions are pinned** (Node, Go, Rust, sqlc, GitHub Actions).

The details, and why there are three npm package roots instead of a
workspace: [Dependency policy in detail](contributing-reference.md#dependency-policy-in-detail).

## Plugin Development

Plugins are WASM modules, and the plugin system is **experimental**: off by
default, and it may change in any release with no warning. How to build one:
[the example plugin](../Server/plugin/examples/hello/README.md).

## Release procedure

Releases are cut by the maintainer. The steps are in the
[maintainer guide](maintainers.md#release-procedure).
