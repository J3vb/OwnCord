# Pull Request

<!-- Base branch: PRs target `dev`, not `main`. `main` carries releases only.
     See docs/contributing.md#branch-and-pr-model. The Docker and Tauri Full
     Build jobs are gated on `main` and report as skipped here — that is
     expected. -->

## Summary

<!-- What does this PR do? 1-3 bullet points -->

-

## Changes

<!-- List the key changes made -->

-

## Pre-flight

<!-- Outside contributors: you may leave this section blank. Maintainers fill it.
     The three parts CLAUDE.md's "AI Quality Guardrails" require before code is
     written. An unattended run (bughunt-fix, a routine, a CI-triggered session)
     records them here so a reviewer can see what was assumed. -->

- Affected files:
- State mutations:
- Edge case 1, handled and tested:
- Edge case 2, handled and tested:

## Process

<!-- Outside contributors: you may leave this section blank. Maintainers fill it.
     One line each, so the weekly setup review can count how the work was
     built and reviewed straight from the PRs. -->

- Built by: <!-- Sonnet worker / main session / person -->
- Review: <!-- opus-reviewer / Sonnet reviewer / fable-reviewer / skipped (low-risk, say why).
     Skipping is only for docs, tests, CI/config, budget or lockfile bumps, or under about 50
     changed lines with no logic. New files, new goroutines, handlers, middleware, Rust or
     call/voice lifecycle code, and anything touching server/ws, db or auth are never low-risk.
     ws, db, auth, voice, migration or crypto code needs opus-reviewer or fable-reviewer here
     (the PR Process Check fails a Sonnet review or a skip). Keep this section even in batch PRs. -->
- Reviewed at: <!-- the commit the review read, e.g. `a1b2c3d`. If commits land after it on a
     server/ws, db, auth, voice, migration or crypto PR, the same reviewer reads
     `git diff <reviewed>..HEAD` before merge and this line moves to the new head. -->
- Accepted risks: <!-- none, or each one: what, why, accepted by @J3vb -->

## Test Plan

- [ ] `npm run check` passes from the repository root — the one entry point that
      runs what CI gates on. `check:server` / `check:client` / `check:rust` /
      `check:hygiene` / `check:docs` run a single stack if that is all you touched
- [ ] Manual testing done (describe below)
- [ ] Generated files were regenerated, not hand-edited — see "Generated code"
      in the root `CLAUDE.md` for the full list and the command for each. CI fails on
      drift. (`.superpowers/FINDINGS.md` is untracked and rendered in CI; edit the
      ledger, never the rendering)
- [ ] Docs updated — anything under `docs/architecture/` (incl. `ux/`) whose
      "Source of truth" files this PR touches is updated in the same PR
      (their maintenance rule), and reference docs (`api.md`, `protocol.md`,
      `schema.md`, `server-configuration.md`) reflect any surface changes

## Scope

<!-- What adjacent work did you deliberately leave out, and why? A written
     deferral is a deliverable — see docs/contributing.md#commit-format. -->

Not included:

> **No security detail in this PR.** This repository is public, so the
> description, the commits and the branch name are all disclosure channels. If
> this change repairs a vulnerability, report it through
> [private security reporting](https://github.com/J3vb/OwnCord/security/advisories/new)
> first and describe only the control this PR adds.

## Screenshots

<!-- If UI changes, link before/after screenshots. A PR that changes client CSS needs a link
     or `none: <why>` here (the PR Process Check fails without it). -->

## Related Issues

<!-- Link any related issues: Fixes #123, Relates to #456 -->
