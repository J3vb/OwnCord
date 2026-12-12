import assert from "node:assert/strict";
import test from "node:test";
import { FLAKES, failingPart, flakeFor } from "./ci-failures.mjs";
import { verdict } from "./verify.mjs";

// ── verify.mjs: the closing line ────────────────────────────────────────────

test("a run with nothing skipped is plainly GREEN and exits 0", () => {
  assert.deepEqual(verdict({ failed: 0, stacks: 2, skipped: [] }), {
    line: "GREEN 2 stack(s)",
    code: 0,
  });
});

test("a run that skipped a tool says GREEN (incomplete), names it, and still exits 0", () => {
  const v = verdict({ failed: 0, stacks: 2, skipped: ["actionlint", "shellcheck"] });
  assert.equal(v.code, 0);
  assert.match(v.line, /^GREEN \(incomplete\) 2 stack\(s\); not run here: actionlint; shellcheck$/);
});

test("strict mode turns a skip into exit 3 and never prints GREEN", () => {
  const v = verdict({ failed: 0, stacks: 1, skipped: ["zizmor"], strict: true });
  assert.equal(v.code, 3);
  assert.doesNotMatch(v.line, /GREEN/);
  assert.match(v.line, /zizmor/);
});

test("a failure is RED whatever was skipped", () => {
  const v = verdict({ failed: 1, stacks: 3, skipped: ["gitleaks"], strict: true });
  assert.deepEqual(v, { line: "RED   1 of 3 stack(s) failed", code: 1 });
});

// ── ci-failures.mjs: flake matching ─────────────────────────────────────────

const playwrightRun = (summary) =>
  [
    "##[group]Run npx playwright test",
    "  ✘  12 [chromium] › tests/e2e/appeal-review.spec.ts:40:3 › appeal is reviewed",
    "  ✓  13 [chromium] › tests/e2e/fullstack/long-session.spec.ts:10:3 › survives an hour",
    summary,
    "##[error]Process completed with exit code 1.",
  ].join("\n");

test("real test failures are never a known flake, whatever specs the log names", () => {
  assert.equal(flakeFor("Client E2E", playwrightRun("  57 failed\n  1 flaky")), undefined);
  assert.equal(
    flakeFor(
      "Server (windows-latest)",
      "runtime.scanstack: bad pointer\n  3 failed\n##[error]Process completed with exit code 1.",
    ),
    undefined,
  );
});

test("a step is not excused by its name", () => {
  const log = [
    "##[group]Run bash scripts/ci/playwright-install.sh",
    "scripts/ci/playwright-install.sh: line 4: syntax error",
    "##[error]Process completed with exit code 2.",
  ].join("\n");
  assert.equal(flakeFor("Client E2E\nInstall Playwright browser", failingPart(log)), undefined);
});

test("a retry-only Playwright result is a note to investigate, not a re-run", () => {
  const f = flakeFor("Client E2E", playwrightRun("  1 flaky\n  200 passed"));
  assert.ok(f, "matched");
  assert.equal(f.rerun, false);
  assert.doesNotMatch(f.say, /re-run\./i);
});

test("the narrow runtime signatures still match", () => {
  assert.ok(flakeFor("Server (windows-latest)", "fatal error: runtime.scanstack"));
  assert.equal(flakeFor("Server (ubuntu-latest)", "fatal error: runtime.scanstack"), undefined);
  assert.ok(flakeFor("Client E2E", "Lazy deopt after a fast API call"));
});

test("no entry matches a step name alone", () => {
  for (const f of FLAKES) assert.equal(f.re.test("Install Playwright browser"), false, f.say);
});

test("the excerpt is the step that failed the job, not an earlier forgiven one", () => {
  const log = [
    "2026-12-04T10:00:00.0000000Z ##[group]Run osv-scanner scan",
    "2026-12-04T10:00:01.0000000Z advisory GHSA-xxxx in a dev dependency",
    "2026-12-04T10:00:01.0000000Z ##[error]Process completed with exit code 1.",
    "2026-12-04T10:00:02.0000000Z ##[group]Run cargo deny check",
    "2026-12-04T10:00:03.0000000Z error[banned]: crate is banned",
    "2026-12-04T10:00:03.0000000Z ##[error]Process completed with exit code 1.",
  ].join("\n");
  const part = failingPart(log);
  assert.match(part, /crate is banned/);
  assert.doesNotMatch(part, /osv-scanner|GHSA/);
});
