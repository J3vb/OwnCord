import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  check,
  devCommitOf,
  evaluate,
  evaluateAll,
  fetchJobs,
  newestFirst,
  MAX_AGE_HOURS,
  MUTATION_SCORE_JOB,
  NIGHTLIES,
  PATCH_LIMITS,
  patchBaseTag,
  patchProblem,
  SUPPLY_CHAIN_WORKFLOW,
  TEST_DEPTH_WORKFLOW,
  WORKFLOW,
} from "./verify-nightly-drills.mjs";

// Recorded from the workflow runs API (upgrade-rehearsal.yml, branch=main,
// event=schedule): three red nights, newest first, the shape the gate reads.
const here = dirname(fileURLToPath(import.meta.url));
const readJson = (name) => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8"));
const fixture = (name) => readJson(name).workflow_runs;
const recorded = fixture("nightly-rehearsal-runs.json");

const newest = recorded[0];
const now = new Date(Date.parse(newest.created_at) + 6 * 3_600_000);
const green = { ...newest, conclusion: "success" };

test("a green nightly from last night releases", () => {
  const { ok, lines } = evaluate([green, ...recorded.slice(1)], { now });
  assert.ok(ok);
  assert.match(lines[0], /is green/);
});

test("the recorded red nightly refuses the release and links the run", () => {
  const { ok, lines } = evaluate(recorded, { now });
  assert.ok(!ok);
  assert.match(
    lines[0],
    /^::error::.*concluded failure: https:\/\/github\.com\/.*\/runs\/38132255797$/,
  );
});

test("only the newest run counts: an older green does not cover a red last night", () => {
  const { ok } = evaluate([newest, green], { now });
  assert.ok(!ok);
});

test("no runs at all refuses", () => {
  const { ok, lines } = evaluate([], { now });
  assert.ok(!ok);
  assert.match(lines[0], /no completed scheduled/);
});

test("a run still in progress is passed over for the newest completed one", () => {
  const running = { ...newest, id: 1, status: "in_progress", conclusion: null };
  assert.ok(evaluate([running, green], { now }).ok);
  assert.ok(!evaluate([running, newest], { now }).ok);
});

test("a cancelled nightly is not a green one", () => {
  assert.ok(!evaluate([{ ...newest, conclusion: "cancelled" }], { now }).ok);
});

test(`a green nightly older than ${MAX_AGE_HOURS}h refuses: the nightly stopped running`, () => {
  const stale = new Date(Date.parse(newest.created_at) + (MAX_AGE_HOURS + 1) * 3_600_000);
  const { ok, lines } = evaluate([green], { now: stale });
  assert.ok(!ok);
  assert.match(lines[0], /h old/);
});

test("ALLOW_RED_NIGHTLY releases past a red nightly with a warning, never silently", () => {
  const { ok, lines } = evaluate(recorded, { now, allowRed: true });
  assert.ok(ok);
  assert.match(lines[0], /^::warning::releasing past a red nightly/);
});

// Recorded from the workflow runs API (nightly-test-depth.yml, branch=main,
// event=schedule): the three red nights before 2026-12-05, newest first.
const depthRecorded = fixture("nightly-test-depth-runs.json");
const depthNewest = depthRecorded[0];
const depthNow = new Date(Date.parse(depthNewest.created_at) + 6 * 3_600_000);
const greenRehearsal = { ...newest, created_at: depthNewest.created_at, conclusion: "success" };
const depthGreen = { ...depthNewest, conclusion: "success" };
// A manual run on dev, an hour after the newest scheduled one.
const dispatched = (conclusion) => ({
  ...depthNewest,
  id: depthNewest.id + 1,
  event: "workflow_dispatch",
  head_branch: "dev",
  conclusion,
  created_at: new Date(Date.parse(depthNewest.created_at) + 3_600_000).toISOString(),
});
// The jobs API's answer for a run whose mutation score job concluded `conclusion`.
const scoreJobs = (conclusion) => [
  { name: "Nightly long-session soak", status: "completed", conclusion: "success" },
  { name: MUTATION_SCORE_JOB, status: "completed", conclusion },
];
const jobsFor = (...pairs) =>
  new Map(pairs.map(([run, conclusion]) => [run.id, scoreJobs(conclusion)]));
