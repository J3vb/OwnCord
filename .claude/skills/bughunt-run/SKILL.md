---
name: bughunt-run
description: Run a bug hunt and turn its findings into committed fixes. Use when starting a hunt, resuming one, or fixing findings already in the ledger. Covers the ledger handoff between the bughunt and bughunt-fix workflows.
---

# Running the bughunt pipeline

Two workflows with a human gate between them; the ledger
`.superpowers/findings-ledger.json` is the interface. Workflow scripts have no
filesystem access, so **the session does all file I/O**. Only the ledger is
tracked (the rest of `.superpowers/` is gitignored scratch), and unfixed
defects must never reach a commit, an issue or a PR body: the repo is public.

## 1. Hunt

**Launch from a turn that carries a token-budget directive** (`+25M`; a full
coverage run costs ~8-12M). Without one `budget.total` is null and the run has
no cost ceiling. The first log line says which: `budget=25M` is armed,
`budget=NONE - cost ceiling disarmed` means stop and relaunch with a directive.

Pass every ledger record in as `known`, so the hunt does not re-derive anything
already found, fixed, declined or refuted.

```
Workflow({
  name: "bughunt",
  args: {
    known: <every record from findings-ledger.json, as {file, line, title, status}>,
    lenses: [ {key, prompt}, ... ],   // optional: scope to one subsystem; omit for a general hunt
    maxRounds: 30,   // safety backstop only
    dryThreshold: 2,
  },
})
```

- A lens `key` must match `^[a-z0-9-]+$` (it goes into agent labels). A lens
  missing `key` or `prompt` is not validated: the finder gets the literal
  string `undefined`. Check lens objects before passing them.
- `explore: args.graph absent/empty - falling back to churn-based fresh eyes`
  is the expected mode; the inventory script for `graph` is not in the repo.
- `converged: true`: `dryThreshold` eligible rounds in a row confirmed nothing.
  `stalledCoverage: true`: adaptive rounds stopped making progress, usually
  mass finder failures; investigate before re-running. Watch `runStats`
  per-lens candidate counts for an anomalously empty lens (one finder model
  since 2026-08-12).

When it returns:

1. Save the raw result verbatim to `.superpowers/hunts/<YYYY-MM-DD>-raw.json`.
2. Check **every** confirmed finding's coordinates against the working tree
   (file exists, line within length). Fix or drop stale ones: they poison
   `bughunt-fix`.
3. Append each `result.confirmed` entry with `status: "open"`, an id from
   `nextId`, today's date; bump `nextId`. Rename its prose `fix` to
   `suggestedFix`, so `fix` starts `null` for `bughunt-fix` to fill.
4. `node .superpowers/render-ledger.mjs`.

## 2. Gate (human)

`node .superpowers/render-ledger.mjs` writes the gitignored
`.superpowers/FINDINGS.md`; read that. Mark anything not to fix `declined`
with a rationale **in `findings-ledger.json`**, never in the rendering.
Declined findings feed the next hunt and are never re-reported.

## 3. Fix

Create and check out the branch first: the workflow commits to whatever branch
is current.

```
Workflow({
  name: "bughunt-fix",
  args: {
    findings: <records with status "open" from findings-ledger.json>,
    branch: "fix/bughunt-YYYY-MM-DD",
    only: ["OC-0042"],        // optional
    maxSeverity: "medium",    // optional
    circuitBreaker: { threshold: 0.5, minAttempts: 3 },  // optional; false to disable
  },
})
```

Compose the batch first ([references/fix-run.md](references/fix-run.md#composing-the-batch)):
close over shared files, re-check coordinates, put fix-file collisions in
sequential waves.

When it returns, map each `result.results` entry:

- `fixed` → `fixed`, `fix: {commit, test, revertProof: "self-reported"}` from
  the matching `result.commits` entry.
- `declined` → `declined`, copy the rationale.
- `blocked` → `blocked` (never `open`, which would silently re-enter the next
  fix run), with the rationale.

Select ledger records by id or `fix.commit`, never by date, and assert the
expected match count before every bulk write. A failed `result.gate` leaves the
commits in place: fix it yourself, do not re-run. **A tripped breaker means
stop and investigate, never re-run**:
[references/fix-run.md](references/fix-run.md#when-a-run-trips-the-breaker).

## 4. Verify the fixes independently (required)

The prove agent only _self-reports_ that each test went red with the fix
reverted. For every commit, from the branch tip:

1. `git show <sha> -- <source files> | git apply -R`, run that commit's tests,
   require FAIL.
2. `git checkout HEAD -- <source files>`, require PASS.

A test that passes with the fix reverted proves nothing: revert that commit
and set its findings back to `open`. For each commit that passed both, set
`fix.revertProof` to `"pass"`. Re-render.

Before the PR, classify the uncommitted leftovers, capture before destroying,
audit what got committed, and review with a three-dot diff:
[references/after-fix.md](references/after-fix.md). The workflow never pushes
and never opens a PR. Security fixes ship as ordinary PRs to `dev` with neutral
wording (root `CLAUDE.md`); never decline a finding merely for routing.

## Editing the workflows

After any edit to a workflow script, run its offline harness (zero API calls):
`node .claude/workflows/bughunt.harness.mjs`,
`node .claude/workflows/bughunt-fix.harness.mjs` and
`node .superpowers/render-ledger.mjs --selftest`.
