#!/usr/bin/env node
// Fail the release when the latest nightly upgrade rehearsal, the latest
// Nightly Test Depth run or the latest supply-chain scan is not green.
//
//   RELEASE_SHA=<commit> node scripts/release/verify-nightly-drills.mjs   # assert, using $GITHUB_TOKEN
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
// Nightly Test Depth has two more rules, because a green run does not prove
// its mutation baseline ran: a scheduled run that starts in the daytime skips
// the mutation matrix, and a dispatch for a few shards skips the full score.
// - The newest run whose "Nightly full-surface mutation score" job ran (any
//   conclusion but `skipped`) is read from the jobs API, and that job must
//   have passed within MAX_AGE_HOURS. Runs that skipped it are passed over.
// - That run must have started after the dev commit this release contains
//   was committed (RELEASE_SHA's second parent when it is the dev-into-main
//   merge, else RELEASE_SHA itself). dev is PR-only, so a commit's committer
//   date is the moment GitHub put it on dev, and the pin job reads dev's tip
//   after the run was created: a run created later tested a dev that already
//   held the commit. A run created earlier may not have, so it does not count.
//
// Which runs count, per workflow (NIGHTLIES below):
// - A scheduled run always reports the default branch (`main`) as its branch,
//   although both workflows check out and test `dev`. `main` here is the filter
//   that selects the nightly, not a claim about what it tested.
// - Nightly Test Depth also counts a manual run dispatched on `dev`
//   (`gh workflow run nightly-test-depth.yml --ref dev`): it runs dev's copy of
//   the file over the same pinned `dev` revision, so it proves a fix the same
//   day instead of waiting for the next schedule. A dispatch from any other
//   branch runs that branch's copy of the file and does not count. A second
//   dispatch on dev waits for the running one rather than cancelling it; a
//   cancelled newest run still counts as red, so start another one.
// - The upgrade rehearsal counts scheduled runs only: a manual run can pass
//   `release: true` and skip the drills this gate exists for.
// - The supply-chain scan counts its Monday schedule (which scans main) and
//   the daily dispatch on dev. PRs and dev pushes fail only on advisories they
//   bring in, so this scan is where an advisory published later against a
//   dependency already on dev shows up; a red run, or a dispatch that stopped,
//   now blocks the next release instead of waiting for someone to look. A
//   weekly-only cadence cannot meet three nights, so it has its own age limit:
//   one missed Monday with no dispatch in between is still caught.
//
// A small patch release does not need its own Nightly Test Depth run (owner
// decision, 2026-12-28). When that nightly does not cover release X.Y.Z, Z > 0,
// the gate accepts the run that covered X.Y.0, if vX.Y.0 is an ancestor of the
// release and everything changed since then is small (PATCH_LIMITS) and outside
// calls, encryption, sign-in, the database and the protocol. Counting
// from X.Y.0 and not from the previous patch keeps a row of small patches from
// adding up unseen. X.Y.0's run is judged as of the moment X.Y.0 was published.
// The rehearsal and the supply-chain scan have no such exception.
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
import { riskyFiles } from "../checks/check-pr-process.mjs";
import { client } from "../ci/ci-rerun.mjs";

export const WORKFLOW = "upgrade-rehearsal.yml";
export const TEST_DEPTH_WORKFLOW = "nightly-test-depth.yml";
export const SUPPLY_CHAIN_WORKFLOW = "weekly-supply-chain.yml";
// The job's `name:` in nightly-test-depth.yml; the test file checks the two agree.
export const MUTATION_SCORE_JOB = "Nightly full-surface mutation score";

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
    requiredJob: MUTATION_SCORE_JOB,
    coversRelease: true,
  },
  {
    workflow: SUPPLY_CHAIN_WORKFLOW,
    sources: [
      { event: "schedule", branch: "main" },
      { event: "workflow_dispatch", branch: "dev" },
    ],
    why: "it is the full advisory scan of every lockfile, which pull requests and dev pushes do not run",
    alsoCounts: "nor a run started on dev",
    maxAgeHours: 8 * 24,
  },
];

// Three nights: one scheduled run GitHub drops under load is not a reason to
// block a release, three in a row means the nightly is not running at all.
// A nightly with its own `maxAgeHours` uses that instead.
export const MAX_AGE_HOURS = 72;

