#!/usr/bin/env node
// Refreshes tests/mutation/shard-costs.json from one Nightly Test Depth run.
//
//   node scripts/update-mutation-costs.mjs --run <run id>
//   node scripts/update-mutation-costs.mjs --run <run id> --summary summary.json
//   node scripts/update-mutation-costs.mjs --run <run id> --revision <dev sha> --overhead 8
//
// It needs `gh` signed in and a git history that reaches the run's revision.
// For each "Nightly mutation baseline (<shard>)" job it takes the minutes of
// the "Run mutation shard" step, then spreads them over the files that shard
// held at the run's dev revision. The weight is a file's non-blank lines at
// that revision, or its scored mutants when --summary points at the run's
// mutation-score summary (summary.json from the aggregate step), which is
// closer to what Stryker actually spends.
//
// The step's minutes include the dry run (the initial test run before any
// mutant), a fixed cost per shard. --overhead <minutes> takes that off every
// shard before spreading; the default 0 keeps the file safely pessimistic.
//
//   node --test scripts/pack-mutation-shards.test.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nonBlankLines } from "../tests/mutation/packShards.mjs";

const JOB_NAME = /^Nightly mutation baseline \((.+)\)$/;
const STEP_NAME = "Run mutation shard";
const DEFAULT_TARGET_MINUTES = 32;

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Minutes of the mutation step per shard, from the pages of the run's jobs
 * API. Jobs that did not succeed are left out: a cancelled shard's minutes
 * are the timeout, not its cost.
 * @param {Array<{ jobs: Array<any> }>} pages
 * @returns {Record<string, number>}
 */
export function shardMinutesFromJobs(pages) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const { jobs } of pages) {
    for (const job of jobs) {
      const shard = JOB_NAME.exec(job.name)?.[1];
      if (!shard || job.conclusion !== "success") continue;
      const step = job.steps?.find((s) => s.name === STEP_NAME);
      if (!step?.started_at || !step?.completed_at) continue;
      const minutes = (Date.parse(step.completed_at) - Date.parse(step.started_at)) / 60000;
      if (Number.isFinite(minutes) && minutes > 0) out[shard] = minutes;
    }
  }
  return out;
}

/** When the run pinned dev: the pin job's start, else the run's. */
export function pinTime(pages, runStartedAt) {
  for (const { jobs } of pages) {
    const pin = jobs.find((j) => j.name === "Pin dev revision");
    if (pin?.started_at) return pin.started_at;
  }
  return runStartedAt;
}

/**
 * Spreads each shard's minutes over its files in proportion to `weight`.
 * A shard whose files all weigh nothing shares its minutes evenly. A shard
 * with no recorded minutes contributes nothing.
 * @param {Record<string, number>} minutes shard -> minutes
 * @param {Record<string, string[]>} shardFiles shard -> files
 * @param {(file: string) => number} weight
 * @returns {Record<string, number>}
 */
export function spreadMinutes(minutes, shardFiles, weight) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [shard, files] of Object.entries(shardFiles)) {
    if (!(minutes[shard] > 0) || files.length === 0) continue;
    const weights = files.map((f) => Math.max(0, weight(f)));
    const total = weights.reduce((a, b) => a + b, 0);
    files.forEach((file, i) => {
      out[file] = total > 0 ? (minutes[shard] * weights[i]) / total : minutes[shard] / files.length;
    });
  }
  return out;
}

/** The cost file's JSON text: sorted keys, two decimals, one trailing newline. */
export function costFileText({ source, targetMinutes, files }) {
  const sorted = Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((f) => [f, round2(files[f])]),
  );
  return JSON.stringify({ source, targetMinutes, files: sorted }, null, 2) + "\n";
}

/** Scored mutants per file out of a mutation-score summary.json. */
export function weightsFromSummary(summary) {
  return Object.fromEntries(
    Object.entries(summary.perFile ?? {}).map(([file, entry]) => [file, entry.scored ?? 0]),
  );
}

const gh = (path) =>
  JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));

