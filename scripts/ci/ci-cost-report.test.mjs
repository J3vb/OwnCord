import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import fs, { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import {
  CI_WORKFLOW,
  countedJob,
  fetchJobs,
  isoWeek,
  parseArgs,
  minutesBetween,
  nativeTimeoutFromWorkflow,
  percentile,
  renderMarkdown,
  retriedJobs,
  runnerOS,
  summarize,
} from "./ci-cost-report.mjs";

const at = (min) => new Date(Date.UTC(2026, 9, 1) + min * 60_000).toISOString();
const job = (name, start, end, labels = ["ubuntu-latest"], conclusion = "success") => ({
  name,
  started_at: at(start),
  completed_at: at(end),
  labels,
  conclusion,
});

test("runnerOS reads the runner label", () => {
  assert.equal(runnerOS(["windows-latest"]), "windows");
  assert.equal(runnerOS(["macos-14"]), "macos");
  assert.equal(runnerOS(["ubuntu-24.04"]), "linux");
  assert.equal(runnerOS([]), "linux");
});

test("percentile uses nearest rank", () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(percentile([7], 90), 7);
});

test("minutesBetween ignores missing or reversed times", () => {
  assert.equal(minutesBetween(at(0), at(30)), 30);
  assert.equal(minutesBetween(null, at(30)), 0);
  assert.equal(minutesBetween(at(30), at(0)), 0);
});

test("summarize counts every attempt, skips skipped jobs and weights Windows", () => {
  const runs = [
    {
      id: 1,
      name: "CI",
      event: "pull_request",
      conclusion: "success",
      run_started_at: at(0),
      updated_at: at(40),
    },
    {
      id: 2,
      name: "CI",
      event: "push",
      conclusion: "failure",
      run_started_at: at(0),
      updated_at: at(100),
    },
    {
      id: 3,
      name: "Nightly",
      event: "schedule",
      conclusion: "success",
      run_started_at: at(0),
      updated_at: at(10),
    },
    {
      id: 4,
      name: "PR #12",
      event: "dynamic",
      conclusion: "success",
      run_started_at: at(0),
      updated_at: at(1),
    },
    {
      id: 5,
      name: "PR #34",
      event: "dynamic",
      conclusion: "success",
      run_started_at: at(0),
      updated_at: at(1),
    },
    {
      id: 6,
      name: "npm_and_yarn in /. - Update #1611282372",
      event: "dynamic",
      conclusion: "failure",
      run_started_at: at(0),
      updated_at: at(1),
    },
  ];
  const jobsByRun = new Map([
    [
      1,
      [
        job("Server", 0, 20),
        job("Client E2E (Windows native)", 0, 30.5, ["windows-latest"]),
        job("Docs", 0, 0, [], "skipped"),
      ],
    ],
    [
      2,
      [
        job("Server", 0, 20, ["ubuntu-latest"], "failure"),
        job("Server", 30, 50),
        job("Client E2E (Windows native)", 0, 100, ["windows-latest"], "cancelled"),
      ],
    ],
    [3, [job("Smoke", 0, 10)]],
  ]);

  const r = summarize(runs, jobsByRun);
  assert.equal(r.totalMinutes, 20 + 30.5 + 20 + 20 + 100 + 10);
  assert.equal(r.byOS.windows, 130.5);
  // Rounded up per job, Windows doubled: 20 + 31*2 + 20 + 20 + 100*2 + 10.
  assert.equal(r.billedMinutes, 332);

  const ci = r.workflows.find((w) => w.name === "CI");
  assert.deepEqual([ci.runs, ci.failed], [2, 1]);
  assert.equal(r.workflows.find((w) => w.name === "PR #n (dynamic, per PR)").runs, 2);
  assert.equal(r.workflows.find((w) => w.name === "Dependabot updates").runs, 1);

  const server = r.jobs.find((j) => j.name === "Server");
  assert.deepEqual([server.count, server.failed, server.minutes], [3, 1, 60]);

  assert.equal(r.native.count, 2);
  assert.equal(r.native.timedOut, 1);
  assert.equal(r.native.max, 100);
  assert.deepEqual(r.native.over, { 30: 2, 40: 1, 50: 1, 60: 1 });
  assert.ok(Math.abs(r.native.share - 130.5 / 200.5) < 1e-9);

  assert.deepEqual(
    r.events.map((e) => e.name),
    [
      "CI (push)",
      "CI (pull_request)",
      "Nightly (schedule)",
      "PR #n (dynamic, per PR) (dynamic)",
      "Dependabot updates (dynamic)",
    ],
  );
});