// A supply-chain scan run `hoursBefore` depthNow, dispatched on dev.
const supplyRun = (conclusion, hoursBefore = 6, id = 9_000_001) => ({
  ...depthNewest,
  id,
  name: "Weekly Supply-chain Scan",
  event: "workflow_dispatch",
  head_branch: "dev",
  html_url: `https://github.com/J3vb/OwnCord/actions/runs/${id}`,
  conclusion,
  created_at: new Date(depthNow.getTime() - hoursBefore * 3_600_000).toISOString(),
});
const supplyGreen = supplyRun("success");

test("the recorded red Nightly Test Depth refuses the release although the rehearsal is green", () => {
  const { ok, lines } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: depthRecorded },
    { now: depthNow },
  );
  assert.ok(!ok);
  assert.match(lines[0], /upgrade-rehearsal\.yml is green/);
  assert.match(
    lines[1],
    /^::error::the latest nightly nightly-test-depth\.yml run concluded failure: .*\/runs\/47470412203$/,
  );
  assert.match(lines[2], /soak/);
});

test("every nightly green releases", () => {
  const { ok, lines } = evaluateAll(
    {
      [WORKFLOW]: [greenRehearsal],
      [TEST_DEPTH_WORKFLOW]: [depthGreen],
      [SUPPLY_CHAIN_WORKFLOW]: [supplyGreen],
    },
    { now: depthNow, jobsByRun: jobsFor([depthGreen, "success"]) },
  );
  assert.ok(ok);
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => /is green/.test(l)));
});

test("a red rehearsal still refuses when Nightly Test Depth is green", () => {
  const { ok } = evaluateAll(
    { [WORKFLOW]: recorded, [TEST_DEPTH_WORKFLOW]: [depthGreen] },
    { now: depthNow, jobsByRun: jobsFor([depthGreen, "success"]) },
  );
  assert.ok(!ok);
});

test("a Nightly Test Depth with no runs at all refuses", () => {
  const { ok, lines } = evaluateAll({ [WORKFLOW]: [greenRehearsal] }, { now: depthNow });
  assert.ok(!ok);
  assert.match(
    lines[1],
    /no completed scheduled nightly-test-depth\.yml run found \(nor a run started on dev\)/,
  );
});

test("a green manual run on dev after the red scheduled one releases", () => {
  const manual = dispatched("success");
  const runs = newestFirst([depthRecorded, [manual]]);
  assert.equal(runs[0].event, "workflow_dispatch");
  const { ok, lines } = evaluateAll(
    {
      [WORKFLOW]: [greenRehearsal],
      [TEST_DEPTH_WORKFLOW]: runs,
      [SUPPLY_CHAIN_WORKFLOW]: [supplyGreen],
    },
    { now: depthNow, jobsByRun: jobsFor([manual, "success"]) },
  );
  assert.ok(ok);
  assert.match(lines[1], /workflow_dispatch on dev/);
});

test("a red manual run on dev after a green scheduled one refuses", () => {
  const runs = newestFirst([[depthGreen], [dispatched("failure")]]);
  const { ok } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: runs },
    { now: depthNow, jobsByRun: jobsFor([depthGreen, "success"]) },
  );
  assert.ok(!ok);
});

const allGreenBut = (supplyRuns) =>
  evaluateAll(
    {
      [WORKFLOW]: [greenRehearsal],
      [TEST_DEPTH_WORKFLOW]: [depthGreen],
      [SUPPLY_CHAIN_WORKFLOW]: supplyRuns,
    },
    { now: depthNow, jobsByRun: jobsFor([depthGreen, "success"]) },
  );
const supply = NIGHTLIES.find((n) => n.workflow === SUPPLY_CHAIN_WORKFLOW);

