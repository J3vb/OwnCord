import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  requiredContexts,
  strictUpToDate,
  evaluate,
  classifyRuns,
  PULL_REQUEST_ONLY_CONTEXTS,
  PULL_REQUEST_HEAD_CONTEXTS,
  withPullRequestHeadRuns,
} from "./verify-gate-evidence.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROTECTION_SCRIPT = "docs/plans/b0-dev-branch-protection.sh";

// Parsing the real protection script, not a fixture: if its shape changes,
// this gate must find out on a pull request rather than at tag time.
const real = requiredContexts(readFileSync(join(ROOT, PROTECTION_SCRIPT), "utf8"));

test(`reads the required set from ${PROTECTION_SCRIPT}`, () => {
  assert.ok(real.length >= 10);
});

test("an ampersand name survives parsing", () => {
  assert.ok(real.includes("Server Build & Test (ubuntu-latest)"));
});

test("strict is pinned off, as decided for dev — flipping it is a reviewed change", () => {
  // Off because every dev push completes the full suite on the merged tree; turning
  // it on re-runs every open PR after each merge. See the script's header.
  assert.equal(strictUpToDate(readFileSync(join(ROOT, PROTECTION_SCRIPT), "utf8")), false);
});

test("strict true parses", () => {
  assert.ok(strictUpToDate('"required_status_checks": { "strict": true, "contexts": ["A"] }'));
});

test("strict false is detected, not glossed as true", () => {
  assert.ok(!strictUpToDate('"required_status_checks": { "strict": false, "contexts": ["A"] }'));
});

const req = ["A", "B"];
const ok = (name, extra = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  ...extra,
});
const why = (runs) => evaluate(req, runs).join(" | ");

test("all required green → releasable", () => {
  assert.equal(evaluate(req, [ok("A"), ok("B")]).length, 0);
});

test("an unrequired extra check does not block", () => {
  assert.equal(evaluate(req, [ok("A"), ok("B"), ok("Extra")]).length, 0);
});

test("a missing required check is caught", () => {
  assert.ok(why([ok("A")]).includes("B: never reported"));
});

test("a failed required check is caught", () => {
  assert.ok(
    why([ok("A"), { name: "B", status: "completed", conclusion: "failure" }]).includes(
      "B: failure",
    ),
  );
});

test("a still-running required check is caught, not treated as absent", () => {
  assert.ok(
    why([ok("A"), { name: "B", status: "in_progress", conclusion: null }]).includes("still"),
  );
});

test("skipped is not success — a skipped required check proves nothing", () => {
  assert.ok(
    why([ok("A"), { name: "B", status: "completed", conclusion: "skipped" }]).includes(
      "B: skipped",
    ),
  );
});

test("neutral is not success", () => {
  assert.ok(
    why([ok("A"), { name: "B", status: "completed", conclusion: "neutral" }]).includes(
      "B: neutral",
    ),
  );
});

// Re-runs: the latest attempt decides, in both directions.
test("a green re-run supersedes an earlier failure", () => {
  assert.equal(
    evaluate(req, [
      ok("A"),
      { name: "B", status: "completed", conclusion: "failure", started_at: "2020-01-01T00:00:00Z" },
      ok("B", { started_at: "2020-01-02T00:00:00Z" }),
    ]).length,
    0,
  );
});

test("a failed re-run supersedes an earlier success", () => {
  assert.ok(
    why([
      ok("A"),
      ok("B", { started_at: "2020-01-01T00:00:00Z" }),
      { name: "B", status: "completed", conclusion: "failure", started_at: "2020-01-02T00:00:00Z" },
    ]).includes("B: failure"),
  );
});

test("a commit with no checks at all is not releasable", () => {
  assert.equal(evaluate(req, []).length, 2);
});

// Evidence must come from the push-to-main CI run, not a dev-PR run of the same SHA.
test("a newer green run from an excluded (pull request) suite does not mask a failure", () => {
  const runs = [
    ok("A"),
    {
      name: "B",
      status: "completed",
      conclusion: "failure",
      started_at: "2020-01-01T00:00:00Z",
      check_suite: { id: 1 },
    },
    ok("B", { started_at: "2020-01-02T00:00:00Z", check_suite: { id: 2 } }),
  ];
  const problems = evaluate(req, runs, { excludedSuites: new Set([2]) }).join(" | ");
  assert.ok(problems.includes("B: failure"));
});

