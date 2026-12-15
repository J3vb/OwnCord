import assert from "node:assert/strict";
import test from "node:test";
import { FLAKES, failingPart, flakeFor } from "./ci-failures.mjs";
import { fastSteps, goPackages, parseArgs, verdict } from "./verify.mjs";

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

// ── verify.mjs: --fast ──────────────────────────────────────────────────────

const fastCtx = (gone = []) => ({
  exists: (p) => !gone.includes(p),
  dirHasGo: (d) => !d.startsWith("removed"),
});
const argvOf = (steps) => steps.map((s) => `${s.cmd} ${s.args.join(" ")}`);

test("--fast parses, and --fast --all is a usage error", () => {
  assert.equal(parseArgs(["--fast", "--plan"]).fast, true);
  assert.equal(parseArgs([]).fast, false);
  assert.equal(parseArgs(["--fast", "--all"]), null);
  assert.equal(parseArgs(["--all", "--fast"]), null);
  assert.equal(parseArgs(["--fast", "--only", "nope"]), null);
});

test("a client-only change runs related tests, lint, types and the registration tests", () => {
  const paths = ["Client/src/lib/dom.ts", "docs/notes.md"];
  const client = argvOf(fastSteps("client", paths, fastCtx()));
  assert.ok(client.includes("npx vitest related --run --passWithNoTests src/lib/dom.ts"));
  assert.ok(client.includes("npx eslint src/lib/dom.ts"));
  assert.ok(
    client.some((c) => /tsc -p tsconfig\.json --noEmit --incremental --tsBuildInfoFile /.test(c)),
  );
  assert.ok(client.some((c) => /registration-points/.test(c)));
  assert.ok(client.includes("node scripts/check-mutation-shards.mjs"));
  assert.ok(!client.some((c) => /tsconfig\.e2e/.test(c)));
  assert.deepEqual(fastSteps("server", paths, fastCtx()), []);
  const hygiene = argvOf(fastSteps("hygiene", paths, fastCtx()));
  assert.ok(hygiene[0].endsWith("--ignore-unknown Client/src/lib/dom.ts docs/notes.md"));
  assert.ok(hygiene.includes("node scripts/checks/check-comment-ids.mjs"));
});

test("an e2e change adds the e2e type check and no vitest related run", () => {
  const client = argvOf(fastSteps("client", ["Client/tests/e2e/a.spec.ts"], fastCtx()));
  assert.ok(client.some((c) => /tsconfig\.e2e\.json --noEmit --incremental/.test(c)));
  assert.ok(!client.some((c) => /vitest related/.test(c)));
});

test("a server-only change tests the changed packages, plus the ws tables once", () => {
  const paths = ["Server/ws/hub.go", "Server/ws/hub_test.go", "Server/auth/totp.go", "README.md"];
  const server = argvOf(fastSteps("server", paths, fastCtx()));
  assert.ok(server.includes("gofmt -l ws/hub.go ws/hub_test.go auth/totp.go"));
  assert.ok(server.includes("go vet ./auth/ ./ws/"));
  assert.ok(server.includes("go test -count=1 ./auth/ ./ws/"));
  assert.ok(!server.some((c) => c.endsWith("./ws/") && /-run/.test(c)), "ws is already whole");
  assert.ok(server.some((c) => /-run \^TestAuthPosture_ \.\/api\/$/.test(c)));
  assert.deepEqual(fastSteps("client", paths, fastCtx()), []);
});

test("a deleted file's package is skipped when its directory is gone", () => {
  const paths = ["Server/removed/old.go", "Server/db/q.go", "Server/db/testdata/x.go"];
  assert.deepEqual(goPackages(paths, fastCtx().dirHasGo), [{ tag: "", pkgs: ["./db/"] }]);
  const server = argvOf(fastSteps("server", paths, fastCtx(["Server/removed/old.go"])));
  assert.ok(!server.some((c) => c.includes("removed")));
  assert.ok(server.includes("gofmt -l db/q.go db/testdata/x.go"));
});

test("tag-gated packages are vetted and tested under their tag", () => {
  const groups = goPackages(["Server/plugin/a.go", "Server/telemetry/b.go"], () => true);
  assert.deepEqual(groups, [
    { tag: "wazero", pkgs: ["./plugin/"] },
    { tag: "otel", pkgs: ["./telemetry/"] },
  ]);
});

test("the fast closing line says it is not the push gate and keeps the exit codes", () => {
  const ok = verdict({ failed: 0, stacks: 3, skipped: [], fast: true });
  assert.deepEqual(ok, {
    line: "GREEN (fast) 3 stack(s); run verify.mjs without --fast before pushing",
    code: 0,
  });
  const skip = verdict({ failed: 0, stacks: 1, skipped: ["gofmt"], fast: true });
  assert.match(skip.line, /^GREEN \(fast, incomplete\) .*before pushing$/);
  assert.equal(
    verdict({ failed: 0, stacks: 1, skipped: ["gofmt"], fast: true, strict: true }).code,
    3,
  );
  assert.equal(verdict({ failed: 2, stacks: 3, skipped: [], fast: true }).code, 1);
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