test("a red supply-chain scan refuses although both nightlies are green", () => {
  const { ok, lines } = allGreenBut([supplyRun("failure")]);
  assert.ok(!ok);
  assert.match(lines[0], /upgrade-rehearsal\.yml is green/);
  assert.match(lines[1], /nightly-test-depth\.yml is green/);
  assert.match(
    lines[2],
    /^::error::the latest nightly weekly-supply-chain\.yml run concluded failure: .*\/runs\/9000001$/,
  );
  assert.match(lines[3], /full advisory scan/);
});

test("no supply-chain scan at all refuses", () => {
  const { ok, lines } = allGreenBut([]);
  assert.ok(!ok);
  assert.match(
    lines[2],
    /no completed scheduled weekly-supply-chain\.yml run found \(nor a run started on dev\)/,
  );
});

test("a green supply-chain scan is accepted for eight days, a weekly cadence, and refused after", () => {
  assert.equal(supply.maxAgeHours, 192);
  assert.ok(allGreenBut([supplyRun("success", 7 * 24)]).ok, "last Monday's run still counts");
  const { ok, lines } = allGreenBut([supplyRun("success", 192 + 1)]);
  assert.ok(!ok);
  assert.match(lines[2], /weekly-supply-chain\.yml run is 193h old \(limit 192h\)/);
});

test("the eight-day limit is the scan's own: the other nightlies keep three nights", () => {
  const stale = new Date(depthNow.getTime() + (MAX_AGE_HOURS + 1) * 3_600_000);
  const { ok, lines } = evaluateAll(
    {
      [WORKFLOW]: [greenRehearsal],
      [TEST_DEPTH_WORKFLOW]: [depthGreen],
      [SUPPLY_CHAIN_WORKFLOW]: [supplyGreen],
    },
    { now: stale, jobsByRun: jobsFor([depthGreen, "success"]) },
  );
  assert.ok(!ok);
  assert.match(lines[0], /upgrade-rehearsal\.yml run is \d+h old \(limit 72h\)/);
  assert.match(lines.at(-1), /weekly-supply-chain\.yml is green/);
});

test("a red supply-chain dispatch on dev after a green Monday run refuses", () => {
  const monday = { ...supplyRun("success", 30, 9_000_000), event: "schedule", head_branch: "main" };
  const runs = newestFirst([[monday], [supplyRun("failure", 6)]]);
  assert.ok(!allGreenBut(runs).ok);
  assert.ok(allGreenBut(newestFirst([[monday], [supplyRun("success", 6)]])).ok);
});

test("the supply-chain workflow the gate reads exists, is scheduled and can be dispatched", () => {
  const workflow = readFileSync(
    join(here, "../../.github/workflows", SUPPLY_CHAIN_WORKFLOW),
    "utf8",
  );
  assert.match(workflow, /^ {2}schedule:$/m);
  assert.match(workflow, /^ {2}workflow_dispatch:$/m);
  assert.deepEqual(supply.sources, [
    { event: "schedule", branch: "main" },
    { event: "workflow_dispatch", branch: "dev" },
  ]);
  assert.equal(supply.requiredJob, undefined);
});

test("newestFirst orders by creation time and lists each run once", () => {
  const later = dispatched("success");
  const runs = newestFirst([depthRecorded, [later, depthRecorded[1]]]);
  assert.deepEqual(
    runs.map((r) => r.id),
    [later.id, ...depthRecorded.map((r) => r.id)],
  );
});

test("ALLOW_RED_NIGHTLY passes a red Nightly Test Depth with a warning, never silently", () => {
  const { ok, lines } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: depthRecorded },
    { now: depthNow, allowRed: true },
  );
  assert.ok(ok);
  assert.match(lines[1], /^::warning::releasing past a red nightly.*nightly-test-depth\.yml/);
});

// Recorded from the runs and jobs APIs: a green scheduled Nightly Test Depth
// run that started in the daytime, so its whole mutation matrix was skipped.
const skippedRecorded = readJson("nightly-test-depth-jobs-mutation-skipped.json");
const skippedRun = skippedRecorded.run;
const skippedNow = new Date(Date.parse(skippedRun.created_at) + 6 * 3_600_000);
const recordedJobs = new Map([[skippedRun.id, skippedRecorded.jobs.jobs]]);
const depth = (runs, opts = {}) =>
  evaluate(runs, {
    now: skippedNow,
    workflow: TEST_DEPTH_WORKFLOW,
    requiredJob: MUTATION_SCORE_JOB,
    ...opts,
  });
