// The production e2e run is split into shards, and ci.yml applies its skip
// budget once, to the merged blob reports (`playwright merge-reports`). This
// runs a two-file suite the same way, so a Playwright upgrade that changed how
// a merge treats the budget reporter, or a reporter that stopped failing a
// merge, turns this red instead of letting each shard's skips go uncounted.
//
//   node --test scripts/skip-budget-shards.test.mjs
//
// No browser: the fixture tests never open a page.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(CLIENT, "node_modules", "@playwright", "test", "cli.js");
const REPORTER = join(CLIENT, "tests", "e2e", "support", "skipBudget.ts");
const PLAYWRIGHT = pathToFileURL(join(CLIENT, "node_modules", "@playwright", "test", "index.mjs"));

let dir;
let blobs;

/** One skipped test in each file, so each shard alone sees one skip. */
const spec = (extra = "") => `import { test } from ${JSON.stringify(PLAYWRIGHT.href)};
test("runs", () => {});
test("skips", () => test.skip(true, "fixture"));
${extra}`;

function playwright(args, env = {}) {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, CI: "", FORCE_COLOR: "0", ...env },
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

/** Merge the shards' blob reports with a budget of `max`. */
function merge(max, exemptTag) {
  writeFileSync(
    join(dir, "merge.config.mjs"),
    `export default { testDir: ".", reporter: [[${JSON.stringify(REPORTER)}, ${JSON.stringify({ max, exemptTag })}]] };\n`,
  );
  return playwright(["merge-reports", "--config", "merge.config.mjs", blobs]);
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "skip-budget-shards-"));
  blobs = join(dir, "blobs");
  writeFileSync(join(dir, "a.spec.mjs"), spec());
  writeFileSync(
    join(dir, "b.spec.mjs"),
    spec(`test("skips elsewhere", { tag: "@elsewhere" }, () => test.skip(true, "fixture"));\n`),
  );
  writeFileSync(join(dir, "shard.config.mjs"), `export default { testDir: ".", workers: 1 };\n`);
  for (const shard of ["1/2", "2/2"]) {
    const run = playwright(
      ["test", "--config", "shard.config.mjs", `--shard=${shard}`, "--reporter=blob"],
      { PLAYWRIGHT_BLOB_OUTPUT_DIR: blobs, PWTEST_BLOB_DO_NOT_REMOVE: "1" },
    );
    assert.equal(run.status, 0, run.output);
  }
  assert.deepEqual(readdirSync(blobs).sort(), ["report-1.zip", "report-2.zip"]);
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("the merged run counts every shard's skips against one budget", () => {
  // Shard 1 skips one test and shard 2 two; neither alone exceeds 2.
  const over = merge(2);
  assert.equal(over.status, 1, over.output);
  assert.match(over.output, /3 tests skipped; this run allows 2\./);
  assert.equal(merge(3).status, 0);
});

test("a tagged skip stays exempt after the merge", () => {
  const run = merge(2, "@elsewhere");
  assert.equal(run.status, 0, run.output);
});

test("an unsharded run over its budget fails too", () => {
  writeFileSync(
    join(dir, "plain.config.mjs"),
    `export default { testDir: ".", workers: 1, reporter: [[${JSON.stringify(REPORTER)}, { max: 2 }]] };\n`,
  );
  const run = playwright(["test", "--config", "plain.config.mjs"]);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /3 tests skipped; this run allows 2\./);
});