// newestFirst merges the run lists of one workflow's sources into one list,
// newest first, each run once.
export function newestFirst(lists) {
  const byId = new Map();
  for (const list of lists) for (const run of list) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function problemWith(latest, workflow, now, alsoCounts, maxAgeHours) {
  if (!latest) {
    const extra = alsoCounts ? ` (${alsoCounts})` : "";
    return `no completed scheduled ${workflow} run found${extra}`;
  }
  if (latest.conclusion !== "success") {
    return `the latest nightly ${workflow} run concluded ${latest.conclusion}: ${latest.html_url}`;
  }
  const ageHours = (now.getTime() - Date.parse(latest.created_at)) / 3_600_000;
  if (!(ageHours <= maxAgeHours)) {
    return `the latest green nightly ${workflow} run is ${Math.floor(ageHours)}h old (limit ${maxAgeHours}h), so the nightly is not running: ${latest.html_url}`;
  }
  return null;
}

// devCommitOf names the commit whose committer date bounds the accepted run:
// the dev side of a dev-into-main merge, or the commit itself otherwise.
// `commit` is the commits API's response for the release SHA.
export function devCommitOf(commit) {
  return commit.parents?.length >= 2 ? commit.parents[1].sha : commit.sha;
}

// jobRan returns the job called `name` unless it was skipped or is absent.
export function jobRan(jobs, name) {
  const job = (jobs ?? []).find((j) => j.name === name);
  return job && job.conclusion !== "skipped" ? job : null;
}

// The most a patch release may change since X.Y.0 and still use its nightly.
// Tests, docs and changelogs do not count.
export const PATCH_LIMITS = { files: 20, lines: 400 };
const NOT_SHIPPED = /^docs\/|\.md$|\.(test|spec)\.[cm]?[jt]s$|_test\.go$|(^|\/)(tests?|testdata)\//;
// Beyond the paths check-pr-process.mjs calls risky: a patch that touches calls,
// encryption, sign-in, permissions or the protocol anywhere in the tree needs its own run.
const NEEDS_OWN_RUN = [
  /^protocol\//,
  /^Client\/src\/features\/(connection|device-sign-in)\//,
  /voice|livekit|e2ee|crypt|tofu|dpapi|secret|credential|(^|[/_.-])auth|preauth/i,
  /permission|session|login|logout|sign-?(in|out)|password|recover|totp|token|vouch/i,
  /(^|\/)middleware\.go$|(^|[/_-])(perms?|gates?|access)([_./-]|$)/i,
  /(^|[/_-])(roles?|owner|identity|moderation_guards|device_code)([_./-]|$)/i,
  /(^|[/_-])(call|dm_ring|push_ring)|[a-z]Call(?!back)/,
  /(^|\/)(identity|role|cert)[^/]*\.ts$|\/(ws|http)_proxy\.rs$|\/(http_pool|proxy_common)\.rs$/i,
];
const needsOwnRun = (path) =>
  !NOT_SHIPPED.test(path) && !path.endsWith(".css") && NEEDS_OWN_RUN.some((re) => re.test(path));
// The compare API lists at most this many files and does not say it stopped.
const COMPARE_FILE_CAP = 300;

// patchBaseTag names the X.Y.0 tag a patch release belongs to, or null when
// `version` is not a patch release.
export function patchBaseTag(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return m && m[3] !== "0" ? `v${m[1]}.${m[2]}.0` : null;
}

// patchProblem says why the change from X.Y.0 to the release is not a small
// patch, or null when it is. `comparison` is the compare API's response.
export function patchProblem({ status, files }) {
  if (status !== "ahead") return `the release does not build on it (compare says "${status}")`;
  if (files.length >= COMPARE_FILE_CAP) return `it changes ${files.length} files or more`;
  const paths = files.flatMap((f) => [f.filename, f.previous_filename ?? []].flat());
  const risky = [...riskyFiles(paths), ...paths.filter(needsOwnRun)];
  if (risky.length > 0) return `it changes ${risky.slice(0, 5).join(", ")}`;
  const shipped = files.filter((f) => !NOT_SHIPPED.test(f.filename));
  const lines = shipped.reduce((sum, f) => sum + f.changes, 0);
  if (shipped.length > PATCH_LIMITS.files || lines > PATCH_LIMITS.lines) {
    return `it changes ${lines} lines in ${shipped.length} files (limit ${PATCH_LIMITS.lines} in ${PATCH_LIMITS.files})`;
  }
  return null;
}

// evaluatePatch decides whether a release that Nightly Test Depth does not
// cover may use the run that covered its X.Y.0. `patch` holds the `tag` and
// `comparison` of X.Y.0, and the `runs`, `jobsByRun`, `notBefore` and `now` its
// own gate had. It returns the lines to print, or the reason it may not.
export function evaluatePatch(patch, nightly) {
  const change = patchProblem(patch.comparison);
  if (change) {
    return { ok: false, reason: `not a small patch on ${patch.tag}: ${change}` };
  }
  const base = evaluate(patch.runs, {
    now: patch.now,
    workflow: nightly.workflow,
    why: nightly.why,
    alsoCounts: nightly.alsoCounts,
    requiredJob: nightly.requiredJob,
    jobsByRun: patch.jobsByRun,
    notBefore: patch.notBefore,
  });
  if (!base.ok) {
    const problem = base.lines[0].replace(/^::error::/, "");
    return { ok: false, reason: `${patch.tag} has no green nightly to lean on: ${problem}` };
  }
  return {
    ok: true,
    lines: [`small patch on ${patch.tag}, which had its own green run: ${base.lines[0]}`],
  };
}

const short = (sha) => String(sha).slice(0, 10);

function requiredJobProblem(
  covered,
  completed,
  { workflow, requiredJob, now, notBefore, maxAgeHours },
) {
  if (!covered) {
    return (
      `none of the last ${completed.length} completed ${workflow} runs ran the "${requiredJob}" job ` +
      "(a scheduled run that starts in the daytime, or a dispatch for some shards only, skips it); " +
      `start a full run on dev: gh workflow run ${workflow} --ref dev`
    );
  }
  const { run, job } = covered;
  if (job.conclusion !== "success") {
    return `"${requiredJob}" concluded ${job.conclusion} in the newest ${workflow} run that ran it: ${run.html_url}`;
  }
  const ageHours = (now.getTime() - Date.parse(run.created_at)) / 3_600_000;
  if (!(ageHours <= maxAgeHours)) {
    return `the newest ${workflow} run that passed "${requiredJob}" is ${Math.floor(ageHours)}h old (limit ${maxAgeHours}h): ${run.html_url}`;
  }
  if (notBefore && !(Date.parse(run.created_at) >= Date.parse(notBefore.date))) {
    return (
      `the newest ${workflow} run that passed "${requiredJob}" started ${run.created_at}, before dev commit ` +
      `${short(notBefore.sha)} (${notBefore.date}) that this release contains, so it did not test it; start a full run on dev: ${run.html_url}`
    );
  }
  return null;
}

// evaluate decides on one nightly's runs, newest first, as the workflow runs
// API returns them. `jobsByRun` maps a run id to its jobs (jobs API), needed
// only with `requiredJob`; `notBefore` ({sha, date}) is the dev commit the
// release contains. It returns the lines to print and whether the release may
// go ahead.
export function evaluate(
  runs,
  {
    now = new Date(),
    allowRed = false,
    workflow = WORKFLOW,
    why = NIGHTLIES[0].why,
    alsoCounts = undefined,
    requiredJob = undefined,
    jobsByRun = new Map(),
    notBefore = undefined,
    maxAgeHours = MAX_AGE_HOURS,
  } = {},
) {
  const completed = runs.filter((r) => r.status === "completed");
  const latest = completed[0];
  let problem = problemWith(latest, workflow, now, alsoCounts, maxAgeHours);
  let covered = null;
  if (!problem && requiredJob) {
    for (const run of completed) {
      const job = jobRan(jobsByRun.get(run.id), requiredJob);
      if (job) {
        covered = { run, job };
        break;
      }
    }
    problem = requiredJobProblem(covered, completed, {
      workflow,
      requiredJob,
      now,
      notBefore,
      maxAgeHours,
    });
  }
  if (!problem) {
    let line = `nightly ${workflow} is green (${latest.created_at}, ${latest.event ?? "run"} on ${latest.head_branch ?? "?"}, workflow revision ${latest.head_sha}): ${latest.html_url}`;
    if (covered) {
      line +=
        covered.run.id === latest.id
          ? `; "${requiredJob}" passed in it`
          : `; "${requiredJob}" last ran and passed in ${covered.run.html_url} (${covered.run.created_at})`;
      if (notBefore) line += `, after dev commit ${short(notBefore.sha)} of this release`;
    }
    return { ok: true, lines: [line] };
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

function withPatch(result, runs, settings, patch, nightly) {
  const own = evaluate(runs, { ...settings, allowRed: false });
  if (own.ok) return result;
  const viaBase = evaluatePatch(patch, nightly);
  if (!viaBase.ok) return { ...result, lines: [...result.lines, viaBase.reason] };
  const problem = own.lines[0].replace(/^::error::/, "");
  return {
    ok: true,
    lines: [...viaBase.lines, `::warning::not covered by its own run: ${problem}`],
  };
}

// evaluateAll decides on every nightly: the release goes ahead only when each
// one does. `runsByWorkflow` maps a workflow file name to its runs; `patch` is
// evaluatePatch's input when the release is a patch release.
export function evaluateAll(runsByWorkflow, opts = {}) {
  let ok = true;
  const lines = [];
  for (const nightly of NIGHTLIES) {
    const { patch, ...rest } = opts;
    const settings = {
      ...rest,
      workflow: nightly.workflow,
      why: nightly.why,
      alsoCounts: nightly.alsoCounts,
      requiredJob: nightly.requiredJob,
      notBefore: nightly.coversRelease ? opts.notBefore : undefined,
      maxAgeHours: nightly.maxAgeHours ?? MAX_AGE_HOURS,
    };
    const runs = runsByWorkflow[nightly.workflow] ?? [];
    let result = evaluate(runs, settings);
    if (patch && nightly.coversRelease) result = withPatch(result, runs, settings, patch, nightly);
    ok &&= result.ok;
    lines.push(...result.lines);
  }
  return { ok, lines };
}

async function fetchRuns(api, repo, workflow, { event, branch }, created) {
  const body = await api.get(
    `/repos/${repo}/actions/workflows/${workflow}/runs` +
      `?branch=${branch}&event=${event}&status=completed&per_page=5` +
      (created ? `&created=${encodeURIComponent(created)}` : ""),
  );
  return body.workflow_runs;
}

// The mutation matrix makes a run hold well over 100 jobs, so page through. On
// a run with a re-run job GitHub answers 502 to pages of 100, not to pages of 50.
export async function fetchJobs(api, repo, runId) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const body = await api.get(
      `/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=50&page=${page}`,
    );
    jobs.push(...body.jobs);
    if (body.jobs.length === 0 || jobs.length >= body.total_count) return jobs;
  }
}

// Newest first, stopping at the first run that ran the job: evaluate reads no further.
async function fetchJobsByRun(api, repo, runs, requiredJob) {
  const jobsByRun = new Map();
  for (const run of runs.filter((r) => r.status === "completed")) {
    const jobs = await fetchJobs(api, repo, run.id);
    jobsByRun.set(run.id, jobs);
    if (jobRan(jobs, requiredJob)) break;
  }
  return jobsByRun;
}

// The dev commit `ref` releases, as evaluate's `notBefore`.
async function fetchNotBefore(api, repo, ref) {
  const release = await api.get(`/repos/${repo}/commits/${ref}`);
  const devSha = devCommitOf(release);
  const dev = devSha === release.sha ? release : await api.get(`/repos/${repo}/commits/${devSha}`);
  return { sha: dev.sha, date: dev.commit.committer.date };
}

// fetchPatch reads evaluatePatch's input for a patch release; undefined for any
// other release, and when X.Y.0 was never published.
export async function fetchPatch(api, repo, releaseSha) {
  const manifest = await api.get(`/repos/${repo}/contents/Client/package.json?ref=${releaseSha}`);
  const { version } = JSON.parse(Buffer.from(manifest.content, "base64").toString("utf8"));
  const tag = patchBaseTag(version);
  if (!tag) return undefined;
  const releases = await api.get(`/repos/${repo}/releases?per_page=100`);
  const published = releases.find((r) => r.tag_name === tag && !r.draft)?.published_at;
  if (!published) return undefined;
  const nightly = NIGHTLIES.find((n) => n.coversRelease);
  const lists = await Promise.all(
    nightly.sources.map((s) => fetchRuns(api, repo, nightly.workflow, s, `<=${published}`)),
  );
  // A run that ended after X.Y.0 was published was not part of its gate.
  const runs = newestFirst(lists).filter((r) => Date.parse(r.updated_at) <= Date.parse(published));
  return {
    tag,
    comparison: await api.get(`/repos/${repo}/compare/${tag}...${releaseSha}`),
    runs,
    jobsByRun: await fetchJobsByRun(api, repo, runs, nightly.requiredJob),
    notBefore: await fetchNotBefore(api, repo, tag),
    now: new Date(published),
  };
}

// check reads everything the gate needs through `api` and decides.
export async function check(api, repo, releaseSha, { allowRed = false, now = new Date() } = {}) {
  const runsByWorkflow = {};
  let jobsByRun = new Map();
  for (const { workflow, sources, requiredJob } of NIGHTLIES) {
    const lists = await Promise.all(sources.map((s) => fetchRuns(api, repo, workflow, s)));
    const runs = newestFirst(lists);
    runsByWorkflow[workflow] = runs;
    if (requiredJob) jobsByRun = await fetchJobsByRun(api, repo, runs, requiredJob);
  }
  const opts = { now, jobsByRun, notBefore: await fetchNotBefore(api, repo, releaseSha) };
  const own = evaluateAll(runsByWorkflow, opts);
  if (own.ok) return own;
  // The override must not depend on these extra reads.
  const patch = await fetchPatch(api, repo, releaseSha).catch((err) => {
    if (!allowRed) throw err;
  });
  return evaluateAll(runsByWorkflow, { ...opts, allowRed, patch });
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  const releaseSha = process.env.RELEASE_SHA;
  if (!repo || !token || !releaseSha) {
    console.error("GITHUB_REPOSITORY, GITHUB_TOKEN and RELEASE_SHA must be set");
    process.exit(2);
  }
  const { ok, lines } = await check(client({ token }), repo, releaseSha, {
    allowRed: process.env.ALLOW_RED_NIGHTLY === "true",
  });
  for (const line of lines) console.log(line);
  if (!ok) process.exit(1);
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) await main();
