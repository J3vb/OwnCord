import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { auditSpecs, filesInReport, listConfigs, listSpecFiles } from "./check-e2e-specs.mjs";

const NATIVE = "tests/e2e/native/exit-info.spec.ts";
const MOCKED = "tests/e2e/connect-page.spec.ts";

test("every spec selected passes", () => {
  assert.deepEqual(
    auditSpecs({ specs: [NATIVE, MOCKED], selected: new Set([NATIVE, MOCKED]) }),
    [],
  );
});

test("a spec no project selects fails, by name", () => {
  const failures = auditSpecs({
    specs: [NATIVE, MOCKED],
    selected: new Set([MOCKED]),
    allowed: {},
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /native\/exit-info\.spec\.ts is selected by no Playwright project/);
});

test("an allowed spec passes only with a reason, and only while it exists and runs nowhere", () => {
  const specs = [NATIVE, MOCKED];
  const selected = new Set([MOCKED]);
  assert.deepEqual(
    auditSpecs({ specs, selected, allowed: { [NATIVE]: "kept for a manual run" } }),
    [],
  );
  assert.match(auditSpecs({ specs, selected, allowed: { [NATIVE]: " " } })[0], /needs a reason/);
  assert.match(
    auditSpecs({ specs, selected: new Set(specs), allowed: { [MOCKED]: "stale" } })[0],
    /which a config now runs/,
  );
  assert.match(
    auditSpecs({
      specs,
      selected: new Set(specs),
      allowed: { "tests/e2e/gone.spec.ts": "old" },
    })[0],
    /does not exist/,
  );
});

test("report files resolve against the report's rootDir", () => {
  const root = "/c";
  const report = {
    config: { rootDir: "/c/tests/e2e/native" },
    suites: [
      { file: "exit-info.spec.ts", specs: [{}], suites: [] },
      // A file with no selected test is not selected.
      { file: "smoke.spec.ts", specs: [], suites: [] },
      { file: "dm.spec.ts", specs: [], suites: [{ file: "dm.spec.ts", specs: [{}] }] },
    ],
  };
  assert.deepEqual([...filesInReport(report, root)].sort(), [
    "tests/e2e/native/dm.spec.ts",
    "tests/e2e/native/exit-info.spec.ts",
  ]);
});

test("spec and config discovery cover every folder and every config", () => {
  const root = mkdtempSync(join(tmpdir(), "e2e-specs-"));
  try {
    for (const dir of ["tests/e2e/config", "tests/e2e/native", "tests/e2e/fullstack"])
      mkdirSync(join(root, dir), { recursive: true });
    for (const file of [
      "tests/e2e/a.spec.ts",
      "tests/e2e/helpers.ts",
      "tests/e2e/native/b.spec.ts",
      "tests/e2e/fullstack/c.measure.ts",
      "tests/e2e/config/playwright.config.web.ts",
      "tests/e2e/config/clientRoot.ts",
    ])
      writeFileSync(join(root, file), "");
    assert.deepEqual(listSpecFiles(root), [
      "tests/e2e/a.spec.ts",
      "tests/e2e/fullstack/c.measure.ts",
      "tests/e2e/native/b.spec.ts",
    ]);
    assert.deepEqual(listConfigs(root), [
      "playwright.config.ts",
      "tests/e2e/config/playwright.config.web.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
