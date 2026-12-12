---
name: ci-check
description: Verify an OwnCord change before a commit or push, or find out why a PR's CI is red. Use when finishing a change, before committing or pushing, when asked to run the tests, checks or lint, and when a GitHub check, CI job or test fails or looks flaky. Two scripts pick the checks and print only failures.
---

# ci-check

`.github/workflows/ci.yml` is the source of truth. The scripts below mirror
it; run them instead of typing check commands by hand.

## Before you push

```bash
node .claude/skills/ci-check/scripts/verify.mjs
```

- Reads the files changed against `origin/dev` (committed, staged, unstaged
  and untracked), asks `scripts/ci-select.mjs` which stacks they need, and runs
  `scripts/run.mjs`'s steps for them plus the CI steps run.mjs leaves out:
  e2e typecheck, test duplication for the touched targets, the tagged and
  Windows guardrail lint, the `wazero`/`otel` tag-gated tests, the two
  allocation tests, the changelog bundle test, and zizmor, osv-scanner and
  cargo-deny when their inputs changed.
- Prints one line per stack, and for the first failing step of a stack only
  the lines that show the error. Everything is in the `log` file it names.
- `note` lines list the baselines the branch loosens (a budget up, a floor
  down, an allow list longer). They never fail the run; they mean the PR
  needs the `raise-baseline` label and a reason in its description
  ([docs/contributing.md](../../../docs/contributing.md#raising-a-baseline-the-raise-baseline-label)).
- Exit 0 green, 1 red. When a tool is not installed (or golangci-lint is older
  than CI's pin) its steps are skipped, a `skip` line names it, and the verdict
  is `GREEN (incomplete)`: those checks run only in CI. `--strict` (or
  `OWNCORD_STRICT=1`) makes that exit 3 instead of 0.
- New files count before their first `git add`: the file-list steps (Prettier,
  shellcheck, actionlint, the comment-id count) read untracked files that are
  not ignored.
- `--plan` lists the steps without running them. `--only server,client`
  re-runs chosen stacks after a fix. `--all` runs every stack. `--base <ref>`
  changes the comparison branch.
- Server takes ~20 min (race and deadlock legs over the whole tree), client
  ~10 min, hygiene 2-4 min. Start it in the background and wait for it to
  finish; don't poll.
- `--fast` is the inner loop after each edit, not the push gate. It runs only
  what the changed files reach: `vitest related`, oxlint, ESLint, an
  incremental `tsc` and Prettier on those files, `gofmt`, `go vet` and
  `go test` (no race) on the changed Go packages, and the registration tests
  in `FAST_GUARDS` (ws delivery class and deadline tables, auth posture,
  session registry, mutation shards, comment ids). It takes about a minute and
  skips Rust, scans, docs and every whole-tree leg. It combines with `--base`,
  `--plan` and `--only`, not with `--all`, and its last line says to run the
  full command before pushing: do that.
- Run it again after merging `dev` into your branch. Bundle sizes are judged
  by the branch's own growth, so dev growth alone does not fail them; a chunk
  over the growth limit needs the `raise-baseline` label, not a raised number
  (docs/contributing.md, "Raising a baseline").
- Rust on Linux: the script loads the clang >= 21 and libwebrtc toolchain
  through `Client/scripts/linux-webrtc-toolchain.sh` itself.

Not run locally: the E2E suites (the script names them in a `CI-only` line),
Server Coverage Floor, `cargo audit`, the Tauri desktop build (never run
`npm run tauri build` locally) and release-only checks. Commands for the ones
you can run by hand are in [references/details.md](references/details.md).

## When a PR's CI is red

```bash
node .claude/skills/ci-check/scripts/ci-failures.mjs <pr-number>   # or --run <id>, --sha <sha>; no argument = HEAD
```

It lists the failed checks, the failing step and the lines that show the
error, and adds `known flake:` with the recovery when a signature in the log
matches. A run whose test summary reports failed tests is never a known flake.

1. Causality before forensics: can the PR's changed files reach that job? A
   workflow-only diff cannot cause a Go goroutine leak. If not, the failure is
   a flake or already red on `dev`; check dev's latest run before reading logs.
2. A known flake gets one re-run, never a skip. `ci.yml` already re-runs
   failed jobs once through `ci-rerun.yml`, so look at `attempt` first.
   Manual re-run (not while the run is still in progress):
   `gh api -X POST repos/J3vb/OwnCord/actions/runs/<run>/rerun-failed-jobs`.
3. Otherwise fix the cause the excerpt names. If you need more, grep the
   `full log` file it prints; don't read it whole.
4. A new recurring flake signature goes into `FLAKES` in
   `.claude/skills/ci-check/scripts/ci-failures.mjs`.

Rare cases (golangci-lint version refusal, `cargo audit`, a dependency bump
that forks a crate, release.yml-only steps, git hooks, coverage floor):
[references/details.md](references/details.md).
