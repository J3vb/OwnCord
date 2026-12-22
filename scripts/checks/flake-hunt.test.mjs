import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { quarantinePattern } from "../../Client/scripts/check-quarantine.mjs";
import { SUITES, collectRows, grepFor, judge, parseRepeat, plan } from "./flake-hunt.mjs";

const SCRIPT = fileURLToPath(new URL("./flake-hunt.mjs", import.meta.url));

// The shape Playwright's JSON reporter writes under --repeat-each: one spec per
// test, one entry in `tests` per repeat. The rootDir of a config in
// tests/e2e/config/ makes the file read `../fullstack/...`.
const run = (status, message) => ({
  projectName: "",
  status: status === "passed" ? "expected" : status === "skipped" ? "skipped" : "unexpected",
  results:
    status === "skipped"
      ? []
      : [
          {
            status,
            error: message
              ? { message: `\u001b[31m${message}\u001b[39m\n    at spec.ts:1` }
              : undefined,
          },
        ],
});
const spec = (title, runs) => ({ title, file: "../fullstack/chat.spec.ts", tests: runs });

function fixture() {
  return {
    errors: [],
    suites: [
      {
        title: "../fullstack/chat.spec.ts",
        file: "../fullstack/chat.spec.ts",
        specs: [spec("always passes", [run("passed"), run("passed"), run("passed")])],
        suites: [
          {
            title: "voice",
            specs: [
              spec("sometimes fails", [
                run("passed"),
                run("failed", "Error: expected 2 | got <1>"),
                run("passed"),
              ]),
              spec("always fails", [
                run("timedOut", "Test timeout of 90000ms exceeded."),
                run("failed", "second"),
                run("failed", "third"),
              ]),
            ],
          },
        ],
      },
    ],
  };
}

test("rows count every repeat and keep the first error line without colour codes", () => {
  const rows = collectRows(fixture());
  const by = Object.fromEntries(rows.map((r) => [r.title, r]));
  assert.deepEqual(
    rows.map((r) => [r.file, r.name, r.runs, r.failures]),
    [
      ["fullstack/chat.spec.ts", "always passes", 3, 0],
      ["fullstack/chat.spec.ts", "voice › sometimes fails", 3, 1],
      ["fullstack/chat.spec.ts", "voice › always fails", 3, 3],
    ],
  );
  assert.equal(by["always fails"].firstError, "Test timeout of 90000ms exceeded.");
  assert.equal(by["sometimes fails"].firstError, "Error: expected 2 | got <1>");
});

test("a flaky and a broken test turn the repeat run red, with an escaped table", () => {
  const { markdown, annotations, red } = judge({ report: fixture(), label: "shard 1/3" });
  assert.equal(red, true);
  const lines = markdown.split("\n");
  assert.ok(lines.includes("2 of 3 tests failed in at least one run."));
  const rows = lines.filter((l) => l.startsWith("| fullstack/"));
  assert.deepEqual(rows, [
    "| fullstack/chat.spec.ts › voice › always fails | 3 | 3 | failed every run | Test timeout of 90000ms exceeded. |",
    "| fullstack/chat.spec.ts › voice › sometimes fails | 3 | 1 | flaky | Error: expected 2 \\| got &lt;1&gt; |",
    "| fullstack/chat.spec.ts › always passes | 3 | 0 | passed |  |",
  ]);
  assert.equal(annotations.length, 2);
  assert.match(annotations[0], /^::error title=Flake hunt%3A broken::/);
  assert.match(annotations[1], /^::error title=Flake hunt%3A flaky::.*failed 1 of 3 runs/);
});

test("the repeat run is green when every repeat passed", () => {
  const report = fixture();
  report.suites[0].suites = [];
  const { red, markdown } = judge({ report, label: "shard 2/3" });
  assert.equal(red, false);
  assert.match(markdown, /Every one of 1 tests passed every run\./);
});

test("a run error or an empty run is red unless a spec filter allows empty", () => {
  const timedOut = {
    ...fixture(),
    errors: [{ message: "Timed out waiting 3600s for the entire test run" }],
  };
  timedOut.suites[0].suites = [];
  assert.equal(judge({ report: timedOut, label: "x" }).red, true);
  const empty = { errors: [], suites: [] };
  assert.equal(judge({ report: empty, label: "x" }).red, true);
  assert.equal(judge({ report: empty, label: "x", allowEmpty: true }).red, false);
});

const entry = (title, file = "tests/e2e/fullstack/chat.spec.ts") => ({ file, title });