test("summarize leaves out re-run copies and jobs that never had a runner", () => {
  const runs = [
    {
      id: 1,
      name: "CI",
      event: "push",
      conclusion: "success",
      run_attempt: 2,
      run_started_at: at(0),
      updated_at: at(60),
    },
  ];
  const ran = (name, attempt, start, end, created, extra = {}) => ({
    ...job(name, start, end),
    run_attempt: attempt,
    created_at: at(created),
    runner_name: "GitHub Actions 1",
    steps: [{ name: "Set up job" }],
    ...extra,
  });
  const jobsByRun = new Map([
    [
      1,
      [
        ran("Hygiene", 1, 0, 3, 0),
        // Attempt 2's copy of the job it did not re-run: attempt 1's times,
        // created when attempt 2 started.
        ran("Hygiene", 2, 0, 3, 30),
        ran("Server", 1, 0, 20, 0, { conclusion: "failure" }),
        // The real re-run starts after it is created.
        ran("Server", 2, 31, 50, 30),
        // Waited for an environment approval, then was cancelled: no runner.
        ran("Publish", 1, 5, 45, 5, { conclusion: "cancelled", runner_name: "", steps: [] }),
        ran("Deploy", 1, 5, 25, 5, { conclusion: "cancelled", runner_name: null, steps: [] }),
      ],
    ],
  ]);
  const r = summarize(runs, jobsByRun);
  assert.equal(r.totalMinutes, 3 + 20 + 19);
  assert.deepEqual(r.jobs.map((j) => [j.name, j.count]).sort(), [
    ["Hygiene", 1],
    ["Server", 2],
  ]);
});

test("countedJob keeps a job whose fields predate the check", () => {
  // Fixtures and cached job lists without created_at, runner_name or steps.
  assert.equal(countedJob(job("Old", 0, 5)), true);
  assert.equal(countedJob({ ...job("Old", 0, 5), run_attempt: 2 }), true);
  assert.equal(countedJob(job("Skipped", 0, 0, [], "skipped")), false);
});