// A full run `hoursBefore` the recorded one, its score job ending `conclusion`.
const fullRun = (hoursBefore, runConclusion = "success", id = skippedRun.id - hoursBefore) => ({
  ...skippedRun,
  id,
  html_url: skippedRun.html_url.replace(String(skippedRun.id), String(id)),
  conclusion: runConclusion,
  created_at: new Date(Date.parse(skippedRun.created_at) - hoursBefore * 3_600_000).toISOString(),
});

test("the job name the gate reads is the one nightly-test-depth.yml declares", () => {
  const workflow = readFileSync(join(here, "../../.github/workflows", TEST_DEPTH_WORKFLOW), "utf8");
  assert.match(workflow, new RegExp(`^ {4}name: ${MUTATION_SCORE_JOB}$`, "m"));
  assert.equal(
    NIGHTLIES.find((n) => n.workflow === TEST_DEPTH_WORKFLOW).requiredJob,
    MUTATION_SCORE_JOB,
  );
});

test("the recorded green run whose mutation jobs were skipped refuses on its own", () => {
  assert.equal(skippedRun.conclusion, "success");
  const { ok, lines } = depth([skippedRun], { jobsByRun: recordedJobs });
  assert.ok(!ok);
  assert.match(
    lines[0],
    /^::error::none of the last 1 completed nightly-test-depth\.yml runs ran the "Nightly full-surface mutation score" job/,
  );
});

test("a skipped mutation job is passed over for the newest run that ran it and passed", () => {
  const older = fullRun(12);
  const jobsByRun = new Map([...recordedJobs, ...jobsFor([older, "success"])]);
  const { ok, lines } = depth([skippedRun, older], { jobsByRun });
  assert.ok(ok);
  assert.match(
    lines[0],
    new RegExp(`is green .*runs/${skippedRun.id}; .* last ran and passed in .*runs/${older.id} `),
  );
});

test("a run whose jobs were never read does not count as having run the mutation score", () => {
  const older = fullRun(12);
  assert.ok(!depth([skippedRun, older], { jobsByRun: recordedJobs }).ok);
});

test("a failed mutation score job refuses, also behind a newer green run that skipped it", () => {
  const older = fullRun(12, "failure");
  const jobsByRun = new Map([...recordedJobs, ...jobsFor([older, "failure"])]);
  const { ok, lines } = depth([skippedRun, older], { jobsByRun });
  assert.ok(!ok);
  assert.match(
    lines[0],
    new RegExp(`"Nightly full-surface mutation score" concluded failure .*runs/${older.id}$`),
  );
  // Nor does an even older pass behind the failure count.
  const oldest = fullRun(30, "success", 1);
  jobsByRun.set(oldest.id, scoreJobs("success"));
  assert.ok(!depth([skippedRun, older, oldest], { jobsByRun }).ok);
});

test("a cancelled newest run refuses even when an older run passed the mutation score", () => {
  const older = fullRun(12);
  const cancelled = { ...skippedRun, conclusion: "cancelled" };
  const jobsByRun = new Map([
    [cancelled.id, scoreJobs("cancelled")],
    ...jobsFor([older, "success"]),
  ]);
  const { ok, lines } = depth([cancelled, older], { jobsByRun });
  assert.ok(!ok);
  assert.match(lines[0], /concluded cancelled/);
});

test(`a passing mutation score older than ${MAX_AGE_HOURS}h refuses although a newer run is green`, () => {
  const older = fullRun(MAX_AGE_HOURS);
  const jobsByRun = new Map([...recordedJobs, ...jobsFor([older, "success"])]);
  const { ok, lines } = depth([skippedRun, older], { jobsByRun });
  assert.ok(!ok);
  assert.match(lines[0], new RegExp(`is ${MAX_AGE_HOURS + 6}h old \\(limit ${MAX_AGE_HOURS}h\\)`));
});

