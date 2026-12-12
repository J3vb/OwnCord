#!/usr/bin/env node
// The decisions behind CI's automatic re-run, kept out of inline workflow bash
// so they have tests.
//
//   node scripts/ci/ci-rerun.mjs rerun <run-id>   (ci-rerun.yml)
//   node scripts/ci/ci-rerun.mjs dev-status       (ci.yml, pull requests into dev)
//   node --test scripts/ci/ci-rerun.test.mjs
//
// Both read GITHUB_REPOSITORY and GH_TOKEN (or GITHUB_TOKEN), and append to
// GITHUB_STEP_SUMMARY when it is set.
//
// rerun: waits for the run to finish, then writes its failed jobs (and the
// failing test names their logs show) to the step summary BEFORE asking for a
// re-run, so a first-attempt failure stays on record even when the re-run goes
// green or is cancelled. A push run on dev is not re-run once dev has moved
// past its commit: the re-run would join the dev concurrency group and be
// cancelled by, or displace, the newer commit's run, and the commit would read
// "cancelled" instead of red. The newer run tests a tree that contains it.
// The same holds for a pull request run whose commit is no longer the head of
// an open pull request: its re-run would join the pull request's concurrency
// group and cancel the newer commit's run. When the pull request cannot be
// found or read, the run is not re-run either: a missed re-run costs a manual
// click, a wrong one silently cancels the head's CI.
//
// dev-status: warns, never fails, when the newest finished CI run on dev is
// red, so an author knows before merging on top of it.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.github.com";
export const CI_PATH = ".github/workflows/ci.yml";
const FAILED = new Set(["failure", "timed_out"]);
const RED = new Set(["failure", "timed_out", "startup_failure"]);
const MAX_LOGS = 10;
const MAX_NAMES = 15;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A small REST client. Retries a dropped connection or a 5xx twice; anything
// else is the caller's answer.
export function client({ token, fetchImpl = fetch, wait = sleep } = {}) {
  async function call(method, path, { text = false } = {}) {
    const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (token) headers.Authorization = `Bearer ${token}`;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${API}${path}`, { method, headers });
      } catch (err) {
        if (attempt >= 2) throw new Error(`${method} ${path}: ${err.message}`, { cause: err });
      }
      if (res?.ok) {
        if (text) return res.text();
        return res.status === 204 ? null : res.json().catch(() => null);
      }
      if (res && (attempt >= 2 || res.status < 500)) {
        throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
      }
      await wait(2000 * 2 ** attempt);
    }
  }
  return {
    get: (path) => call("GET", path),
    text: (path) => call("GET", path, { text: true }),
    post: (path) => call("POST", path),
  };
}

const stamp = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;

// failedTestNames reads the names of failing tests out of a job log, for the
// runners this repository uses: go test, cargo test, vitest, node:test and
// Playwright. Best effort: a log it cannot read gives an empty list, and the
// job name is still recorded.
export function failedTestNames(log, limit = MAX_NAMES) {
  const names = [];
  const add = (n) => {
    const name = n.trim();
    if (name && !names.includes(name)) names.push(name);
  };
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(stamp, "");
    let m;
    if ((m = /^\s*--- FAIL: (\S+)/.exec(line))) add(m[1]);
    else if ((m = /^test (\S+) \.\.\. FAILED$/.exec(line))) add(m[1]);
    else if ((m = /^\s*(?:FAIL|×)\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?\b.*)$/.exec(line))) add(m[1]);
    else if ((m = /^\s*\d+\) (\[[\w-]+\] › .+)$/.exec(line))) add(m[1]);
    else if ((m = /^not ok \d+ - (.+)$/.exec(line))) add(m[1]);
  }
  return names.slice(0, limit);
}

// prState says whether a pull request run's commit is still worth re-running.
// pulls holds the run's pull requests as the pulls API returns them now (the
// run object's own copy of each head is a snapshot), or an Error when they
// could not be read. null means the run is current.
export function prState(run, pulls) {
  const sha = run.head_sha.slice(0, 8);
  if (pulls instanceof Error)
    return `its pull request could not be read (${pulls.message}), so it is not known whether ${sha} is still the head`;
  const open = pulls.filter((p) => p.state === "open");
  if (!open.length)
    return `no open pull request has ${sha} as its head (closed, merged or not found)`;
  if (open.some((p) => p.head?.sha === run.head_sha)) return null;
  const pr = open[0];
  return `pull request #${pr.number} has moved to ${String(pr.head?.sha).slice(0, 8)} since ${sha}; the newer commit's run covers it, so this run is left red rather than re-run`;
}

// decide says what to do with a finished CI run. devTip is dev's head commit,
// read only for a push to dev; pulls is read only for a pull request run (see
// prState), and a pull request run without it is not re-run.
export function decide(run, devTip, pulls = null) {
  if (run.path !== CI_PATH) return { action: "error", why: `run ${run.id} is not a CI run` };
  if (run.status !== "completed") return { action: "none", why: "the run did not finish in time" };
  if (run.run_attempt !== 1) return { action: "none", why: "a later attempt was already re-run" };
  // A cancelled run was superseded; a green one needs nothing.
  if (run.conclusion !== "failure")
    return { action: "none", why: `the run ended ${run.conclusion}` };
  if (run.event === "push" && run.head_branch === "dev" && devTip && devTip !== run.head_sha) {
    return {
      action: "keep-red",
      why: `dev has moved to ${devTip.slice(0, 8)} since ${run.head_sha.slice(0, 8)}; the newer commit's run covers this tree, so this run is left red rather than re-run`,
    };
  }
  if (run.event === "pull_request") {
    const why = prState(run, pulls ?? new Error("not read"));
    if (why) return { action: "keep-red", why };
  }
  return { action: "rerun", why: "first attempt failed" };
}

// runPulls reads the current state of a pull request run's pull requests. The
// run lists same-repository pull requests by number; when it lists none (a
// closed pull request drops out of the list), the head branch is searched.
// Errors come back as the value, so the caller records them.
export async function runPulls(api, repo, run) {
  try {
    // The run's list also carries pull requests whose base is this branch.
    const numbers = (run.pull_requests ?? [])
      .filter((p) => p.head?.ref === run.head_branch)
      .map((p) => p.number)
      .filter(Number.isInteger);
    if (numbers.length)
      return await Promise.all(numbers.map((n) => api.get(`/repos/${repo}/pulls/${n}`)));
    const owner = run.head_repository?.owner?.login;
    if (!owner || !run.head_branch) throw new Error("the run names no head branch");
    const head = encodeURIComponent(`${owner}:${run.head_branch}`);
    const found = await api.get(`/repos/${repo}/pulls?state=all&head=${head}&per_page=100`);
    if (!Array.isArray(found)) throw new Error("unexpected reply from the pulls API");
    return found;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

// One pass that escapes backslashes along with the table and markup
// characters, so a backslash in a name cannot cancel the escape after it.
export const cell = (s) =>
  String(s)
    .replace(/[\\|`<>[\]]/g, "\\$&")
    .replace(/\r?\n/g, " ");

export function renderSummary(run, failedJobs, decision, repo) {
  const url = `https://github.com/${repo}/actions/runs/${run.id}`;
  const out = [
    `## Attempt 1 of CI run [${run.id}](${url})`,
    "",
    `${run.event} on \`${run.head_branch}\` at \`${run.head_sha.slice(0, 8)}\`, ${failedJobs.length} failed job(s).`,
    "",
  ];
  if (failedJobs.length) {
    out.push("| Job | Failing tests |", "| --- | --- |");
    for (const j of failedJobs) {
      const tests =
        j.tests === null
          ? "_log not read_"
          : j.tests.length
            ? j.tests.join(", ")
            : "_none named in the log_";
      out.push(`| [${cell(j.name)}](${j.html_url}) | ${cell(tests)} |`);
    }
    out.push("");
  }
  const verdict = {
    rerun:
      "Re-running the failed jobs once. If attempt 2 passes, this table is the record of the failure.",
    "keep-red": `Not re-run: ${decision.why}.`,
    none: `Nothing to re-run: ${decision.why}.`,
  }[decision.action];
  out.push(verdict, "");
  return out.join("\n");
}

async function pages(api, path, key) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const batch = (
      await api.get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`)
    )[key];
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

export async function rerun({
  api,
  repo,
  runId,
  summary = () => {},
  log = console.log,
  wait = sleep,
  polls = 80,
}) {
  if (!/^\d+$/.test(String(runId))) throw new Error(`run id must be a number, got '${runId}'`);
  let run;
  for (let i = 0; i < polls; i++) {
    run = await api.get(`/repos/${repo}/actions/runs/${runId}`);
    if (run.status === "completed") break;
    await wait(10_000);
  }
  log(
    `run ${runId}: ${run.path} ${run.status} ${run.conclusion ?? "none"} attempt ${run.run_attempt}`,
  );

  let devTip = null;
  if (run.event === "push" && run.head_branch === "dev" && run.conclusion === "failure") {
    devTip = (await api.get(`/repos/${repo}/branches/dev`)).commit.sha;
  }
  let pulls = null;
  if (
    run.event === "pull_request" &&
    run.status === "completed" &&
    run.conclusion === "failure" &&
    run.run_attempt === 1
  ) {
    pulls = await runPulls(api, repo, run);
  }
  const decision = decide(run, devTip, pulls);
  if (decision.action === "error") throw new Error(decision.why);

  if (decision.action !== "none") {
    const jobs = await pages(api, `/repos/${repo}/actions/runs/${runId}/attempts/1/jobs`, "jobs");
    const failedJobs = jobs.filter((j) => FAILED.has(j.conclusion));
    for (const [i, job] of failedJobs.entries()) {
      job.tests = null;
      if (i >= MAX_LOGS) continue;
      try {
        job.tests = failedTestNames(await api.text(`/repos/${repo}/actions/jobs/${job.id}/logs`));
      } catch (err) {
        log(`could not read the log of job ${job.id}: ${err.message}`);
      }
    }
    // Written before the re-run is requested: a cancelled re-run must not
    // take the record with it.
    summary(renderSummary(run, failedJobs, decision, repo));
    const names = failedJobs.map((j) => j.name).join(", ");
    if (decision.action === "keep-red") {
      log(`::warning title=CI run ${runId} left red::${decision.why}. Failed: ${names}`);
      return decision;
    }
    log(`::notice title=CI run ${runId} attempt 1 failed::${names}`);
    await api.post(`/repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`);
    log(
      `Re-running the failed jobs of run ${runId}: https://github.com/${repo}/actions/runs/${runId}`,
    );
    return decision;
  }
  summary(renderSummary(run, [], decision, repo));
  log(`Nothing to re-run: ${decision.why}.`);
  return decision;
}

// latestDevVerdict picks the newest finished run that reached a verdict. A
// cancelled or skipped run was superseded and says nothing about dev.
export function latestDevVerdict(runs) {
  const sorted = [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const run = sorted.find(
    (r) => r.status === "completed" && (r.conclusion === "success" || RED.has(r.conclusion)),
  );
  return run ? { run, red: RED.has(run.conclusion) } : null;
}

export async function devStatus({ api, repo, summary = () => {}, log = console.log }) {
  let verdict;
  try {
    const body = await api.get(
      `/repos/${repo}/actions/workflows/ci.yml/runs?branch=dev&event=push&status=completed&per_page=30`,
    );
    verdict = latestDevVerdict(body.workflow_runs ?? []);
  } catch (err) {
    log(`::notice::could not read dev's CI status: ${err.message}`);
    return null;
  }
  if (!verdict) {
    log("No finished CI run on dev to compare against.");
    return null;
  }
  const { run, red } = verdict;
  const where = `${run.head_sha.slice(0, 8)} (${run.html_url})`;
  if (red) {
    const msg = `The newest finished CI run on dev, for ${where}, ended ${run.conclusion}. Check whether your change is affected before merging on top of it.`;
    log(`::warning title=dev is red::${msg}`);
    summary(`:warning: ${msg}\n`);
  } else {
    log(`dev is green: the newest finished CI run, for ${where}, passed.`);
  }
  return verdict;
}

async function main(argv) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY is not set");
  const api = client({ token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "" });
  const file = process.env.GITHUB_STEP_SUMMARY;
  const summary = (md) => file && appendFileSync(file, `${md}\n`);
  const [cmd, arg] = argv;
  if (cmd === "rerun") return rerun({ api, repo, runId: arg, summary });
  if (cmd === "dev-status") return devStatus({ api, repo, summary });
  throw new Error("usage: ci-rerun.mjs rerun <run-id> | dev-status");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.log(`::error::${err.message}`);
    process.exit(1);
  });
}