test("a run that only exists in an excluded suite counts as never reported", () => {
  const runs = [ok("A"), ok("B", { check_suite: { id: 2 } })];
  assert.ok(
    evaluate(req, runs, { excludedSuites: new Set([2]) })
      .join(" | ")
      .includes("B: never reported"),
  );
});

// ── CodeQL's aggregate, read from the release pull request's head ───────────
const codeql = (extra) => ok("CodeQL", { started_at: "2026-01-02T00:00:00Z", ...extra });

test("CodeQL on the release pull request's head counts for the merge commit", () => {
  const runs = withPullRequestHeadRuns([ok("A")], [codeql()]);
  assert.deepEqual(evaluate(["A", "CodeQL"], runs), []);
});

test("a failed or missing CodeQL on that head still blocks", () => {
  const failed = withPullRequestHeadRuns([ok("A")], [codeql({ conclusion: "failure" })]);
  assert.deepEqual(evaluate(["A", "CodeQL"], failed), ["CodeQL: failure"]);
  assert.deepEqual(evaluate(["A", "CodeQL"], withPullRequestHeadRuns([ok("A")], [])), [
    "CodeQL: never reported on this commit",
  ]);
});

test("no other context is taken from the pull request's head", () => {
  const runs = withPullRequestHeadRuns([codeql()], [ok("A")]);
  assert.deepEqual(evaluate(["A", "CodeQL"], runs), ["A: never reported on this commit"]);
});

test("every context read from the pull request's head is a required one", () => {
  for (const name of PULL_REQUEST_HEAD_CONTEXTS) assert.ok(real.includes(name), name);
});

test("no push-to-main CI run for the commit is not releasable", () => {
  assert.ok(
    evaluate(req, [ok("A"), ok("B")], { mainRunFound: false })
      .join(" | ")
      .includes("no push-to-main CI run for this commit"),
  );
});

const wr = (id, event, head_branch, path = ".github/workflows/ci.yml") => ({
  check_suite_id: id,
  event,
  head_branch,
  path,
});

test("a workflow_dispatch ci.yml suite is distrusted, the push-to-main one is not", () => {
  const { excludedSuites, mainRunFound } = classifyRuns([
    wr(1, "push", "main"),
    wr(2, "workflow_dispatch", "main"),
    wr(3, "schedule", "main"),
    wr(4, "pull_request", "feature"),
    wr(5, "dynamic", "main", "dynamic/github-code-scanning/codeql"),
  ]);
  assert.deepEqual([...excludedSuites].sort(), [2, 3, 4]);
  assert.equal(mainRunFound, true);
});

test("no push-to-main ci.yml run among the workflow runs is reported", () => {
  assert.equal(classifyRuns([wr(2, "workflow_dispatch", "main")]).mainRunFound, false);
});

test("a ref-suffixed workflow path still identifies ci.yml", () => {
  const { excludedSuites, mainRunFound } = classifyRuns([
    wr(1, "push", "main", ".github/workflows/ci.yml@refs/heads/main"),
    wr(2, "workflow_dispatch", "main", ".github/workflows/ci.yml@refs/heads/main"),
  ]);
  assert.equal(mainRunFound, true);
  assert.deepEqual([...excludedSuites], [2]);
});

// ── The required set, ci.yml and the docs must agree ────────────────────────
// A required name that no ci.yml job carries never reports and blocks every PR;
// a required job left `continue-on-error` reports success while red; a required
// check the testing doc lists as blocking nothing misleads whoever reads it.
// CodeQL's contexts come from default setup in repository settings, not a
// workflow file, so they are named here exactly rather than matched.

const CI_WORKFLOW = ".github/workflows/ci.yml";
const TESTING_DOC = "docs/testing-behavior.md";

