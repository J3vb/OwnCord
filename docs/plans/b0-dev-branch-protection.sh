#!/usr/bin/env bash
# G-03 / RL-14: make `dev` PR-only so every integration commit gets CI.
#
# When this was written `.github/workflows/ci.yml` triggered on
# `push: [main]` and `pull_request: [main, dev]`, so a direct push to `dev`
# with no open PR ran nothing at all — which is why the audited head 5cc08889
# has no CI evidence. Requiring a PR routes every dev commit through the
# existing pull_request trigger, with no workflow change and no duplicated runs.
#
# Since 2026-09-30 ci.yml ALSO runs on push to `dev` (dev-branch-protection /
# merge-combination breakage), so a squash commit now carries its own run in
# addition to the PR-head one: the full matrix, minus what a PR run already
# passed with on the same tree. PR-only remains enforced for the review and
# merge gate; the two are complementary, and a push during an open dev->main
# release PR runs the suite twice by design.
#
# Run this yourself: Claude Code's sandbox blocks repo-settings writes.
#   bash docs/plans/b0-dev-branch-protection.sh
#
# Choices worth knowing:
#   required_approving_review_count: 0
#       A PR is required, but you can merge your own without a second person.
#       Anything above 0 would lock a solo maintainer out entirely.
#   enforce_admins: true
#       Applies to you too. With `false` an admin silently bypasses the PR
#       requirement, which on a solo-admin repo makes the whole guard
#       decorative. Toggle it off any time if you need an emergency push.
#   required_status_checks
#       Pinned 2026-08-25 (HP-0 step 2). The names below were read off a live
#       dev-targeted PR with `gh pr checks <n>`, NOT inferred from ci.yml --
#       three of them exist in no workflow file at all, because CodeQL runs
#       from GitHub default setup configured in repository settings.
#
#       Repository Hygiene added 2026-08-26 (B1-3). Same rule: the name was read
#       off PR #1414 after the job reported `pass`, not copied out of ci.yml.
#       This is the half of S-05 that makes the gate a gate -- a check that is
#       present but unpinned lets a formatting regression merge.
#
#       Docs & Ledger Consistency added 2026-08-27 (B1-6). Name read off PR #1418
#       after the job reported `success`. Unpinned it was harmless while the job
#       only validated the ledger's JSON schema. B1-6 made it also reject a
#       ledger that fails to render, and L-07's closure evidence is "CI rejects
#       generation failure or drift" -- rejecting requires pinning.
#
#       Workflow Security Lint and Supply-chain Scan added 2026-10-12 (WP 0-5).
#       Both are job-level gated on the change selector, so on a dev PR that
#       does not touch workflows or lockfiles they report `skipped`, which
#       branch protection counts as passing (the same as Client Unit Tests and
#       Rust Unit Tests). On main the selector runs everything, so the release
#       gate sees them run. Names read off ci.yml's non-matrix `name:` keys and
#       confirmed against PR #2309's check runs.
#
#       Server Deadlock & Tag Tests added 2026-11-14. The deadlock pass, the
#       tag-gated tests and the real-SFU proofs moved out of Server Build & Test
#       (ubuntu-latest) into this job so they run beside the race step. Job-level
#       gated like Workflow Security Lint: `skipped` on a dev PR with no server
#       change, a full run on main. Server Race Tests (db, service, api)
#       and Server Coverage Floor added the same day and gated the same way:
#       the Linux race run is split over two runners and the floor job merges
#       both coverage profiles.
#
#       Client E2E (web portal) added 2026-12-05 for 3.0.0, which marks the
#       browser client stable. It was `continue-on-error` and named
#       "Client E2E (web portal, non-blocking)" until then; 176 of its 179 job runs
#       on dev pushes from 2026-11-22 to 2026-12-05 passed, and the 3 red ones were the
#       2026-11-27 Playwright install outage, not the suite. Job-level gated on
#       the `webclient` capability like Workflow Security Lint: `skipped` on a
#       dev PR with no web-client change, a full run on main.
#
#       Protocol N-1 Compatibility (release) added 2026-12-05 (3.0.0 epoch 2).
#       Job-level gated to PRs into main and pushes to main, like Server Docker
#       Build, but with no matrix, so on a dev PR it reports `skipped` under its
#       own name and passes. Pinning it here is what makes
#       scripts/release/verify-gate-evidence.mjs demand it green on the
#       push-to-main run of a tagged commit.
#
#       Reconciled with the live rule 2026-12-12. The live rule had drifted to 18
#       contexts with strict off; this list is those 18 plus Server Lint &
#       Invariants, Secret Scan, Client E2E (Deck), Client E2E (web portal),
#       Android APK and Node policy (refused major), plus the release-only and
#       CodeQL contexts above. Names were read off the check runs of 30 merged
#       dev PR heads, every one of which reported each name here (most as
#       `skipped` when the change selector did not pick the job). Secret Scan
#       has no `if:` and always runs; the other five are job-level gated on a
#       capability like Client Unit Tests, so they report `skipped` and pass.
#
#       Client Unit Tests (half-hour time zone) added 2026-12-12. The second
#       pass of the unit suite, at TZ=America/St_Johns, moved out of Client Unit
#       Tests into this job so the two run side by side. Gated on `client` like
#       Client Unit Tests, so it reports `skipped` on a dev PR without a client
#       change. Until the owner re-applies this list, a red time zone pass
#       shows on the PR but does not block its merge.
#
#       Baseline Raise Label added 2026-12-12. It comes from
#       .github/workflows/baseline-label.yml, not ci.yml, so that adding or
#       removing the raise-baseline label re-runs only that job. The workflow
#       runs on every pull request into dev with no path filter and the job has
#       no `if:`, so it always reports. It never runs on a push, so
#       scripts/release/verify-gate-evidence.mjs leaves it out of the release
#       gate (PULL_REQUEST_ONLY_CONTEXTS). Read the name off a PR's check runs
#       after the workflow first reports, before running this script.
#
#       CodeQL is the default-setup aggregate check; the three Analyze jobs are
#       its per-language runs. Both are pinned: the aggregate can complete
#       before the Go and JavaScript runs finish, so the Analyze contexts make a
#       merge wait for them, and the release gate wants all four green.
#
#       Full CI gate / All jobs passed added 2026-12-12. A draft PR now runs
#       only the quick jobs; the rest carry a draft condition and report
#       `skipped`, which passes, until the PR is marked ready and a new run
#       starts. This context is the one a draft run cannot produce: its caller
#       job is skipped on a draft, and a skipped reusable-workflow call reports
#       only under the caller's name ("Full CI gate"), so this name stays
#       "Expected" until a run that is not a draft has finished every job (seen
#       on release.yml runs whose `uses:` jobs were skipped). It fails when any
#       job it waits on failed or was cancelled. Pushes run it too, so the
#       release gate finds it on the push-to-main run. Pin the inner name, never
#       the caller's. Until the owner re-applies this list, a merge right after
#       a draft is marked ready can still land on the draft run's skipped
#       results; nothing breaks in the meantime.
#
#       strict stays false, as live. Every push to dev completes the full suite on
#       the merged tree (see ci.yml's `on:`), and the release gate reads only
#       the push-to-main run, so neither leans on PR heads being up to date.
#       strict: true would make every open PR re-run its whole matrix after
#       each merge.
#
#       Deliberately NOT pinned, and why:
#         Server Docker Build (verify)  reports "skipping" on a dev PR
#                                       (if: ref_name=='main' || base_ref=='main')
#         Tauri Full Build (...)        reports "skipping" on a dev PR, under the
#                                       UNEXPANDED matrix name -- the job is
#                                       skipped before matrix expansion
#         N-1 client compatibility      protocol-compat.yml is path-filtered, so
#                                       on most PRs it never reports at all
#
#       A required check that never reports blocks every PR forever. Re-read the
#       names before changing the list:
#           gh api repos/J3vb/OwnCord/commits/<dev PR head sha>/check-runs
#       scripts/release/verify-gate-evidence.test.mjs fails when a name here is
#       not a job that ci.yml (or CodeQL default setup) produces.
#
# This file is the source of truth for the dev required checks. Editing it
# changes nothing on GitHub: the owner applies it by running it.
#
# To undo:
#   gh api -X DELETE repos/J3vb/OwnCord/branches/dev/protection
set -euo pipefail