test("a mutation score from a run created before the release's dev commit refuses", () => {
  const older = fullRun(12);
  const jobsByRun = new Map([...recordedJobs, ...jobsFor([older, "success"])]);
  const devCommitAt = (hoursBefore) => ({
    sha: "adccafcb1234567890",
    date: new Date(Date.parse(skippedRun.created_at) - hoursBefore * 3_600_000).toISOString(),
  });
  const refused = depth([skippedRun, older], { jobsByRun, notBefore: devCommitAt(11) });
  assert.ok(!refused.ok);
  assert.match(refused.lines[0], /before dev commit adccafcb12 .* did not test it/);
  const covered = depth([skippedRun, older], { jobsByRun, notBefore: devCommitAt(13) });
  assert.ok(covered.ok);
  assert.match(covered.lines[0], /after dev commit adccafcb12 of this release$/);
});

test("a good run passes: green, its own mutation score passed, after the release's dev commit", () => {
  const good = fullRun(0, "success", skippedRun.id + 1);
  const notBefore = {
    sha: "abc",
    date: new Date(Date.parse(good.created_at) - 60_000).toISOString(),
  };
  const { ok, lines } = depth([good], { jobsByRun: jobsFor([good, "success"]), notBefore });
  assert.ok(ok);
  assert.match(
    lines[0],
    /; "Nightly full-surface mutation score" passed in it, after dev commit abc/,
  );
});

test("the dev-commit rule applies to Nightly Test Depth only, not to the rehearsal", () => {
  const notBefore = { sha: "abc", date: new Date(depthNow.getTime() - 60_000).toISOString() };
  const { ok, lines } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: [depthGreen] },
    { now: depthNow, jobsByRun: jobsFor([depthGreen, "success"]), notBefore },
  );
  assert.ok(!ok);
  assert.match(lines[0], /upgrade-rehearsal\.yml is green/);
  assert.match(lines[1], /^::error::.*before dev commit abc/);
});

test("devCommitOf takes the dev side of a dev-into-main merge, else the commit itself", () => {
  assert.equal(devCommitOf({ sha: "m", parents: [{ sha: "main" }, { sha: "dev" }] }), "dev");
  assert.equal(devCommitOf({ sha: "s", parents: [{ sha: "p" }] }), "s");
});

const changed = (filename, changes = 10, extra = {}) => ({ filename, changes, ...extra });
const ahead = (...files) => ({ status: "ahead", files });

test("only X.Y.Z with Z above 0 is a patch, and it belongs to X.Y.0", () => {
  assert.equal(patchBaseTag("3.1.1"), "v3.1.0");
  assert.equal(patchBaseTag("3.1.12"), "v3.1.0");
  assert.equal(patchBaseTag("3.2.0"), null);
  assert.equal(patchBaseTag("3.1.1-beta.1"), null);
});

test("a small change outside the risky paths is a small patch", () => {
  assert.equal(patchProblem(ahead(changed("Client/src/styles/app/deck.css"))), null);
  assert.equal(patchProblem(ahead(changed("Client/a.ts", PATCH_LIMITS.lines))), null);
  for (const path of ["Server/service/message_poll.go", "Client/src/lib/onCallback.ts"]) {
    assert.equal(patchProblem(ahead(changed(path, 1))), null);
  }
});

test("one line or one file over the limit is not small; tests and docs do not count", () => {
  assert.match(
    patchProblem(ahead(changed("Client/a.ts", PATCH_LIMITS.lines + 1))),
    /changes 401 lines/,
  );
  const files = (n) => Array.from({ length: n }, (_, i) => changed(`Client/src/f${i}.ts`, 1));
  assert.equal(patchProblem(ahead(...files(PATCH_LIMITS.files))), null);
  assert.match(patchProblem(ahead(...files(PATCH_LIMITS.files + 1))), /in 21 files/);
  const unshipped = [
    "CHANGELOG.md",
    "docs/x.svg",
    "Client/tests/e2e/a.spec.ts",
    "Server/api/a_test.go",
  ];
  assert.equal(patchProblem(ahead(...unshipped.map((f) => changed(f, 5000)))), null);
});