// Each top-level job's `name:`, job-level `if:`, `continue-on-error:` and
// `uses:`, read from the two-space job keys under `jobs:`. A `${{ … }}` in a
// name (a matrix leg) matches any text. A trailing YAML comment is not part of
// the name.
function ciJobs(src) {
  const body = src.slice(src.indexOf("\njobs:\n"));
  const jobs = [];
  let job = null;
  for (const line of body.split("\n")) {
    const key = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (key) {
      job = { key: key[1], name: key[1], ifExpr: null, continueOnError: null, uses: null };
      jobs.push(job);
      continue;
    }
    if (!job) continue;
    const name = line.match(/^ {4}name:\s*(.+?)(?:\s+#.*)?\s*$/);
    if (name) job.name = name[1];
    const cond = line.match(/^ {4}if:\s*(.+?)\s*$/);
    if (cond) job.ifExpr = cond[1];
    const coe = line.match(/^ {4}continue-on-error:\s*(.+?)\s*$/);
    if (coe) job.continueOnError = coe[1];
    const uses = line.match(/^ {4}uses:\s*\.\/(\S+)\s*$/);
    if (uses) job.uses = uses[1];
  }
  return jobs;
}

// The contexts a job reports under: its name, or for a call to a workflow in
// this repository, "<caller name> / <called job name>" for each called job.
function contextNames(job) {
  if (!job.uses) return [job.name];
  return ciJobs(readFileSync(join(ROOT, job.uses), "utf8")).map(
    (inner) => `${job.name} / ${inner.name}`,
  );
}

function jobFor(jobs, context) {
  return jobs.find((j) =>
    contextNames(j).some((name) => {
      const pattern = name
        .split(/\$\{\{[^}]*\}\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".+");
      return new RegExp(`^${pattern}$`).test(context);
    }),
  );
}

// The first cell of each row of the docs' check table, expanded:
// "Alpha, Beta" is two names (a comma before a capital), and
// "X (a) and (b)" is "X (a)" and "X (b)".
// Returns name -> the row's third cell ("What blocks on it").
function documentedChecks(src) {
  const rows = new Map();
  for (const line of src.split("\n")) {
    if (!line.startsWith("| ")) continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5) continue;
    for (const part of cells[1].split(/, (?=[A-Z])/)) {
      const pair = part.match(/^(.*) \(([^)]+)\) and \(([^)]+)\)$/);
      const names = pair ? [`${pair[1]} (${pair[2]})`, `${pair[1]} (${pair[3]})`] : [part];
      for (const n of names) rows.set(n, cells[3]);
    }
  }
  return rows;
}

const ciSrc = readFileSync(join(ROOT, CI_WORKFLOW), "utf8");
const jobs = ciJobs(ciSrc);
const CODEQL_DEFAULT_SETUP = new Set([
  "CodeQL",
  "Analyze (go)",
  "Analyze (javascript-typescript)",
  "Analyze (actions)",
]);
const fromCi = real.filter(
  (c) => !CODEQL_DEFAULT_SETUP.has(c) && !PULL_REQUEST_ONLY_CONTEXTS.has(c),
);

// A matrix job skipped by a job-level `if:` reports once under its unexpanded
// name ("Tauri Full Build (${{ matrix.os }})"), so an expanded required name
// would wait forever. Only `!cancelled()` cannot skip it on a pull request that
// can be merged; the draft condition skips it only while the PR is a draft,
// which cannot be merged, and the ready run expands it.
const ALWAYS_REPORTS = new Set([
  "${{!cancelled()}}",
  "${{!cancelled()&&github.event.pull_request.draft!=true}}",
]);
function neverReports(jobs, context) {
  const job = jobFor(jobs, context);
  if (!job || !job.name.includes("${{")) return false;
  return job.ifExpr !== null && !ALWAYS_REPORTS.has(job.ifExpr.replace(/\s+/g, ""));
}

