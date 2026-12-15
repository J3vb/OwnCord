import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  CI_PATH,
  cell,
  client,
  decide,
  devStatus,
  failedTestNames,
  latestDevVerdict,
  renderSummary,
  rerun,
  runPulls,
} from "./ci-rerun.mjs";

const REPO = "o/r";
const SHA = "a".repeat(40);
const NEWER = "b".repeat(40);

const baseRun = (over = {}) => ({
  id: 42,
  path: CI_PATH,
  status: "completed",
  conclusion: "failure",
  run_attempt: 1,
  event: "push",
  head_branch: "dev",
  head_sha: SHA,
  ...over,
});

const prRun = (over = {}) =>
  baseRun({
    event: "pull_request",
    head_branch: "feature",
    head_repository: { owner: { login: "o" } },
    pull_requests: [{ number: 7, head: { ref: "feature", sha: SHA } }],
    ...over,
  });
const pull = (sha, state = "open") => ({ number: 7, state, head: { sha } });

const jobs = [
  {
    id: 1,
    name: "Server Build & Test (windows-latest)",
    conclusion: "failure",
    html_url: "https://x/1",
  },
  { id: 2, name: "Client Unit Tests", conclusion: "success", html_url: "https://x/2" },
  { id: 3, name: "Client E2E (Windows native)", conclusion: "timed_out", html_url: "https://x/3" },
];