function listJobPages(run) {
  const pages = [];
  for (let page = 1; ; page++) {
    const body = gh(`repos/{owner}/{repo}/actions/runs/${run}/jobs?per_page=100&page=${page}`);
    pages.push(body);
    if (body.jobs.length < 100 || pages.flatMap((p) => p.jobs).length >= body.total_count) break;
  }
  return pages;
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Imports the shard config as it was at `revision`, with its base config stubbed out. */
async function shardsAtRevision(repoRoot, revision) {
  const text = git(repoRoot, "show", `${revision}:Client/tests/mutation/stryker.shard.config.mjs`);
  const stub = text.replace(
    /^import base from .*$/m,
    "const base = { reporters: [], thresholds: {} };",
  );
  const dir = mkdtempSync(join(tmpdir(), "oc-shards-"));
  try {
    const file = join(dir, "config.mjs");
    writeFileSync(file, stub);
    let name = "livekit";
    for (let attempt = 0; attempt < 2; attempt++) {
      process.env.STRYKER_SHARD = name;
      try {
        const mod = await import(`${pathToFileURL(file).href}?try=${attempt}`);
        return mod.shards;
      } catch (err) {
        const first = /expected one of: ([^,]+)/.exec(String(err.message))?.[1];
        if (!first || attempt) throw err;
        name = first;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  throw new Error(`cannot read the shard config at ${revision}`);
}

function parseArgs(argv) {
  const args = { overhead: 0 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!value) throw new Error(`${key} needs a value`);
    if (key === "--run") args.run = value;
    else if (key === "--summary") args.summary = value;
    else if (key === "--revision") args.revision = value;
    else if (key === "--overhead") args.overhead = Number(value);
    else if (key === "--target") args.target = Number(value);
    else throw new Error(`unknown option ${key}`);
  }
  if (!args.run)
    throw new Error("usage: update-mutation-costs.mjs --run <run id> [--summary file]");
  if (!(args.overhead >= 0)) throw new Error("--overhead must be a number of minutes");
  return args;
}

async function main() {
  const clientDir = fileURLToPath(new URL("..", import.meta.url));
  const repoRoot = git(clientDir, "rev-parse", "--show-toplevel");
  const args = parseArgs(process.argv.slice(2));
  const run = gh(`repos/{owner}/{repo}/actions/runs/${args.run}`);
  const pages = listJobPages(args.run);
  const measured = shardMinutesFromJobs(pages);
  if (Object.keys(measured).length === 0) {
    throw new Error(`run ${args.run} has no successful mutation shard jobs`);
  }
  const minutes = Object.fromEntries(
    Object.entries(measured).map(([shard, m]) => [shard, Math.max(0.01, m - args.overhead)]),
  );

  const revision =
    args.revision ??
    git(repoRoot, "rev-list", "-1", `--before=${pinTime(pages, run.run_started_at)}`, "origin/dev");
  if (!revision) {
    throw new Error(
      "no dev commit before the run started; fetch more history (git fetch --deepen)",
    );
  }
  const shardFiles = await shardsAtRevision(repoRoot, revision);
  const unmeasured = Object.keys(shardFiles).filter((s) => !(s in minutes));
  if (unmeasured.length) {
    console.warn(`no measured minutes for ${unmeasured.length} shard(s): ${unmeasured.join(", ")}`);
  }

  const summaryWeights = args.summary
    ? weightsFromSummary(JSON.parse(readFileSync(args.summary, "utf8")))
    : undefined;
  const weight = (file) =>
    summaryWeights
      ? (summaryWeights[file] ?? 0)
      : nonBlankLines(git(repoRoot, "show", `${revision}:Client/${file}`));
  const files = spreadMinutes(minutes, shardFiles, weight);

  const out = join(clientDir, "tests/mutation/shard-costs.json");
  let previousTarget = DEFAULT_TARGET_MINUTES;
  try {
    previousTarget = JSON.parse(readFileSync(out, "utf8")).targetMinutes;
  } catch {
    // First run: no cost file yet.
  }
  writeFileSync(
    out,
    costFileText({
      source: { run: Number(args.run), revision, date: run.run_started_at.slice(0, 10) },
      targetMinutes: args.target ?? previousTarget,
      files,
    }),
  );
  const total = Object.values(files).reduce((a, b) => a + b, 0);
  console.log(
    `${Object.keys(files).length} files, ${round2(total)} minutes from ${Object.keys(minutes).length} shards at ${revision.slice(0, 10)} -> ${out}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
