# OwnCord

Self-hosted chat platform (stable). `Server/` is a Go 1.27 REST + WebSocket
server over SQLite with LiveKit voice/video; `Client/` is a Tauri v2 desktop
app (TypeScript frontend, thin Rust backend). `Server/CLAUDE.md` and
`Client/CLAUDE.md` hold each side's layout, rules and gotchas. The protocol and
schema are documented in `docs/protocol.md`, `docs/schema.md` and
`docs/architecture/README.md`; the first two are large, so grep for the
section you need.

## Generated code — never hand-edit

CI fails on drift, and the next generator run silently discards your edit.

- `Server/db/dbgen/` from `Server/db/queries/sqlite/*.sql` and
  `Server/migrations/`: `db-change` skill.
- `Server/ws/message_types.go`, `Server/httperr/codes.go` **and**
  `Client/src/lib/protocolTypes.ts` from `protocol/schema.json`:
  `protocol-change` skill.
- `Client/src/lib/net/wireShapes.ts` and `restShapes.ts` from the
  `Client/src/lib/wire*.ts` payload types and `lib/net/restReplies.ts`:
  `cd Client && npm run gen:wire`.
- `gendocs:*` blocks in `docs/api.md`, `docs/schema.md` and
  `docs/server-configuration.md` from `Server/api/route_groups.go`,
  `Server/migrations/` and `Server/config/`:
  `cd Server && go run -tags otel,wazero ./cmd/gendocs`.

`npm run generate` (repo root) runs all four in order.

## Verify and ship

- **Verify with the `ci-check` skill** (`node .claude/skills/ci-check/scripts/verify.mjs`),
  not an ad-hoc `go build && go test`: CI compiles four Go build-tag variants
  and runs a deadlock pass. The same skill reads a red PR check.
- **The client unit suite is green and must stay green.** Never make a failing
  test pass by weakening its assertions.
- **How much to check:** `verify.mjs --fast` while editing, the full run once
  before you push. Don't re-run passing checks when nothing changed, and don't
  benchmark or compare old against new unless asked. A hard-to-reproduce bug or
  a risky change (migration, auth, concurrency) gets as much checking as it
  needs.
- **Scope:** do what was asked. List other work worth doing at the end and
  leave it. A warning or objection from another agent is something to check,
  not an order; approval rules and security rules still apply.
- Branch from `dev` and PR to `dev` — `dev` is the integration branch and is
  PR-only; `main` carries releases. Squash merge, conventional commit subjects.
  Full model: [docs/contributing.md](docs/contributing.md#branch-and-pr-model).
- A change a server owner or user would notice adds a `CHANGELOG.md` line under
  `## Unreleased` in the same PR, written per that file's "How to write an entry".
- `dev` does not require an up-to-date branch, and every merge of `dev` into a
  PR branch re-runs full CI. Merge it in only for a conflict or a change in the
  same area, once. Stacked PRs: merge the bottom one, then retarget the next.
- Security fixes ship as ordinary PRs to `dev` with neutral wording: say what
  was fixed, never the weakness. Never a public issue. Outside reporters use
  the private route in `docs/security.md`. This repo is public — unfixed
  defects do not belong in commits, issues, or PR descriptions.
- Bug-hunt findings live only in `.superpowers/findings-ledger.json`; a fix
  closes its entry in the same PR. `node .superpowers/render-ledger.mjs`
  validates it and writes the untracked `FINDINGS.md` (never edit that). Hunts:
  `bughunt-run` skill.

## AI Quality Guardrails & Engineering Standards

OwnCord is stable and has real users, so the bar is zero known defects and no
new hidden debt. These rules bind every agent and model working here. The Go
rules are in `Server/CLAUDE.md` and the frontend and Tauri rules in
`Client/CLAUDE.md`; each loads when you work on that side. Where a linter or
test enforces a rule, it is named; the rest is checked in review.

### Pre-flight plan

Before writing code for anything beyond a one-line fix, post a plan with
exactly these three parts, then stop:

- **Affected files** — every file you will create, edit or regenerate.
- **State mutations** — each store, table, lock-guarded field, config key or
  on-disk file the change writes, and who else reads it.
- **Exactly two edge cases** you will handle and test. Pick the two most
  likely to bite: a network drop mid-operation, two callers racing on the
  same state, a reconnect that supersedes the attempt, a partial write.

When a human is in the loop, wait for their confirmation before editing (in
plan mode, the plan file is the pre-flight). An unattended run — a
`bughunt-fix` workflow, a routine, a CI-triggered session — has nobody to
ask: it writes the same three parts into the commit body or PR description
and proceeds, so a reviewer can see what was assumed.

## Gotchas

- **Project threads skip `.claude/settings.json`.** A Claude project thread
  starts one folder above this repository, so the SessionStart hook never runs:
  the container keeps Node 22, no `node_modules` and no git hooks, and the
  pre-commit gates silently do nothing. The OwnCord cloud environment's
  setup script runs it for you; on any other, before your first build, test or
  commit, run `(cd OwnCord && node scripts/claude-hook.mjs session-start)`
  (about 15 s). It links Node 26 into `~/.local/bin`; if it prints an
  `export PATH=...` line instead, run that too.
- Optional helpers when installed: `ast-grep`, `gotestsum`, `lk`
  (livekit-cli) and `ctx7` (current library docs).