test("quarantine mode reports each entry and is red only for one that did not run", () => {
  const entries = [entry("sometimes fails"), entry("always passes"), entry("renamed away")];
  const { markdown, red, annotations } = judge({
    report: fixture(),
    label: "quarantine",
    entries,
    quarantineSuite: "fullstack",
  });
  assert.match(markdown, /sometimes fails \| 3 \| 1 \| still failing: 1 of 3 runs failed/);
  assert.match(markdown, /always passes \| 3 \| 0 \| passed 3 of 3: a candidate/);
  assert.match(markdown, /renamed away \| 0 \| 0 \| did not run/);
  assert.equal(red, true);
  assert.deepEqual(
    annotations.map((a) => a.split(" ")[0]),
    ["::warning", "::notice", "::error"],
  );
  assert.equal(
    judge({
      report: fixture(),
      label: "q",
      entries: entries.slice(0, 2),
      quarantineSuite: "fullstack",
    }).red,
    false,
  );
});

test("a quarantined test that fails in the repeat run does not turn it red", () => {
  const report = fixture();
  report.suites[0].suites[0].specs.pop();
  const { red, markdown } = judge({ report, label: "x", entries: [entry("sometimes fails")] });
  assert.equal(red, false);
  assert.match(markdown, /flaky \(quarantined\)/);
});

test("the plan sizes each shard by its measured time and the repeat count", () => {
  const { legs, skipped } = plan({
    repeat: 3,
    entries: [
      entry("a"),
      entry("b", "tests/e2e/admin/users.spec.ts"),
      entry("c", "tests/e2e/native/native-extra.spec.ts"),
    ],
  });
  assert.deepEqual(
    legs.map((l) => [l.id, l.mode, l.script, l.shard, l.timeout, l.global_ms]),
    [
      ["shard-1", "repeat", "test:e2e:fullstack", "1/3", 42, 27 * 60_000],
      ["shard-2", "repeat", "test:e2e:fullstack", "2/3", 57, 42 * 60_000],
      ["shard-3", "repeat", "test:e2e:fullstack", "3/3", 49, 34 * 60_000],
      ["quarantine-fullstack", "quarantine", "test:e2e:fullstack", "", 40, 0],
      ["quarantine-admin", "quarantine", "test:e2e:admin", "", 40, 0],
    ],
  );
  assert.deepEqual(
    skipped.map((s) => s.entry.title),
    ["c"],
  );
  assert.equal(plan({ repeat: 1, entries: [] }).legs.length, 3);
});

test("the repeat input defaults to 3 and refuses anything but 1 to 5", () => {
  assert.equal(parseRepeat(""), 3);
  assert.equal(parseRepeat(undefined), 3);
  assert.equal(parseRepeat("5"), 5);
  for (const bad of ["0", "6", "2.5", "3; rm -rf /", "x"]) assert.throws(() => parseRepeat(bad));
});

test("the grep for a suite matches only its own entries", () => {
  const re = new RegExp(
    grepFor("fullstack", [entry("two (users)"), entry("x", "tests/e2e/admin/a.spec.ts")]),
  );
  assert.ok(re.test(" chat.spec.ts two (users)"));
  assert.ok(!re.test(" a.spec.ts x"));
  assert.throws(() => grepFor("web", [entry("a")]));
});

test("each runnable suite's grep is the pattern its own config inverts", () => {
  for (const s of SUITES.filter((x) => x.script)) {
    const src = readFileSync(new URL(`../../Client/${s.config}`, import.meta.url), "utf8");
    assert.ok(
      src.includes(`quarantineGrepInvert({ rootDir: "${s.rootDir}" })`),
      `${s.config} must pass rootDir "${s.rootDir}"`,
    );
    const e = entry("t", `${s.prefix}x.spec.ts`);
    assert.equal(grepFor(s.suite, [e]), quarantinePattern([e], { rootDir: s.rootDir }).source);
  }
});

test("the CLI writes the summary and exits 1 on the fixture, 0 on a clean report", () => {
  const dir = mkdtempSync(join(tmpdir(), "flake-hunt-"));
  const summary = join(dir, "summary.md");
  const cli = (report) => {
    const file = join(dir, "report.json");
    writeFileSync(file, JSON.stringify(report));
    writeFileSync(summary, "");
    return spawnSync(process.execPath, [SCRIPT, "report", "--json", file, "--label", "t"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    });
  };
  const red = cli(fixture());
  assert.equal(red.status, 1, red.stderr);
  assert.match(readFileSync(summary, "utf8"), /\| failed every run \|/);
  const clean = fixture();
  clean.suites[0].suites = [];
  assert.equal(cli(clean).status, 0);
  const missing = spawnSync(
    process.execPath,
    [SCRIPT, "report", "--json", join(dir, "nope.json")],
    {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    },
  );
  assert.equal(missing.status, 1);
});
