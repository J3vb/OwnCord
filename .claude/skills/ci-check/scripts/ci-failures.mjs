#!/usr/bin/env node
// Red GitHub Actions checks without reading whole job logs. Lists the failed
// checks of a PR (or a commit or run), prints the failing step and the part
// of its log that shows the error, and names a known flake when one matches.
// Full logs go to temp files.
//
//   node .claude/skills/ci-check/scripts/ci-failures.mjs [<pr> | --sha <sha> | --run <run-id>] [--repo owner/name]
//
// No argument means the commit at HEAD. Needs `gh` (REST only). Exit 0 when
// nothing failed, 1 when something did, 2 on a setup error.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { excerpt } from "./verify.mjs";

// Signatures of failures that are not the change's fault, from the ci-check
// skill's flake table. `job` narrows a signature to jobs whose name matches.
const FLAKES = [
  {
    re: /runtime\.scanstack|runtime\.\(\*unwinder\)\.next|unexpected fault address 0xffffffffffffffff/,
    job: /windows/i,
    say: "Go runtime GC fault under -race on Windows, not your change. Re-run the job.",
  },
  {
    re: /Install Playwright browser|has timed out after 12 minutes|Terminate orphan process: .*playwright install/,
    say: "Runner apt mirror outage during the Playwright install. Re-run the failed jobs.",
  },
  {
    re: /Lazy deopt after a fast API call/,
    say: "Node 26 V8 bug in the Vite dev server. Re-run; if it repeats, --no-turbo-fast-api-calls was lost from Client/playwright.config.ts.",
  },
  {
    re: /TestTheLoadTest[\s\S]*(panic: test timed out|timed out after)/,
    say: "Load test hit its timeout on a slow runner. One re-run, not a skip.",
  },
  {
    re: /(native|fullstack)\/long-session\.spec\.ts|native-extra\.spec\.ts|native\/smoke\.spec\.ts|native-voice\/interop\.spec\.ts/,
    say: "Spec on the known-flaky list. One re-run, not a skip; name the spec in the PR if it repeats.",
  },
  {
    re: /^\s*\d+ flaky\b/m,
    unless: /^\s*\d+ failed\b/m,
    say: "Every failure passed on retry, but failOnFlakyTests fails the job. One re-run, not a skip.",
  },
];

function parseArgs(argv) {
  const o = { pr: null, sha: null, run: null, repo: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sha") o.sha = argv[++i];
    else if (a === "--run") o.run = argv[++i];
    else if (a === "--repo") o.repo = argv[++i];
    else if (/^#?\d+$/.test(a)) o.pr = a.replace("#", "");
    else return null;
  }
  return o;
}

function gh(path) {
  const r = spawnSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Error(`gh not available: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(`gh api ${path}: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
  return r.stdout;
}
const ghJson = (path) => JSON.parse(gh(path));

function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const url = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).stdout.trim();
  const m = /[/:]([^/:]+)\/([^/]+?)(\.git)?$/.exec(url);
  if (!m) throw new Error("cannot tell the repository from origin; pass --repo owner/name");
  return `${m[1]}/${m[2]}`;
}

function pages(path, key) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const batch = ghJson(`${path}${sep}per_page=100&page=${page}`)[key];
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

const BAD = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
const clean = (t) =>
  t
    .split(/\r?\n/)
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""))
    .filter((l) => !/^##\[(group|endgroup)\]|^\[command\]/.test(l));

// The log lines between the start of the failing step and its first error.
function failingPart(log) {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  const err = lines.findIndex((l) => l.startsWith("##[error]"));
  if (err < 0) return clean(log).join("\n");
  let start = err;
  while (start > 0 && !lines[start].startsWith("##[group]Run ")) start--;
  return clean(lines.slice(start, err + 1).join("\n")).join("\n");
}

function flakeFor(jobName, text) {
  return FLAKES.find(
    (f) =>
      f.re.test(`${jobName}\n${text}`) &&
      (!f.job || f.job.test(jobName)) &&
      !(f.unless && f.unless.test(text)),
  );
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o) {
    console.error(
      "usage: ci-failures.mjs [<pr> | --sha <sha> | --run <run-id>] [--repo owner/name]",
    );
    return 2;
  }
  const repo = o.repo ?? repoSlug();
  let target;
  let jobs;
  if (o.run) {
    target = `run ${o.run}`;
    jobs = pages(`repos/${repo}/actions/runs/${o.run}/jobs`, "jobs").map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      conclusion: j.conclusion,
      actions: true,
      url: j.html_url,
    }));
  } else {
    let sha = o.sha;
    if (o.pr) sha = ghJson(`repos/${repo}/pulls/${o.pr}`).head.sha;
    if (!sha) sha = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    target = `${o.pr ? `PR #${o.pr} ` : ""}${sha.slice(0, 8)}`;
    jobs = pages(`repos/${repo}/commits/${sha}/check-runs`, "check_runs").map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      conclusion: c.conclusion,
      actions: c.app?.slug === "github-actions",
      url: c.details_url,
    }));
  }
  const failed = jobs.filter((j) => BAD.has(j.conclusion));
  const running = jobs.filter((j) => j.status !== "completed").length;
  const passed = jobs.filter((j) => j.conclusion === "success").length;
  console.log(
    `ci-failures: ${target}: ${failed.length} failed, ${running} running, ${passed} passed`,
  );

  for (const j of failed) {
    if (!j.actions) {
      console.log(`FAIL  ${j.name} (${j.conclusion}, not an Actions job) ${j.url ?? ""}`);
      continue;
    }
    const detail = ghJson(`repos/${repo}/actions/jobs/${j.id}`);
    const steps = (detail.steps ?? []).filter((s) => BAD.has(s.conclusion)).map((s) => s.name);
    const run = detail.run_id;
    console.log(
      `FAIL  ${j.name}  job ${j.id}, run ${run}, attempt ${detail.run_attempt}${steps.length ? `, step "${steps.join('", "')}"` : ""}`,
    );
    let log;
    try {
      log = gh(`repos/${repo}/actions/jobs/${j.id}/logs`);
    } catch (err) {
      console.log(`  log not available yet (${err.message})`);
      continue;
    }
    const file = join(tmpdir(), `owncord-job-${j.id}.log`);
    writeFileSync(file, log);
    const part = failingPart(log);
    for (const l of excerpt(part)) console.log(`  | ${l.slice(0, 300)}`);
    const flake = flakeFor(`${j.name}\n${steps.join("\n")}`, part);
    if (flake)
      console.log(
        `  known flake: ${flake.say}  Re-run: gh api -X POST repos/${repo}/actions/runs/${run}/rerun-failed-jobs`,
      );
    console.log(`  full log: ${file}`);
  }
  return failed.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`ci-failures: ${err.message}`);
    process.exitCode = 2;
  }
}