test("renderMarkdown names the window and the native job", () => {
  const runs = [
    {
      id: 1,
      name: "CI",
      event: "pull_request",
      conclusion: "success",
      run_started_at: at(0),
      updated_at: at(40),
    },
  ];
  const jobsByRun = new Map([[1, [job("Client E2E (Windows native)", 0, 30, ["windows-latest"])]]]);
  const md = renderMarkdown(summarize(runs, jobsByRun), {
    repo: "o/r",
    since: "2026-09-01",
    until: "2026-10-01",
  });
  assert.match(md, /^# CI cost, o\/r, 2026-09-01 to 2026-10-01/);
  assert.match(md, /## Windows native E2E\n\n1 runs, 0 failed, 0 hit the 100-minute timeout/);
});

test("isoWeek names the Monday that starts the UTC week", () => {
  assert.equal(isoWeek("2026-12-07T00:00:00Z"), "2026-12-07"); // Monday
  assert.equal(isoWeek("2026-12-13T23:59:59Z"), "2026-12-07"); // Sunday
  assert.equal(isoWeek("2026-12-14T00:00:00Z"), "2026-12-14");
  assert.equal(isoWeek("2027-01-01T12:00:00Z"), "2026-12-28"); // across a year
});

const attemptJob = (name, attempt, conclusion) => ({
  ...job(name, 0, 5, ["ubuntu-latest"], conclusion),
  run_attempt: attempt,
});

test("retriedJobs counts jobs that failed first and passed on a re-run, per week", () => {
  const runs = [
    { id: 1, name: "CI", run_attempt: 2, created_at: "2026-12-08T10:00:00Z" },
    { id: 2, name: "CI", run_attempt: 2, created_at: "2026-12-09T10:00:00Z" },
    { id: 3, name: "CI", run_attempt: 2, created_at: "2026-12-15T10:00:00Z" },
    // A single attempt with a failure is a plain red run, not a retry.
    { id: 4, name: "CI", run_attempt: 1, created_at: "2026-12-15T10:00:00Z" },
  ];
  const jobsByRun = new Map([
    [
      1,
      [
        attemptJob("Server (windows)", 1, "failure"),
        attemptJob("Server (windows)", 2, "success"),
        attemptJob("Hygiene", 1, "success"),
        // Red on both attempts: a real failure.
        attemptJob("Client Unit", 1, "failure"),
        attemptJob("Client Unit", 2, "failure"),
      ],
    ],
    [
      2,
      [
        attemptJob("Server (windows)", 1, "timed_out"),
        attemptJob("Server (windows)", 2, "success"),
        // A re-run that was cancelled proves nothing either way.
        attemptJob("Native", 1, "failure"),
        attemptJob("Native", 2, "cancelled"),
      ],
    ],
    [3, [attemptJob("Native", 1, "failure"), attemptJob("Native", 2, "success")]],
    [4, [attemptJob("Server (windows)", 1, "failure")]],
  ]);
  assert.deepEqual(retriedJobs(runs, jobsByRun), [
    { week: "2026-12-14", workflow: "CI", job: "Native", count: 1, runs: [3] },
    { week: "2026-12-07", workflow: "CI", job: "Server (windows)", count: 2, runs: [1, 2] },
  ]);

  const md = renderMarkdown(summarize(runs, jobsByRun), { repo: "o/r", since: "a", until: "b" });
  assert.match(
    md,
    /## Failed first, passed on retry[\s\S]*\| 2026-12-07 \| CI \/ Server \(windows\) \| 2 \| 1, 2 \|/,
  );
  const quiet = renderMarkdown(summarize([], new Map()), { repo: "o/r", since: "a", until: "b" });
  assert.match(quiet, /## Failed first, passed on retry[\s\S]*None in this window\./);
});

test("the retried-jobs table escapes backslashes and pipes in job names", () => {
  const runs = [{ id: 7, name: "CI", run_attempt: 2, created_at: "2026-12-08T10:00:00Z" }];
  const name = "odd \\| job \\";
  const jobsByRun = new Map([
    [7, [attemptJob(name, 1, "failure"), attemptJob(name, 2, "success")]],
  ]);
  const md = renderMarkdown(summarize(runs, jobsByRun), { repo: "o/r", since: "a", until: "b" });
  const row = md.split("\n").find((l) => l.startsWith("| 2026-12-07"));
  assert.equal(row, "| 2026-12-07 | CI / odd \\\\\\| job \\\\ | 1 | 7 |");
});

test("nativeTimeoutFromWorkflow reads the client-native job, not a neighbour", () => {
  const yaml = [
    "jobs:",
    "  client-e2e:",
    "    timeout-minutes: 40",
    "  client-native:",
    "    name: Client E2E (Windows native)",
    "    timeout-minutes: 70",
    "    steps:",
    "      - run: x",
    "        timeout-minutes: 25",
    "  other:",
    "    timeout-minutes: 5",
  ].join("\n");
  assert.equal(nativeTimeoutFromWorkflow(yaml), 70);
  assert.throws(() => nativeTimeoutFromWorkflow("jobs:\n  other:\n    timeout-minutes: 5\n"));
  assert.ok(nativeTimeoutFromWorkflow(readFileSync(CI_WORKFLOW, "utf8")) > 0);
});

test("report arguments preserve defaults and valid explicit values", () => {
  assert.deepEqual(parseArgs([]), { days: 30, repo: "J3vb/OwnCord", json: "", cache: "" });
  assert.deepEqual(
    parseArgs([
      "--repo",
      "owner/repo",
      "--days",
      "7",
      "--json",
      "report.json",
      "--cache",
      "cache dir",
    ]),
    {
      days: 7,
      repo: "owner/repo",
      json: "report.json",
      cache: "cache dir",
    },
  );
});

test("report options reject missing values and following flags", () => {
  for (const flag of ["--days", "--repo", "--json", "--cache"]) {
    assert.throws(() => parseArgs([flag]), /requires a value/);
    assert.throws(() => parseArgs([flag, "--days", "7"]), /requires a value/);
    assert.throws(() => parseArgs([flag, ""]), /requires a value/);
  }
});

test("report repository names must contain exactly an owner and repository", () => {
  for (const repo of [
    "OwnCord",
    "owner/repo/extra",
    "https://github.com/owner/repo",
    "/repo",
    "owner/",
  ]) {
    assert.throws(() => parseArgs(["--repo", repo]), /owner\/repository/);
  }
});

test("report arguments reject invalid day counts and unknown options", () => {
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity"]) {
    assert.throws(() => parseArgs(["--days", value]), /positive integer/);
  }
  assert.throws(() => parseArgs(["--typo", "7"]), /unknown argument/);
});

test("invalid report CLI arguments fail before making any GitHub request", () => {
  const blockNetwork =
    "data:text/javascript," +
    encodeURIComponent('globalThis.fetch = () => { throw new Error("UNEXPECTED_NETWORK"); };');
  const script = fileURLToPath(new URL("./ci-cost-report.mjs", import.meta.url));
  for (const args of [
    ["--repo"],
    ["--cache"],
    ["--json"],
    ["--repo", "owner/repo/extra"],
    ["--days", "0"],
  ]) {
    const result = spawnSync(process.execPath, ["--import", blockNetwork, script, ...args], {
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /requires a value|owner\/repository|positive integer/);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_NETWORK/);
  }
});

function cacheFixture(t, contents) {
  const dir = mkdtempSync(join(tmpdir(), "owncord-jobs-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "jobs-123-1.json");
  writeFileSync(file, contents);
  return { dir, file };
}

const cacheRun = [{ id: 123, run_attempt: 1 }];
const cacheJob = job("fixture job", 0, 2);

test("a valid jobs cache avoids every request, including an empty job list", async (t) => {
  for (const rows of [[cacheJob], []]) {
    const { dir } = cacheFixture(t, JSON.stringify(rows));
    const result = await fetchJobs("fixture/repo", cacheRun, "", dir, () =>
      assert.fail("cache hit made a request"),
    );
    assert.deepEqual(result.get(123), rows);
  }
});

for (const contents of ['{"partial":', "{}", "[null]", '[{"name":123}]']) {
  test(`invalid jobs cache is refetched: ${contents}`, async (t) => {
    const { dir, file } = cacheFixture(t, contents);
    let requests = 0;
    const result = await fetchJobs("fixture/repo", cacheRun, "", dir, async () => {
      requests++;
      return { jobs: [cacheJob] };
    });
    assert.equal(requests, 1);
    assert.deepEqual(result.get(123), [cacheJob]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [cacheJob]);
    assert.deepEqual(readdirSync(dir), ["jobs-123-1.json"]);
  });
}

test("cache repair publishes only complete paginated data", async (t) => {
  const { dir, file } = cacheFixture(t, "broken");
  let page = 0;
  const result = await fetchJobs("fixture/repo", cacheRun, "", dir, async () => {
    assert.equal(readFileSync(file, "utf8"), "broken", "cache replaced before the read completed");
    return { jobs: ++page === 1 ? Array(100).fill(cacheJob) : [cacheJob] };
  });
  assert.equal(page, 2);
  assert.equal(result.get(123).length, 101);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 101);
});

test("failed atomic replacement keeps the original and removes its temporary file", async (t) => {
  const { dir, file } = cacheFixture(t, "broken");
  const original = fs.renameSync;
  t.mock.method(fs, "renameSync", (source, destination) => {
    if (destination !== file) return original(source, destination);
    assert.deepEqual(JSON.parse(readFileSync(source, "utf8")), [cacheJob]);
    assert.equal(readFileSync(file, "utf8"), "broken");
    throw Object.assign(new Error("fixture replacement denied"), { code: "EACCES" });
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await assert.rejects(
    fetchJobs("fixture/repo", cacheRun, "", dir, async () => ({ jobs: [cacheJob] })),
    /fixture replacement denied/,
  );
  assert.equal(readFileSync(file, "utf8"), "broken");
  assert.deepEqual(readdirSync(dir), ["jobs-123-1.json"]);
});