// A fake API that answers from a route table and records every call in order,
// with the summary text as it stood at that moment.
function fakeApi(routes, state) {
  const calls = [];
  const answer = (method, path) => {
    calls.push({ method, path, summary: state.summary });
    for (const [re, value] of routes) {
      if (re.test(`${method} ${path}`)) return typeof value === "function" ? value() : value;
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return {
    calls,
    get: async (p) => answer("GET", p),
    text: async (p) => answer("GET", p),
    post: async (p) => answer("POST", p),
  };
}

function harness(run, { tip = SHA, logs = {}, pr = () => pull(SHA), search = () => [] } = {}) {
  const state = { summary: "" };
  const api = fakeApi(
    [
      [/^GET \/repos\/o\/r\/actions\/runs\/42$/, () => run],
      [/^GET \/repos\/o\/r\/branches\/dev$/, { commit: { sha: tip } }],
      [/^GET \/repos\/o\/r\/pulls\/7$/, pr],
      [/^GET \/repos\/o\/r\/pulls\?state=all&head=o%3Afeature&/, search],
      [/attempts\/1\/jobs/, { jobs }],
      [
        /^GET \/repos\/o\/r\/actions\/jobs\/\d+\/logs$/,
        () => {
          const id = Number(api.calls.at(-1).path.match(/jobs\/(\d+)\/logs/)[1]);
          if (logs[id] instanceof Error) throw logs[id];
          return logs[id] ?? "";
        },
      ],
      [/^POST .*rerun-failed-jobs$/, null],
    ],
    state,
  );
  const out = [];
  return {
    api,
    state,
    out,
    go: () =>
      rerun({
        api,
        repo: REPO,
        runId: "42",
        summary: (md) => (state.summary += md),
        log: (l) => out.push(l),
        wait: async () => {},
      }),
  };
}

const posted = (api) => api.calls.some((c) => c.method === "POST");

test("failedTestNames reads go, cargo, vitest, node:test and Playwright failures", () => {
  const log = [
    "2026-12-11T10:00:00.0000000Z --- FAIL: TestPermissionCache (0.31s)",
    "2026-12-11T10:00:00.0000000Z     --- FAIL: TestPermissionCache/cold (0.30s)",
    "--- FAIL: TestPermissionCache (0.31s)",
    "test voice::tests::reconnects ... FAILED",
    "test voice::tests::other ... ok",
    " FAIL  tests/unit/chat.test.ts > sends > retries once",
    "not ok 3 - parses the ledger",
    "  1) [chromium] › tests/e2e/native/pending.spec.ts:53:3 › survives restart ──",
    "ok 4 - fine",
    "--- PASS: TestOther",
  ].join("\n");
  assert.deepEqual(failedTestNames(log), [
    "TestPermissionCache",
    "TestPermissionCache/cold",
    "voice::tests::reconnects",
    "tests/unit/chat.test.ts > sends > retries once",
    "parses the ledger",
    "[chromium] › tests/e2e/native/pending.spec.ts:53:3 › survives restart ──",
  ]);
  assert.deepEqual(failedTestNames("nothing to see\n"), []);
  assert.equal(
    failedTestNames(Array.from({ length: 40 }, (_, i) => `--- FAIL: T${i}`).join("\n")).length,
    15,
  );
});

test("decide re-runs a first failed attempt and leaves everything else alone", () => {
  assert.equal(decide(baseRun(), SHA).action, "rerun");
  assert.equal(decide(prRun(), null, [pull(SHA)]).action, "rerun");
  assert.equal(decide(baseRun({ conclusion: "cancelled" }), SHA).action, "none");
  assert.equal(decide(baseRun({ conclusion: "success" }), SHA).action, "none");
  assert.equal(decide(baseRun({ run_attempt: 2 }), SHA).action, "none");
  assert.equal(decide(baseRun({ status: "in_progress", conclusion: null }), SHA).action, "none");
  assert.equal(decide(baseRun({ path: ".github/workflows/release.yml" }), SHA).action, "error");
});

test("decide keeps a dev push red once dev has moved past its commit", () => {
  const d = decide(baseRun(), NEWER);
  assert.equal(d.action, "keep-red");
  assert.match(d.why, /bbbbbbbb since aaaaaaaa/);
  // Only a push to dev compares dev's tip; a pull request run compares its
  // pull request's head instead.
  assert.equal(decide(prRun(), NEWER, [pull(SHA)]).action, "rerun");
  assert.equal(decide(baseRun({ head_branch: "main" }), NEWER).action, "rerun");
});

test("rerun records the failed jobs and their tests before asking for the re-run", async () => {
  const h = harness(baseRun(), { logs: { 1: "--- FAIL: TestPermissionCache (1s)\n" } });
  const d = await h.go();
  assert.equal(d.action, "rerun");
  const post = h.api.calls.find((c) => c.method === "POST");
  assert.equal(post.path, "/repos/o/r/actions/runs/42/rerun-failed-jobs");
  // The record is complete at the moment the re-run is requested, so a re-run
  // that is later cancelled cannot erase it.
  assert.match(post.summary, /Server Build & Test \(windows-latest\).*TestPermissionCache/);
  assert.match(post.summary, /Client E2E \(Windows native\).*none named in the log/);
  assert.doesNotMatch(post.summary, /Client Unit Tests/);
  assert.match(post.summary, /2 failed job\(s\)/);
  assert.ok(h.out.some((l) => l.startsWith("::notice title=CI run 42 attempt 1 failed::")));
});

test("rerun leaves a dev run red, with its record, when a newer commit has landed", async () => {
  const h = harness(baseRun(), { tip: NEWER });
  const d = await h.go();
  assert.equal(d.action, "keep-red");
  assert.equal(posted(h.api), false);
  assert.match(h.state.summary, /Server Build & Test \(windows-latest\)/);
  assert.match(h.state.summary, /Not re-run: dev has moved to bbbbbbbb/);
  assert.ok(h.out.some((l) => l.startsWith("::warning title=CI run 42 left red::")));
});

test("decide keeps a pull request run red unless its commit is an open pull request's head", () => {
  const stale = decide(prRun(), null, [pull(NEWER)]);
  assert.equal(stale.action, "keep-red");
  assert.match(stale.why, /#7 has moved to bbbbbbbb since aaaaaaaa/);
  for (const pulls of [[pull(SHA, "closed")], [], new Error("403"), null]) {
    assert.equal(decide(prRun(), null, pulls).action, "keep-red", String(pulls));
  }
  // Two pull requests from one branch share its head; one open match is enough.
  assert.equal(decide(prRun(), null, [pull(SHA, "closed"), pull(SHA)]).action, "rerun");
});

test("rerun re-runs a pull request run whose commit is still the head", async () => {
  const h = harness(prRun());
  assert.equal((await h.go()).action, "rerun");
  assert.ok(h.api.calls.some((c) => c.path === "/repos/o/r/pulls/7"));
  assert.equal(posted(h.api), true);
});

test("rerun leaves a pull request run red, with its record, once the pull request has moved or closed", async () => {
  for (const [pr, reason] of [
    [() => pull(NEWER), /Not re-run: pull request #7 has moved to bbbbbbbb since aaaaaaaa/],
    [() => pull(SHA, "closed"), /Not re-run: no open pull request has aaaaaaaa as its head/],
    [
      () => {
        throw new Error("GET /repos/o/r/pulls/7: 403 denied");
      },
      /Not re-run: its pull request could not be read \(GET \/repos\/o\/r\/pulls\/7: 403 denied\)/,
    ],
  ]) {
    const h = harness(prRun(), { pr });
    assert.equal((await h.go()).action, "keep-red");
    assert.equal(posted(h.api), false);
    assert.match(h.state.summary, /Server Build & Test \(windows-latest\)/);
    assert.match(h.state.summary, reason);
    assert.ok(h.out.some((l) => l.startsWith("::warning title=CI run 42 left red::")));
  }
});

test("runPulls searches the head branch when the run lists no pull request", async () => {
  const h = harness(prRun({ pull_requests: [] }), { search: () => [pull(SHA, "closed")] });
  assert.equal((await h.go()).action, "keep-red");
  assert.equal(posted(h.api), false);
  const found = harness(prRun({ pull_requests: [] }), { search: () => [pull(SHA)] });
  assert.equal((await found.go()).action, "rerun");
  // A listed pull request based on this branch is not the run's own.
  const based = [{ number: 9, head: { ref: "other", sha: NEWER } }];
  const listed = harness(prRun({ pull_requests: based }), { search: () => [pull(SHA)] });
  assert.equal((await listed.go()).action, "rerun");
  assert.ok(!listed.api.calls.some((c) => c.path.endsWith("/pulls/9")));
  const nameless = await runPulls(
    listed.api,
    REPO,
    prRun({ pull_requests: [], head_branch: null }),
  );
  assert.match(nameless.message, /names no head branch/);
});

test("rerun still re-runs when a job log cannot be read", async () => {
  const h = harness(baseRun(), { logs: { 1: new Error("410 gone") } });
  await h.go();
  assert.equal(posted(h.api), true);
  assert.match(h.state.summary, /windows-latest.*log not read/);
});

test("rerun waits for the run to finish, and does nothing for a cancelled run", async () => {
  let polls = 0;
  const h = harness(null);
  h.api.get = async (p) => {
    h.api.calls.push({ method: "GET", path: p });
    if (/runs\/42$/.test(p)) {
      polls++;
      return polls < 3
        ? baseRun({ status: "in_progress", conclusion: null })
        : baseRun({ conclusion: "cancelled" });
    }
    throw new Error(`unexpected ${p}`);
  };
  const d = await h.go();
  assert.equal(polls, 3);
  assert.equal(d.action, "none");
  assert.equal(posted(h.api), false);
  assert.match(h.state.summary, /Nothing to re-run: the run ended cancelled/);
});

test("rerun refuses a run of another workflow and a malformed id", async () => {
  await assert.rejects(
    harness(baseRun({ path: ".github/workflows/release.yml" })).go(),
    /not a CI run/,
  );
  const h = harness(baseRun());
  await assert.rejects(
    rerun({ api: h.api, repo: REPO, runId: "42; rm -rf /", log: () => {} }),
    /must be a number/,
  );
  assert.equal(h.api.calls.length, 0);
});

test("renderSummary escapes table characters in job and test names", () => {
  const md = renderSummary(
    baseRun(),
    [{ name: "a | b", html_url: "u", tests: ["x|y"] }],
    { action: "rerun" },
    REPO,
  );
  assert.match(md, /\[a \\\| b\]\(u\) \| x\\\|y \|/);
});

test("cell escapes backslashes so a name cannot cancel a pipe escape", () => {
  // Without the backslash escape, "a\|b" renders as "a\\|b": an escaped
  // backslash followed by a live column separator.
  assert.equal(cell("a\\|b"), "a\\\\\\|b");
  assert.equal(cell("ends in \\"), "ends in \\\\");
  assert.equal(cell("`<b>` [x]"), "\\`\\<b\\>\\` \\[x\\]");
  assert.equal(cell("two\nlines"), "two lines");
  const md = renderSummary(
    baseRun(),
    [{ name: "job \\", html_url: "u", tests: ["T\\|x"] }],
    { action: "rerun" },
    REPO,
  );
  const row = md.split("\n").find((l) => l.startsWith("| [job"));
  // Every pipe that is not escaped by an odd run of backslashes is a column
  // separator: a two-column row has exactly three.
  assert.equal(row.match(/(?<!\\)(?:\\\\)*\|/g).length, 3, row);
});

const devRun = (conclusion, minutes, sha = SHA) => ({
  status: "completed",
  conclusion,
  created_at: new Date(Date.UTC(2026, 11, 1) + minutes * 60_000).toISOString(),
  head_sha: sha,
  html_url: `https://x/${minutes}`,
});

test("latestDevVerdict skips superseded runs and reads the newest verdict", () => {
  assert.equal(latestDevVerdict([]), null);
  assert.equal(latestDevVerdict([devRun("cancelled", 5)]), null);
  const v = latestDevVerdict([devRun("success", 1), devRun("cancelled", 9), devRun("failure", 5)]);
  assert.deepEqual([v.run.conclusion, v.red], ["failure", true]);
  assert.equal(latestDevVerdict([devRun("failure", 1), devRun("success", 5)]).red, false);
  assert.equal(latestDevVerdict([devRun("timed_out", 1)]).red, true);
});

test("devStatus warns on a red dev and stays quiet on a green one", async () => {
  for (const [runs, red] of [
    [[devRun("failure", 5, NEWER), devRun("success", 1)], true],
    [[devRun("success", 5)], false],
  ]) {
    const out = [];
    let summary = "";
    const api = { get: async () => ({ workflow_runs: runs }) };
    await devStatus({ api, repo: REPO, log: (l) => out.push(l), summary: (s) => (summary += s) });
    const warned = out.some((l) => l.startsWith("::warning title=dev is red::"));
    assert.equal(warned, red);
    assert.equal(summary.includes("bbbbbbbb"), red);
  }
});

test("devStatus turns an API error into a notice instead of failing", async () => {
  const out = [];
  const api = {
    get: async () => {
      throw new Error("403 Resource not accessible");
    },
  };
  assert.equal(await devStatus({ api, repo: REPO, log: (l) => out.push(l) }), null);
  assert.match(out[0], /^::notice::could not read dev's CI status: 403/);
});

test("client retries a 5xx and a dropped connection, but not a 4xx", async () => {
  const replies = [
    () => {
      throw new Error("socket hang up");
    },
    () => new Response("busy", { status: 502 }),
    () => new Response('{"ok":1}', { status: 200 }),
  ];
  let n = 0;
  const api = client({ fetchImpl: async () => replies[n++](), wait: async () => {} });
  assert.deepEqual(await api.get("/x"), { ok: 1 });
  assert.equal(n, 3);

  n = 0;
  const denied = client({
    fetchImpl: async () => (n++, new Response("no", { status: 403 })),
    wait: async () => {},
  });
  await assert.rejects(denied.get("/x"), /GET \/x: 403 no/);
  assert.equal(n, 1);

  const empty = client({
    fetchImpl: async () => new Response(null, { status: 201 }),
    wait: async () => {},
  });
  assert.equal(await empty.post("/rerun"), null);
});
