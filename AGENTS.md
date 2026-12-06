# Agent instructions

For AI coding agents other than Claude Code (Codex, Cursor and similar).
Claude Code reads [CLAUDE.md](CLAUDE.md) instead. The binding rules live in
three files, and they win on any conflict with this one:

- [CLAUDE.md](CLAUDE.md): generated code, verify and ship, the pre-flight plan.
  Read it first.
- [Server/CLAUDE.md](Server/CLAUDE.md): Go layout, guardrails and gotchas. Read
  it before changing anything under `Server/`.
- [Client/CLAUDE.md](Client/CLAUDE.md): frontend and Tauri layout, guardrails
  and gotchas. Read it before changing anything under `Client/`.

Codex's repository config lives in `.codex/`.

## Project context

OwnCord is a self-hosted chat platform (stable, hobby project). `Server/` is a
Go 1.27 REST + WebSocket server over SQLite with LiveKit voice/video;
`Client/` is a Tauri v2 desktop app (vanilla TypeScript, no UI framework, and
a deliberately thin Rust backend in `src-tauri/`); `protocol/schema.json` is
the single source of WebSocket message types for both. Prerequisites (Go,
Node 26, Rust, a C compiler for `-race`):
[docs/contributing.md](docs/contributing.md#prerequisites).

## Before you start

Read the file for the area you are changing, not all of them:

| Changing…                                        | Read first                                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Product scope or a user-facing feature           | [docs/summaries/product.md](docs/summaries/product.md)                                          |
| How components connect, data flow, deployment    | [docs/summaries/architecture.md](docs/summaries/architecture.md)                                |
| Client UI, CSS, themes, accessibility            | [docs/summaries/design-system.md](docs/summaries/design-system.md)                              |
| Any code: formatting, lint rules, tests, commits | [docs/code-style.md](docs/code-style.md)                                                        |
| Schema, migrations, SQL queries                  | [docs/summaries/database.md](docs/summaries/database.md), then [docs/schema.md](docs/schema.md) |
| REST routes or WebSocket messages                | [docs/summaries/api.md](docs/summaries/api.md), then [docs/protocol.md](docs/protocol.md)       |
| Auth, permissions, secrets, E2EE, input handling | [docs/security-model.md](docs/security-model.md)                                                |

Reuse the existing layout and patterns rather than adding a parallel
structure. If a decision you need is missing, ask before assuming.

## Commands

From the repository root:

- `node .claude/skills/ci-check/scripts/verify.mjs` is the local CI mirror. It
  is a plain Node script, usable by any agent: it picks the stacks your changed
  files need, runs `scripts/run.mjs`'s checks plus the CI steps those skip (e2e
  typecheck, test duplication, the tagged guardrail lint, the tag-gated Go
  tests), and prints only failures. `--plan` lists the steps; `--only server`
  runs one stack.
- `npm run check:<server|client|rust|docs|hygiene>` runs one stack's base
  checks; `node scripts/run.mjs --list` prints each command and its directory.
- `npm run generate` regenerates every generated file; the per-generator
  commands are under "Generated code" in [CLAUDE.md](CLAUDE.md).
- `npm run format` formats the whole tree. CI uses the root Prettier, not
  `Client/`'s copy.
- Never run `npm run tauri build` locally; the desktop build is CI-only.

## Review guidelines

Flag these in review. The full rules and the lint or test that enforces each
are in the three CLAUDE.md files.

- **Go:** no naked returns; every error passed up is wrapped with `%w`; every
  new goroutine takes a `context.Context` and exits on `ctx.Done()`. Shared
  state has a named lock or transaction, and a check followed by an act on the
  same state is atomic.
- **Server layering:** `api → service → db`; only `db/` and `service/` import
  `db`. New authorization resolves a `permissions.Subject` and calls the
  owning predicate. The `DBImportAllow` and `AuthzResidueAllow` inventories in
  `Server/invariants/` only shrink. Concurrency-heavy packages use
  `syncutil` locks, never raw `sync.Mutex`.
- **Client:** no `any` and no `eslint-disable` for it; every Tauri `invoke()`
  in `src/platform/desktop/` sits in a `try/catch` that yields a typed result
  or a user-visible error; WebSocket state stays isolated per connection
  attempt; server events reach stores only through `src/app/dispatcher.ts`;
  layers import downward only; `@tauri-apps` only under `src/platform/`.
- **Content and UI:** user-generated content renders via
  `textContent`/`setText`, never `innerHTML`; URLs pass `isSafeUrl`; colours
  and spacing come from `Client/src/styles/tokens.css`.
- **Tests:** never weaken an assertion to make a test pass, and never lower a
  coverage floor (`Server/coverage-floor.json`, `Client/coverage-floor.json`,
  `Client/vitest.config.ts`).
- **Generated files** are never hand-edited (list in [CLAUDE.md](CLAUDE.md)).
  A merged migration is immutable; a new one is numbered one past the highest
  on `dev`.
- **Security:** no password, token, TOTP secret, private key or message body in
  a log line, audit detail or commit. Validate input at every trust boundary
  and check authorization server-side. Never weaken a test-locked security
  invariant (authz chokepoint, audit safety, E2EE staleness and verification
  guards, log redaction). This repository is public: commit messages, PR
  text, changelog entries and branch names say what was fixed, never the
  weakness. Outside reporters use the private route in
  [docs/security.md](docs/security.md), never a public issue.
- **Process:** PRs target `dev`, never `main`, with a conventional-commit
  subject. A change an operator would notice adds a `CHANGELOG.md` entry under
  `## Unreleased`. A fix for a bug-hunt finding closes its entry in
  `.superpowers/findings-ledger.json` in the same PR.
