#!/usr/bin/env node
// The weekly flake hunt (.github/workflows/weekly-flake-hunt.yml): plans its
// jobs and judges their Playwright JSON reports. Two kinds of job:
//
//   repeat      the real-server suite in its three CI shards, every test run
//               `--repeat-each` times with retries off. Red when a test failed
//               in any repeat: in some (a flake) or in all (broken on dev).
//   quarantine  only the tests listed in Client/tests/e2e/quarantine.json, per
//               suite, with OWNCORD_FLAKES=1. Reports each entry as passed N of
//               N (a candidate to take out) or still failing; red only when an
//               entry did not run at all, which means the hunt itself broke.
//
//   node scripts/checks/flake-hunt.mjs plan             >> "$GITHUB_OUTPUT"
//   node scripts/checks/flake-hunt.mjs grep <suite>     # --grep for a suite's entries
//   node scripts/checks/flake-hunt.mjs report --json <file> --label <text>
//        [--quarantine <suite>] [--allow-empty]
//   node --test scripts/checks/flake-hunt.test.mjs
//
// The workflow never blocks a merge or a release; a red run is the signal.

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { QUARANTINE_PATH, quarantinePattern } from "../../Client/scripts/check-quarantine.mjs";
import { command, mdCell, oneLine } from "../../Client/scripts/workflow-output.mjs";

export const DEFAULT_REPEAT = 3;
export const MAX_REPEAT = 5;

// Measured single-run minutes of each real-server shard on CI (2026-12), and
// what a job spends outside Playwright: Go and Vite builds, npm ci and a cold
// browser install. Playwright's global timeout gets the test time plus a
// quarter, the job that plus the setup, so the reporters still write on a
// slow night before the runner is killed.
export const SHARD_MINUTES = { 1: 7, 2: 11, 3: 9 };
const SETUP_MINUTES = 15;
const QUARANTINE_JOB_MINUTES = 40;

/**
 * Which suite a quarantine entry belongs to, by its spec path, and the npm
 * script that runs that suite on a Linux runner (null: the hunt cannot run
 * it, with the reason). `config` and `rootDir` are the suite's Playwright
 * config and the rootDir it passes to quarantineGrepInvert, so the hunt's
 * --grep is the pattern that config inverts. First match wins; the mocked suite is the catch-all
 * for specs directly under tests/e2e/.
 */
export const SUITES = [
  {
    suite: "native",
    prefix: "tests/e2e/native/",
    script: null,
    why: "needs the Windows native E2E build, which only ci.yml makes",
  },
  {
    suite: "native-voice",
    prefix: "tests/e2e/native-voice/",
    script: null,
    why: "needs the Linux native client build",
  },
  {
    suite: "artifact-smoke",
    prefix: "tests/e2e/artifact-smoke/",
    script: null,
    why: "needs packaged release artifacts",
  },
  {
    suite: "fullstack",
    prefix: "tests/e2e/fullstack/",
    script: "test:e2e:fullstack",
    config: "tests/e2e/config/playwright.config.fullstack.ts",
    rootDir: "tests/e2e/fullstack",
  },
  {
    suite: "admin",
    prefix: "tests/e2e/admin/",
    script: "test:e2e:admin",
    config: "tests/e2e/config/playwright.config.admin.ts",
    rootDir: "tests/e2e/admin",
  },
  {
    suite: "web",
    prefix: "tests/e2e/web/",
    script: "test:e2e:web",
    config: "tests/e2e/config/playwright.config.web.ts",
    rootDir: "tests/e2e/web",
  },
  {
    suite: "mocked",
    prefix: "tests/e2e/",
    script: "test:e2e",
    config: "playwright.config.ts",
    rootDir: "tests/e2e",
  },
];

export const suiteOf = (file) => SUITES.find((s) => String(file).startsWith(s.prefix));

/** Validated repeat count from the dispatch input (empty on a schedule). */
export function parseRepeat(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return DEFAULT_REPEAT;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT)
    throw new Error(
      `repeat must be a whole number from 1 to ${MAX_REPEAT}, got ${JSON.stringify(text)}`,
    );
  return n;
}

/** The job matrix: one leg per real-server shard, one per runnable quarantine suite. */
export function plan({ repeat, entries }) {
  const legs = Object.entries(SHARD_MINUTES).map(([shard, minutes]) => {
    const testMinutes = Math.ceil(minutes * repeat * 1.25);
    return {
      id: `shard-${shard}`,
      label: `real server shard ${shard}/3, ${repeat}x`,
      mode: "repeat",
      script: "test:e2e:fullstack",
      shard: `${shard}/3`,
      suite: "",
      timeout: testMinutes + SETUP_MINUTES,
      global_ms: testMinutes * 60_000,
    };
  });
  const skipped = [];
  const suites = new Set();
  for (const entry of entries) {
    const s = suiteOf(entry.file);
    if (!s) skipped.push({ entry, why: "is not under tests/e2e/" });
    else if (!s.script) skipped.push({ entry, why: s.why });
    else suites.add(s.suite);
  }
  for (const name of suites) {
    const s = SUITES.find((x) => x.suite === name);
    legs.push({
      id: `quarantine-${name}`,
      label: `quarantined ${name} tests, ${repeat}x`,
      mode: "quarantine",
      script: s.script,
      shard: "",
      suite: name,
      timeout: QUARANTINE_JOB_MINUTES,
      global_ms: 0,
    });
  }
  return { legs, skipped };
}

