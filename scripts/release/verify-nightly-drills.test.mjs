import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluate,
  evaluateAll,
  newestFirst,
  MAX_AGE_HOURS,
  TEST_DEPTH_WORKFLOW,
  WORKFLOW,
} from "./verify-nightly-drills.mjs";

// Recorded from the workflow runs API (upgrade-rehearsal.yml, branch=main,
// event=schedule): three red nights, newest first, the shape the gate reads.
const fixture = (name) =>
  JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", name), "utf8"))
    .workflow_runs;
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

test("both nightlies green releases", () => {
  const { ok, lines } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: [depthGreen] },
    { now: depthNow },
  );
  assert.ok(ok);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => /is green/.test(l)));
});

test("a red rehearsal still refuses when Nightly Test Depth is green", () => {
  const { ok } = evaluateAll(
    { [WORKFLOW]: recorded, [TEST_DEPTH_WORKFLOW]: [depthGreen] },
    { now: depthNow },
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
  const runs = newestFirst([depthRecorded, [dispatched("success")]]);
  assert.equal(runs[0].event, "workflow_dispatch");
  const { ok, lines } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: runs },
    { now: depthNow },
  );
  assert.ok(ok);
  assert.match(lines[1], /workflow_dispatch on dev/);
});

test("a red manual run on dev after a green scheduled one refuses", () => {
  const runs = newestFirst([[depthGreen], [dispatched("failure")]]);
  const { ok } = evaluateAll(
    { [WORKFLOW]: [greenRehearsal], [TEST_DEPTH_WORKFLOW]: runs },
    { now: depthNow },
  );
  assert.ok(!ok);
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
