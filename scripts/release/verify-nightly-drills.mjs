#!/usr/bin/env node
// Fail the release when the latest nightly upgrade rehearsal or the latest
// Nightly Test Depth run is not green.
//
//   node scripts/release/verify-nightly-drills.mjs        # assert, using $GITHUB_TOKEN
//   node --test scripts/release/verify-nightly-drills.test.mjs
//
// release.yml calls upgrade-rehearsal.yml with `release: true`, which skips the
// failure and recovery drills, so the drills only ever run on the nightly. From
// 2026-10-02 the nightly failed every night in drill phase R while two betas
// shipped, because nothing on the release path read it. Nightly Test Depth went
// the same way after 2026-11-21: red every night (the long soak, the mutation
// baseline) with nothing on the release path reading it. This script is that
// read: for each nightly, the newest completed run must have concluded
// `success`, and must be recent enough to describe the code being released.
//
// Which runs count, per workflow (NIGHTLIES below):
// - A scheduled run always reports the default branch (`main`) as its branch,
//   although both workflows check out and test `dev`. `main` here is the filter
//   that selects the nightly, not a claim about what it tested.
// - Nightly Test Depth also counts a manual run dispatched on `dev`
//   (`gh workflow run nightly-test-depth.yml --ref dev`): it runs dev's copy of
//   the file over the same pinned `dev` revision, so it proves a fix the same
//   day instead of waiting for the next schedule. A dispatch from any other
//   branch runs that branch's copy of the file and does not count. Two
//   dispatches on dev cancel each other (the workflow's concurrency group);
//   a cancelled newest run counts as red, so start another one.
// - The upgrade rehearsal counts scheduled runs only: a manual run can pass
//   `release: true` and skip the drills this gate exists for.
//
// ALLOW_RED_NIGHTLY=true releases anyway and prints a warning: the escape hatch
// for an emergency release. release.yml sets it from the dry run's
// `allow_red_nightly` input or, for a tag push (which has no inputs), from the
// `RELEASE_ALLOW_RED_NIGHTLY` repository variable.
//
// A script rather than a `run:` block for the reason verify-gate-evidence.mjs
// gives: a step that exists only in release.yml first executes at tag time.
// ci.yml runs the test file against fixtures on every pull request.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WORKFLOW = "upgrade-rehearsal.yml";
export const TEST_DEPTH_WORKFLOW = "nightly-test-depth.yml";

export const NIGHTLIES = [
  {
    workflow: WORKFLOW,
    sources: [{ event: "schedule", branch: "main" }],
    why: "its failure and recovery drills are the only run of them",
  },
  {
    workflow: TEST_DEPTH_WORKFLOW,
    sources: [
      { event: "schedule", branch: "main" },
      { event: "workflow_dispatch", branch: "dev" },
    ],
    why: "its long-session soak, fuzzing and full mutation baseline run only there",
    alsoCounts: "nor a run started on dev",
  },
];

// Three nights: one scheduled run GitHub drops under load is not a reason to
// block a release, three in a row means the nightly is not running at all.
export const MAX_AGE_HOURS = 72;

// newestFirst merges the run lists of one workflow's sources into one list,
// newest first, each run once.
export function newestFirst(lists) {
  const byId = new Map();
  for (const list of lists) for (const run of list) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function problemWith(latest, workflow, now, alsoCounts) {
  if (!latest) {
    const extra = alsoCounts ? ` (${alsoCounts})` : "";
    return `no completed scheduled ${workflow} run found${extra}`;
  }
  if (latest.conclusion !== "success") {
    return `the latest nightly ${workflow} run concluded ${latest.conclusion}: ${latest.html_url}`;
  }
  const ageHours = (now.getTime() - Date.parse(latest.created_at)) / 3_600_000;
  if (!(ageHours <= MAX_AGE_HOURS)) {
    return `the latest green nightly ${workflow} run is ${Math.floor(ageHours)}h old (limit ${MAX_AGE_HOURS}h), so the nightly is not running: ${latest.html_url}`;
  }
  return null;
}

// evaluate decides on one nightly's runs, newest first, as the workflow runs
// API returns them. It returns the lines to print and whether the release may
// go ahead.
export function evaluate(
  runs,
  {
    now = new Date(),
    allowRed = false,
    workflow = WORKFLOW,
    why = NIGHTLIES[0].why,
    alsoCounts = undefined,
  } = {},
) {
  const latest = runs.find((r) => r.status === "completed");
  const problem = problemWith(latest, workflow, now, alsoCounts);
  if (!problem) {
    return {
      ok: true,
      lines: [
        `nightly ${workflow} is green (${latest.created_at}, ${latest.event ?? "run"} on ${latest.head_branch ?? "?"}, workflow revision ${latest.head_sha}): ${latest.html_url}`,
      ],
    };
  }
  if (allowRed) {
    return {
      ok: true,
      lines: [
        `::warning::releasing past a red nightly (allow_red_nightly input or RELEASE_ALLOW_RED_NIGHTLY repository variable; remove the variable after this release): ${problem}`,
      ],
    };
  }
  return {
    ok: false,
    lines: [
      `::error::${problem}`,
      `A release needs a green nightly ${workflow}: ${why}. ` +
        "Fix the nightly, or for an emergency release set allow_red_nightly (dry run) or the " +
        "RELEASE_ALLOW_RED_NIGHTLY repository variable (tag push).",
    ],
  };
}

// evaluateAll decides on every nightly: the release goes ahead only when each
// one does. `runsByWorkflow` maps a workflow file name to its runs.
export function evaluateAll(runsByWorkflow, opts = {}) {
  let ok = true;
  const lines = [];
  for (const nightly of NIGHTLIES) {
    const result = evaluate(runsByWorkflow[nightly.workflow] ?? [], {
      ...opts,
      workflow: nightly.workflow,
      why: nightly.why,
      alsoCounts: nightly.alsoCounts,
    });
    ok &&= result.ok;
    lines.push(...result.lines);
  }
  return { ok, lines };
}

async function fetchRuns(repo, token, workflow, { event, branch }) {
  const url =
    `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs` +
    `?branch=${branch}&event=${event}&status=completed&per_page=5`;
  const res = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
  const body = await res.json();
  return body.workflow_runs;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) {
    console.error("GITHUB_REPOSITORY and GITHUB_TOKEN must be set");
    process.exit(2);
  }
  const runsByWorkflow = {};
  for (const { workflow, sources } of NIGHTLIES) {
    const lists = await Promise.all(sources.map((s) => fetchRuns(repo, token, workflow, s)));
    runsByWorkflow[workflow] = newestFirst(lists);
  }
  const { ok, lines } = evaluateAll(runsByWorkflow, {
    allowRed: process.env.ALLOW_RED_NIGHTLY === "true",
  });
  for (const line of lines) console.log(line);
  if (!ok) process.exit(1);
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) await main();