/** The `--grep` source for one suite's quarantine entries. */
export function grepFor(suite, entries) {
  const mine = entries.filter((e) => suiteOf(e.file)?.suite === suite);
  if (mine.length === 0) throw new Error(`no quarantine entry belongs to suite ${suite}`);
  const { rootDir } = SUITES.find((s) => s.suite === suite);
  return quarantinePattern(mine, { rootDir }).source;
}

// ── Report ──────────────────────────────────────────────────────────────────

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function firstErrorLine(result) {
  const message = result?.error?.message ?? result?.errors?.[0]?.message ?? "";
  const line = String(message)
    .replace(ANSI, "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  return line ?? "";
}

/** The spec path below tests/e2e/, whichever folder the config's rootDir is. */
const belowE2e = (file) =>
  String(file)
    .replace(/\\/g, "/")
    .replace(/^(?:\.\.\/)+/, "")
    .replace(/^(?:.*\/)?tests\/e2e\//, "");

/**
 * One row per test (spec file, describe path, title, project), counting its
 * repeats. A repeat that was skipped or never started is not a run.
 */
export function collectRows(report) {
  const rows = new Map();
  const walk = (suite, path) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const key = [spec.file, ...path, spec.title, t.projectName ?? ""].join("\u0000");
        const row = rows.get(key) ?? {
          file: belowE2e(spec.file),
          title: spec.title,
          name: [...path, spec.title].join(" › "),
          project: t.projectName ?? "",
          runs: 0,
          failures: 0,
          firstError: "",
        };
        rows.set(key, row);
        if (t.status === "skipped") continue;
        row.runs += 1;
        if (t.status === "unexpected" || t.status === "flaky") {
          row.failures += 1;
          if (!row.firstError) {
            const failed = (t.results ?? []).find((r) => r.status !== "passed");
            row.firstError = firstErrorLine(failed);
          }
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  };
  for (const fileSuite of report.suites ?? []) walk(fileSuite, []);
  return [...rows.values()];
}

export const verdictOf = (row) =>
  row.runs === 0
    ? "did not run"
    : row.failures === 0
      ? "passed"
      : row.failures < row.runs
        ? "flaky"
        : "failed every run";

// The report names a spec relative to the config's rootDir, which may sit
// below tests/e2e/ (fullstack/chat.spec.ts reads chat.spec.ts there).
const isEntryRow = (entry) => (row) => {
  const want = belowE2e(entry.file);
  return (want === row.file || want.endsWith(`/${row.file}`)) && row.title === entry.title;
};

/**
 * Judge one report. Returns the Markdown summary, the workflow annotations and
 * whether the job should end red.
 */
export function judge({ report, label, entries = [], quarantineSuite = "", allowEmpty = false }) {
  const rows = collectRows(report);
  const md = [`### Flake hunt: ${mdCell(label)}`, ""];
  const annotations = [];
  let red = false;

  const errors = (report.errors ?? []).map((e) => firstErrorLine({ error: e })).filter(Boolean);
  for (const e of errors) {
    red = true;
    annotations.push(command("error", { title: "Flake hunt" }, `${label}: ${oneLine(e)}`));
  }

  if (quarantineSuite) {
    const mine = entries.filter((e) => suiteOf(e.file)?.suite === quarantineSuite);
    md.push(
      "| Quarantined test | Runs | Failures | Result | First error |",
      "|---|---|---|---|---|",
    );
    for (const entry of mine) {
      const hits = rows.filter(isEntryRow(entry));
      const runs = hits.reduce((n, r) => n + r.runs, 0);
      const failures = hits.reduce((n, r) => n + r.failures, 0);
      const firstError = hits.find((r) => r.firstError)?.firstError ?? "";
      let result;
      if (runs === 0) {
        red = true;
        result = "did not run: the hunt's filter or setup is broken";
        annotations.push(
          command("error", { title: "Flake hunt" }, `${entry.file}: "${entry.title}" did not run`),
        );
      } else if (failures === 0) {
        result = `passed ${runs} of ${runs}: a candidate to take out of quarantine`;
        annotations.push(
          command("notice", { title: "Flake hunt" }, `${entry.file}: "${entry.title}" ${result}`),
        );
      } else {
        result = `still failing: ${failures} of ${runs} runs failed`;
        annotations.push(
          command("warning", { title: "Flake hunt" }, `${entry.file}: "${entry.title}" ${result}`),
        );
      }
      md.push(
        `| ${mdCell(`${entry.file} › ${entry.title}`)} | ${runs} | ${failures} | ${mdCell(result)} | ${mdCell(firstError)} |`,
      );
    }
  } else {
    const ran = rows.filter((r) => r.runs > 0);
    const quarantined = (row) => entries.some((e) => isEntryRow(e)(row));
    const order = { "failed every run": 0, flaky: 1, passed: 2, "did not run": 3 };
    rows.sort((a, b) => order[verdictOf(a)] - order[verdictOf(b)] || a.name.localeCompare(b.name));
    const bad = rows.filter((r) => r.failures > 0 && !quarantined(r));
    md.push(
      bad.length === 0
        ? `Every one of ${ran.length} tests passed every run.`
        : `${bad.length} of ${ran.length} tests failed in at least one run.`,
      "",
      "| Test | Runs | Failures | Result | First error |",
      "|---|---|---|---|---|",
    );
    for (const row of rows) {
      const project = row.project ? ` [${row.project}]` : "";
      const result = quarantined(row) ? `${verdictOf(row)} (quarantined)` : verdictOf(row);
      md.push(
        `| ${mdCell(`${row.file} › ${row.name}${project}`)} | ${row.runs} | ${row.failures} | ${mdCell(result)} | ${mdCell(row.firstError)} |`,
      );
    }
    for (const row of bad) {
      red = true;
      const what = row.failures < row.runs ? "flaky" : "broken";
      annotations.push(
        command(
          "error",
          { title: `Flake hunt: ${what}` },
          `${row.file} › ${row.name}: failed ${row.failures} of ${row.runs} runs. ${row.firstError}`,
        ),
      );
    }
    if (ran.length === 0 && !allowEmpty) {
      red = true;
      md.push("", "No test ran.");
      annotations.push(command("error", { title: "Flake hunt" }, `${label}: no test ran`));
    }
  }

  if (errors.length) md.push("", "Run errors:", "", ...errors.map((e) => `- ${mdCell(e)}`));
  return { markdown: md.join("\n") + "\n", annotations, red };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function loadEntries() {
  return JSON.parse(readFileSync(QUARANTINE_PATH, "utf8")).quarantine ?? [];
}

function summary(text) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, text);
  else process.stderr.write(text);
}

function runPlan() {
  const repeat = parseRepeat(process.env.FLAKE_HUNT_REPEAT);
  const entries = loadEntries();
  const { legs, skipped } = plan({ repeat, entries });
  const md = [`### Flake hunt plan`, "", `Each test runs ${repeat} times, retries off.`, ""];
  if (entries.length === 0) {
    md.push("The quarantine list is empty: no quarantined test to run.");
  } else {
    md.push("| Quarantined test | Suite | Run here |", "|---|---|---|");
    for (const e of entries) {
      const s = suiteOf(e.file);
      const skip = skipped.find((x) => x.entry === e);
      md.push(
        `| ${mdCell(`${e.file} › ${e.title}`)} | ${mdCell(s?.suite ?? "none")} | ${mdCell(skip ? `no: ${skip.why}` : "yes")} |`,
      );
      if (skip)
        console.error(
          command(
            "warning",
            { title: "Flake hunt" },
            `${e.file}: "${e.title}" is not run by the hunt: ${skip.why}`,
          ),
        );
    }
  }
  summary(md.join("\n") + "\n");
  process.stdout.write(`repeat=${repeat}\nlegs=${JSON.stringify(legs)}\n`);
}

function runReport(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      json: { type: "string" },
      label: { type: "string", default: "" },
      quarantine: { type: "string", default: "" },
      "allow-empty": { type: "boolean", default: false },
    },
  });
  let report;
  try {
    report = JSON.parse(readFileSync(resolve(values.json), "utf8"));
  } catch (err) {
    console.log(
      command(
        "error",
        { title: "Flake hunt" },
        `${values.label}: no Playwright JSON report (${err.message})`,
      ),
    );
    summary(
      `### Flake hunt: ${mdCell(values.label)}\n\nPlaywright wrote no JSON report; see the job log.\n`,
    );
    return 1;
  }
  const { markdown, annotations, red } = judge({
    report,
    label: values.label,
    entries: loadEntries(),
    quarantineSuite: values.quarantine,
    allowEmpty: values["allow-empty"],
  });
  summary(markdown);
  for (const a of annotations) console.log(a);
  return red ? 1 : 0;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "plan") return runPlan();
  if (cmd === "grep") return void process.stdout.write(grepFor(rest[0], loadEntries()) + "\n");
  if (cmd === "report") return void (process.exitCode = runReport(rest));
  console.error("usage: flake-hunt.mjs plan | grep <suite> | report --json <file> --label <text>");
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(command("error", { title: "Flake hunt" }, err.message));
    process.exitCode = 1;
  }
}
