# bughunt-fix: batch and breaker

## Composing the batch

The workflow clusters findings by the file the BUG is in, but its same-run
overlap guard fires on the files the FIX touches. Compose the batch so the two
can never disagree:

- **Close over the file relation.** Pull in every open finding that shares a
  file with anything already selected, regardless of severity. A same-file
  finding left behind is a future cross-cluster block.
- **Re-check coordinates against the working tree** (file exists, line within
  length) before launching; merges since the hunt can stale them.
- **Scan fix-touchpoints, then read only the hits.** Token-scan each finding's
  `suggestedFix`/`why` for path-like tokens owned by another cluster, then read
  just the flagged records to separate evidence citations from actual fix
  edits; the scan over-predicts (a measured run: 6 flagged, 1 real). True
  collisions go into **sequential waves**: launch the later wave after the
  earlier wave's commits land, and the same-run guard never fires. Batch 4
  skipped this and self-blocked 20/27 findings; batch 6 ran it and blocked
  zero.

## When a run trips the breaker

The run stops early if more than `threshold` of attempted findings fail, once
at least `minAttempts` have been tried. `declined` never counts as a failure.
There are two trip points: the fix stage (before any prove agent runs) and
inside the prove loop.

A tripped run means stop and investigate. The usual causes are the wrong
branch, a broken test runner, or ledger coordinates gone stale after a rebase.
Re-running without fixing the cause spends the budget again.

**Re-verify a blocked finding against HEAD before fixing it.** Later hunts
often fix a blocked finding as a side effect of an overlapping sibling, and a
saved debris patch stops applying once a refactor rewrites its files. Check the
_mechanism_ still exists at HEAD, not just the coordinates. If it is already
covered, mark it fixed with a pointer to the covering commit. Of 6 findings
blocked on 2026-08-14, 2 were already fixed 5 days later.

Findings from clusters the run never reached come back `blocked` with a
rationale naming the breaker. Set those back to `open` once the cause is fixed:
they were never attempted. Their edits sit uncommitted in the working tree, so
the debris rules in [after-fix.md](after-fix.md) apply to them too. Whatever
committed before the trip still goes through the gate, so `result.gate` says
whether those commits are green.

## A fix that fails only e2e/CI

A fix that tightens a guard and fails ONLY e2e/CI while unit tests and local
gates stay green is usually a test-infrastructure defect, not a bad fix: triage
the mock/harness first. Mock echoes must carry the same fields the real server
sends (real channel ids, not sentinels), and never assert broadcast delivery on
a socket the same operation force-closes. Every guard-tightening fix is also a
fidelity audit of the mocks that exercise it. The Playwright trace's console
stream (grep the `.trace` file for the app's log lines) locates the mechanism
in minutes.
