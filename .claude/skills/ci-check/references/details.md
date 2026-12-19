# ci-check: rare cases

Read the section you need; none of this is needed for a normal run.

## golangci-lint refuses to run

A build older than the module's Go target refuses outright:

```
can't load config: the Go language version (go1.26) used to build
golangci-lint is lower than the targeted Go version (1.27.1)
```

That is the binary's age, not a missing gate. `verify.mjs` reports it as a
`skip`. To run the real gate, fetch the version `ci.yml` pins:

```bash
curl -sSfL -o /tmp/glci.tgz https://github.com/golangci/golangci-lint/releases/download/v2.16.0/golangci-lint-2.16.0-linux-amd64.tar.gz
tar xzf /tmp/glci.tgz -C /tmp && export PATH="/tmp/golangci-lint-2.16.0-linux-amd64:$PATH"
```

Go formatting is enforced inside `golangci-lint run` (the `formatters` block in
`Server/.golangci.yml`); `gofmt -l` alone exits 0 and gates nothing. When you
touched `plugin/`, also run `go vet -tags wazero ./...` and
`go test -tags wazero ./plugin/...`.

## Server Coverage Floor

`coverage-floor.json` holds the aggregate floor, one floor per core package
(`ws`, `service`, `permissions`, `auth`, `db`, `api`; the script exits 2 if one
is missing) and floors for other packages worth pinning (`clientip`,
`origincheck`, `safefetch`, `ws/voicestate` and more). A key is the exact
package directory, so `ws` does not cover `ws/voicestate`. `db/dbgen` and
`cmd/` are excluded, spelled without a trailing slash (`cmd`, not `cmd/`). CI checks it in
the `Server Coverage Floor` job over the merged profile of the two Linux race
runs.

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

To check it locally, from `Server/`:

```bash
go test -race ./... -coverprofile=coverage.out -cover
bash scripts/coverage-floor.sh coverage.out
```

One local run can read a little lower than CI's merged profile of two runs.

## Red with no change of yours

- `cargo audit` (`cargo install cargo-audit@0.22.1 --quiet && cargo audit` in
  `Client/src-tauri/`) turns red when an advisory is published upstream. Check
  the advisory date before hunting your diff. The client equivalents,
  `npm audit` through `scripts/checks/npm-audit-gate.sh` and `knip`, block too.
- Compare a gate against its baseline, never against zero:
  `git stash && <gate> > /tmp/base && git stash pop && <gate> | diff /tmp/base -`.
  No gate is known-red today, so a red one is yours.
- A dependency bump that suddenly demands configuration may have forked the
  dependency: diff that crate's lockfile entry count between base and PR. 1 -> 2
  means two semver-incompatible copies; restore alignment with whatever else
  requires it instead of setting the feature the new copy asks for.

## Steps that only run at release

`release.yml` is tag-triggered and never gated by a PR, so a smoke, sign or
strip step added only there first runs at tag time. Extract it to a script that
`ci.yml` also runs (`Server/scripts/docker-smoke.sh` is the example) or
duplicate it into `ci.yml` before merge. The installer size budget
(`Client/artifact-size-budget.json`, baseline +3 %) also runs only in the
nightly and release artifact smoke, never on a PR.

## Reading Actions logs by hand

`gh run view --log` refuses while a run is in progress;
`gh api repos/J3vb/OwnCord/actions/jobs/<id>/logs` works. A job cannot be
re-run while its parent run is in progress. `tauri-build` has no
`timeout-minutes`, so a hung apt step can hold a run for 6 h: cancel it.

## Git hooks

`npm run hooks:install` (once per clone; cloud sessions get it from
`scripts/claude-hook.mjs session-start`) sets `core.hooksPath` to `.githooks/`
and registers the findings-ledger merge driver. `pre-commit` runs fast
staged-file checks (gofmt, vet, generated-code drift); `pre-push` runs the
server build variants plus tsc and eslint, and `OWNCORD_PREPUSH_TESTS=1` adds
server tests. `core.hooksPath` is exclusive: hooks of any other name in
`.git/hooks/` stop running. Bypassing (`--no-verify`, `OWNCORD_SKIP_HOOKS=1`) only
defers the failure to CI.

## Formatting

Prettier is configured once at the root. CI uses the root
`node_modules/.bin/prettier`; `npx prettier` inside `Client/` or in a worktree
without root `node_modules` can resolve an older copy that passes files CI
rejects.
