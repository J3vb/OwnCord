#!/usr/bin/env bash
# Integration evidence for a dev squash commit (G-03 as amended 2026-08-31).
#
# dev is squash-merge-only and, since 2026-09-30, ci.yml also runs on every push
# to dev, so a squash commit carries its own full-matrix run — the direct catch
# for a merge-combination break two individually-green PR heads could not see.
# This script is the older, independent construction that predates that trigger:
# it proves the PR-head evidence transfers to the squash commit, which holds
# when the PR was up to date with dev at merge, because then its head names the
# same tree the squash commit lands. dev's branch rule does not force that
# (required_status_checks.strict is off), so a FAIL here is expected for a PR
# merged while behind; the dev-push run is the evidence for such a commit. It
# turns the check into a per-commit statement a phase-exit or hold-point
# evidence block can cite as a command with output, instead of an assumption:
#
# SCOPE, since `dfa5f66a`. This asserts that the two commits name the same
# TREE. It says nothing about how much of the matrix ran on that tree, and
# since the change selector landed that is no longer "all of it": ci.yml picks
# jobs from the diff on a pull request into dev, so a PR head carries evidence
# for the capabilities its diff selected and `skipped` for the rest. The two
# `Server Build & Test` legs are the ones to read carefully — they always run
# and gate their steps, so a green leg on a dev PR can mean the server was not
# selected at all. Release evidence does not rest on this: a tagged commit sits
# on main, where the selector answers `--all`, and
# scripts/release/verify-gate-evidence.mjs is what checks it.
#
#   bash scripts/release/verify-integration-tree.sh <squash-sha> [<squash-sha>...]
#
# For each squash commit: parse the pull-request number from the "(#N)"
# subject suffix every squash merge carries, fetch refs/pull/N/head from
# origin, and assert both commits name the same git tree. Exits non-zero if
# any commit fails. Needs network access to origin.
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: bash scripts/release/verify-integration-tree.sh <squash-sha> [<squash-sha>...]" >&2
  exit 2
fi

fail=0
for sha in "$@"; do
  if ! subject=$(git log -1 --format=%s "$sha" 2>/dev/null); then
    echo "FAIL ${sha}: unknown commit (fetch the branch that carries it first)" >&2
    fail=1
    continue
  fi
  if [[ "$subject" =~ \(#([0-9]+)\)$ ]]; then
    pr="${BASH_REMATCH[1]}"
  else
    echo "FAIL ${sha}: subject does not end in (#N), so it is not the squash of a PR: ${subject}" >&2
    fail=1
    continue
  fi
  git fetch -q --no-tags origin "refs/pull/${pr}/head"
  head_tree=$(git rev-parse "FETCH_HEAD^{tree}")
  squash_tree=$(git rev-parse "${sha}^{tree}")
  if [ "$head_tree" = "$squash_tree" ]; then
    echo "PASS ${sha} (PR #${pr}): squash tree == PR head tree ${head_tree}"
  else
    echo "FAIL ${sha} (PR #${pr}): squash tree ${squash_tree} != PR head tree ${head_tree} — the merged tree was never CI-tested as-is" >&2
    fail=1
  fi
done
exit "$fail"