REPO="${REPO:-J3vb/OwnCord}"

gh api -X PUT "repos/${REPO}/branches/dev/protection" --input - <<'JSON'
{
  "required_status_checks": {
    "strict": false,
    "contexts": [
      "Full CI gate / All jobs passed",
      "Server Build & Test (ubuntu-latest)",
      "Server Build & Test (windows-latest)",
      "Server Lint & Invariants",
      "Server Deadlock & Tag Tests",
      "Server Race Tests (db, service, api)",
      "Server Coverage Floor",
      "Client Static Checks",
      "Client Unit Tests",
      "Client Unit Tests (half-hour time zone)",
      "Node policy (refused major)",
      "Rust Unit Tests",
      "Repository Hygiene",
      "Docs & Ledger Consistency",
      "Baseline Raise Label",
      "Secret Scan",
      "Client E2E (Playwright)",
      "Client E2E (parity subset, blocking)",
      "Client E2E (Deck)",
      "Admin Panel E2E (real server)",
      "Client E2E (real server and media)",
      "Client E2E (Windows native)",
      "Client E2E (web portal)",
      "Android APK",
      "CodeQL",
      "Analyze (go)",
      "Analyze (javascript-typescript)",
      "Analyze (actions)",
      "Workflow Security Lint",
      "Supply-chain Scan",
      "Protocol N-1 Compatibility (release)"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "required_approving_review_count": 0,
    "dismiss_stale_reviews": false,
    "require_code_owner_reviews": false
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": false,
  "required_linear_history": false
}
JSON

echo
echo "Applied. Verifying:"
gh api "repos/${REPO}/branches/dev/protection" -q '
  "  PR required:      " + ((.required_pull_request_reviews != null)|tostring),
  "  approvals needed: " + (.required_pull_request_reviews.required_approving_review_count|tostring),
  "  applies to admins:" + (.enforce_admins.enabled|tostring),
  "  strict:           " + (.required_status_checks.strict|tostring),
  "  force pushes:     " + (.allow_force_pushes.enabled|tostring),
  "  required checks:  " + ((.required_status_checks.contexts // []) | length | tostring)'