// The `pull_request:` block of the workflow's `on:`, up to the next trigger.
function pullRequestTrigger(src) {
  const on = src.slice(src.indexOf("\non:\n"), src.indexOf("\njobs:\n"));
  const m = on.match(/\n {2}pull_request:\n((?: {4,}.*\n|\s*#.*\n|\s*\n)*)/);
  return m ? m[1] : null;
}

test("the ci.yml parser sees the jobs it must", () => {
  assert.equal(jobFor(jobs, "Server Build & Test (windows-latest)")?.key, "server-build-test");
  assert.equal(jobFor(jobs, "Client E2E (web portal)")?.key, "client-web");
  assert.equal(jobFor(jobs, "Full CI gate / All jobs passed")?.key, "full-gate");
  assert.equal(jobFor(jobs, "Full CI gate"), undefined);
  assert.equal(jobFor(jobs, "No Such Check"), undefined);
});

test("the draft-proof gate is required under its called job's name", () => {
  // A draft run skips the caller, which reports only as "Full CI gate"; the
  // inner context exists only on a run that ran every job, so it is the one
  // required name a draft run cannot satisfy.
  assert.ok(real.includes("Full CI gate / All jobs passed"));
  assert.ok(
    !real.includes("Full CI gate"),
    "the caller's own name is skipped on a draft and passes",
  );
});

test(`every required context outside CodeQL is a job in ${CI_WORKFLOW}`, () => {
  const missing = fromCi.filter((c) => !jobFor(jobs, c));
  assert.deepEqual(missing, []);
});

test("the required list names each context once", () => {
  assert.deepEqual(
    real.filter((c, i) => real.indexOf(c) !== i),
    [],
  );
});

test("a matrix job a job-level if: can skip is never a required context", () => {
  assert.deepEqual(
    fromCi.filter((c) => neverReports(jobs, c)),
    [],
  );
});

test("the matrix rule catches a skippable matrix name and spares the always-run legs", () => {
  assert.equal(neverReports(jobs, "Tauri Full Build (windows-latest)"), true);
  assert.equal(neverReports(jobs, "Server Build & Test (ubuntu-latest)"), false);
  assert.equal(neverReports(jobs, "Client E2E (web portal)"), false);
});

test(`${CI_WORKFLOW} runs on every pull request into dev, with no path filter`, () => {
  // A path-filtered workflow does not report at all on a PR it skips, so every
  // required job in it would leave that PR waiting.
  const trigger = pullRequestTrigger(ciSrc);
  assert.ok(trigger !== null, "no pull_request trigger");
  assert.match(trigger, /branches:.*\bdev\b/);
  assert.doesNotMatch(trigger, /paths(-ignore)?:/);
});

test("no required job is continue-on-error, so red reports red", () => {
  const soft = fromCi
    .map((c) => jobFor(jobs, c))
    .filter((j) => j?.continueOnError !== null && j?.continueOnError !== undefined)
    .map((j) => `${j.name}: continue-on-error ${j.continueOnError}`);
  assert.deepEqual(soft, []);
});

test("the browser client's web portal suite is a required, blocking check", () => {
  // 3.0.0 marks the browser client stable; its CI lane must gate like one.
  assert.ok(real.includes("Client E2E (web portal)"));
  assert.equal(jobFor(jobs, "Client E2E (web portal)")?.continueOnError, null);
});

test(`${TESTING_DOC} lists every required context as blocking something`, () => {
  // Most required checks gate dev merges; a main-only one (skipped on a dev PR)
  // gates the release. Either way the doc must not call it "Nothing".
  const documented = documentedChecks(readFileSync(join(ROOT, TESTING_DOC), "utf8"));
  const wrong = real
    .filter((c) => {
      const blocks = documented.get(c);
      return !blocks || blocks.startsWith("Nothing");
    })
    .map((c) => `${c}: ${documented.get(c) ?? "not in the table"}`);
  assert.deepEqual(wrong, []);
});

test(`${TESTING_DOC} calls nothing a dev merge gate that the script does not require`, () => {
  const documented = readFileSync(join(ROOT, TESTING_DOC), "utf8");
  const claimed = [...documentedChecks(documented)]
    .filter(([, blocks]) => blocks.startsWith("PR merge into `dev`"))
    .map(([name]) => name);
  assert.ok(claimed.length >= 10);
  assert.deepEqual(
    claimed.filter((c) => !real.includes(c)),
    [],
  );
});

// ── Required contexts from pull-request-only workflows ──────────────────────

test("each pull-request-only context is required, is a job of its workflow, and is not soft", () => {
  for (const [context, file] of PULL_REQUEST_ONLY_CONTEXTS) {
    assert.ok(real.includes(context), `${context} is not in ${PROTECTION_SCRIPT}`);
    const job = jobFor(ciJobs(readFileSync(join(ROOT, file), "utf8")), context);
    assert.ok(job, `${file} has no job named ${context}`);
    assert.equal(job.continueOnError, null, `${context} is continue-on-error`);
    assert.equal(job.ifExpr, null, `${context} has a job-level if:, so it can skip`);
  }
});

test("each pull-request-only workflow runs on every pull request into dev and on label changes", () => {
  for (const file of new Set(PULL_REQUEST_ONLY_CONTEXTS.values())) {
    const src = readFileSync(join(ROOT, file), "utf8");
    const trigger = pullRequestTrigger(src);
    assert.ok(trigger !== null, `${file} has no pull_request trigger`);
    assert.match(trigger, /branches:.*\bdev\b/);
    assert.doesNotMatch(trigger, /paths(-ignore)?:/);
    for (const type of ["opened", "synchronize", "reopened", "labeled", "unlabeled"]) {
      assert.match(trigger, new RegExp(`types:.*\\b${type}\\b`), `${file} does not run on ${type}`);
    }
    assert.doesNotMatch(src, /pull_request_target/);
  }
});