test("a risky path refuses however small, also when the file was moved away from it", () => {
  for (const path of [
    "Server/ws/hub.go",
    "Server/migrations/090_x.sql",
    "protocol/schema.json",
    "Client/src-tauri/src/native_voice/session.rs",
    "Client/src-tauri/vendor/livekit/src/room/e2ee/manager.rs",
    "Server/api/auth_handler.go",
    "Server/service/permission.go",
    "Server/api/totp_handler.go",
    "Client/src/features/connection/login-form/loginFormSubmit.ts",
    "Client/src/app/qrSignIn.ts",
    "Client/src-tauri/src/active_session.rs",
    "Server/api/middleware.go",
    "Server/api/device_code_handler.go",
    "Server/admin/middleware.go",
    "Server/admin/handlers_roles.go",
    "Server/service/access_explain.go",
    "Server/service/category_perms.go",
    "Server/service/channel_perms.go",
    "Server/service/message_perms.go",
    "Server/service/message_send_gates.go",
    "Server/service/moderation_guards.go",
    "Server/service/role_mutations.go",
    "Server/service/owner_grant.go",
    "Server/service/identity_key.go",
    "Server/service/call_log.go",
    "Server/service/dm_ring.go",
    "Client/src-tauri/src/call_service.rs",
    "Client/src-tauri/src/ws_proxy.rs",
    "Client/src/features/direct-messages/DmCallPanel.ts",
    "Client/src/lib/net/identityPins.ts",
  ]) {
    assert.match(patchProblem(ahead(changed(path, 1))), new RegExp(`it changes ${path}`));
  }
  const moved = changed("Server/api/hub.go", 0, { previous_filename: "Server/ws/hub.go" });
  assert.match(patchProblem(ahead(moved)), /Server\/ws\/hub\.go/);
});

test("a release that does not build on X.Y.0, or a file list that may be cut off, refuses", () => {
  assert.match(patchProblem({ status: "diverged", files: [] }), /diverged/);
  const many = Array.from({ length: 300 }, (_, i) => changed(`docs/${i}.md`));
  assert.match(patchProblem(ahead(...many)), /300 files or more/);
});

// A GitHub stand-in for a release: `version` with vX.Y.0 published at
// depthNow - 24 h, whose own full run started 10 h before that. The rehearsal
// and the supply-chain scan are green now; Nightly Test Depth has not run since.
const HOUR = 3_600_000;
const publishedAt = new Date(depthNow.getTime() - 24 * HOUR).toISOString();
function github({
  version = "3.1.1",
  baseConclusion = "success",
  files = [],
  later = [],
  devAge = 36,
} = {}) {
  const at = (hours) => new Date(depthNow.getTime() - hours * HOUR).toISOString();
  const run = (id, hours, conclusion = "success", took = 0.1) => ({
    ...greenRehearsal,
    id,
    conclusion,
    created_at: at(hours),
    updated_at: at(hours - took),
  });
  const depthRuns = [...later.map((args) => run(...args)), run(1, 34, baseConclusion)];
  const commit = (sha, hours) => ({ sha, parents: [], commit: { committer: { date: at(hours) } } });
  const calls = [];
  const get = async (path) => {
    calls.push(path);
    const { pathname, searchParams } = new URL(path, "https://api.github.com");
    const rest = pathname.replace("/repos/o/r/", "");
    if (rest.startsWith("actions/workflows/")) {
      if (searchParams.get("event") !== "schedule") return { workflow_runs: [] };
      if (!rest.includes(TEST_DEPTH_WORKFLOW)) return { workflow_runs: [run(9, 2)] };
      const until = searchParams.get("created")?.replace("<=", "") ?? at(0);
      return { workflow_runs: depthRuns.filter((r) => r.created_at <= until) };
    }
    if (rest.startsWith("actions/runs/")) {
      const { conclusion } = depthRuns.find((r) => rest === `actions/runs/${r.id}/jobs`);
      return { total_count: 2, jobs: scoreJobs(conclusion) };
    }
    if (rest === "commits/release") return commit("release", 1);
    if (rest === "commits/v3.1.0") return commit("base", devAge);
    if (rest.startsWith("contents/")) {
      return { content: Buffer.from(JSON.stringify({ version })).toString("base64") };
    }
    if (rest === "releases") return [{ tag_name: "v3.1.0", published_at: publishedAt }];
    if (rest === "compare/v3.1.0...release") return ahead(...files);
    throw new Error(`unexpected request ${path}`);
  };
  return { get, calls };
}
const gate = (api, opts) => check(api, "o/r", "release", { now: depthNow, ...opts });

test("a small patch without a run of its own releases on X.Y.0's, and says so", async () => {
  const { ok, lines } = await gate(github({ files: [changed("Client/a.css")] }));
  assert.ok(ok, lines.join("\n"));
  assert.match(lines[1], /^small patch on v3\.1\.0, which had its own green run/);
  assert.match(lines[2], /^::warning::not covered by its own run: .*before dev commit release/);
});

test("a patch that is not small, and a feature release, still need their own run", async () => {
  const risky = await gate(github({ files: [changed("Server/db/a.go")] }));
  assert.ok(!risky.ok);
  assert.ok(
    risky.lines.some((l) => /not a small patch on v3\.1\.0: it changes Server\/db/.test(l)),
  );
  assert.ok(!(await gate(github({ version: "3.2.0" }))).ok);
});

test("X.Y.0 released past a red nightly gives a patch nothing to lean on", async () => {
  const { ok, lines } = await gate(github({ baseConclusion: "failure" }));
  assert.ok(!ok);
  assert.ok(lines.some((l) => /v3\.1\.0 has no green nightly to lean on/.test(l)));
});

test("a red run after X.Y.0 was published is a warning for a small patch, with its link", async () => {
  const { ok, lines } = await gate(github({ later: [[2, 5, "failure"]] }));
  assert.ok(ok);
  assert.match(lines[2], /^::warning::.*concluded failure: https:/);
});

test("the override still carries a patch that is not small, with a warning", async () => {
  const api = github({ files: [changed("Server/ws/hub.go")] });
  const { ok, lines } = await gate(api, { allowRed: true });
  assert.ok(ok);
  assert.match(lines[1], /^::warning::releasing past a red nightly/);
});

test("a release its own run covers does not ask about X.Y.0", async () => {
  const api = github({ later: [[3, 0.5, "success"]] });
  assert.ok((await gate(api)).ok);
  assert.ok(!api.calls.some((c) => c.includes("compare")));
});

test("fetchJobs reads pages of 50 until it has them all", async () => {
  const all = Array.from({ length: 120 }, (_, i) => ({ name: `job ${i}` }));
  const pages = [];
  const get = async (path) => {
    const query = new URL(path, "https://api.github.com").searchParams;
    const [size, page] = [Number(query.get("per_page")), Number(query.get("page"))];
    pages.push([size, page]);
    return { total_count: all.length, jobs: all.slice((page - 1) * size, page * size) };
  };
  assert.deepEqual(await fetchJobs({ get }, "o/r", 1), all);
  assert.deepEqual(pages, [
    [50, 1],
    [50, 2],
    [50, 3],
  ]);
});

test("a run of X.Y.0 that started before its dev commit gives a patch nothing to lean on", async () => {
  const { ok, lines } = await gate(github({ devAge: 33 }));
  assert.ok(!ok);
  assert.ok(lines.some((l) => /no green nightly to lean on: .*before dev commit base/.test(l)));
});

test("a run still going when X.Y.0 was published does not count against its patches", async () => {
  const { ok, lines } = await gate(github({ later: [[2, 26, "failure", 5]] }));
  assert.ok(ok, lines.join("\n"));
});

test("the override works when the reads about X.Y.0 fail; without it the gate fails", async () => {
  const api = github();
  const get = (path) =>
    path.includes("/contents/") ? Promise.reject(new Error("502")) : api.get(path);
  assert.ok((await gate({ get }, { allowRed: true })).ok);
  await assert.rejects(gate({ get }), /502/);
});
