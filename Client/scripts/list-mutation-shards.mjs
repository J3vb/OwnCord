#!/usr/bin/env node
// Prints the shard names from tests/mutation/stryker.shard.config.mjs as
// GitHub Actions output lines (names=["livekit-1",...] and full=true|false).
// The nightly workflow builds its mutation matrix from it, so the config alone
// decides how many shards run.
//
// full=false tells the workflow to skip the full-surface score, which needs
// every shard's report, and the release gate only counts runs where that job
// ran. So every run that does not run all shards must print full=false.
//
// Manual dispatch (anything but a schedule): MUTATION_SHARDS (the `shards`
// input) is a comma-separated list of shard names, empty meaning all.
//
// Scheduled run (GITHUB_EVENT_NAME=schedule), decided by planNight():
//   - On the FULL_NIGHTS weekdays (UTC, of the run) every shard runs, full=true.
//   - Other nights run a partial matrix, full=false: the shards holding a file
//     changed since the start (21:00 UTC) of the most recent full night, plus
//     one rotating shard (day number modulo shard count) so every shard is
//     re-run over time. The base is the last commit of the checked-out history
//     before that moment; `git diff --name-only <base> HEAD` gives the files.
//   - A changed source file selects its shard. A changed test selects the
//     shards of the mutated files it exercises: src/**/X.test.ts names
//     src/**/X.ts; a test under tests/ (or a colocated one naming nothing)
//     counts the mutated files its import specifiers resolve to, relative or
//     through the tsconfig "paths" aliases. Only direct imports are followed.
//   - A change to something every shard depends on (GLOBAL_PATHS) runs the
//     full set. So does a history that cannot be fetched or has no base: the
//     reason goes to stderr, never a silently smaller matrix.
// The workflow YAML on main is what the schedule runs, so all of this lives
// here, in the script at the pinned dev revision. OC_NIGHT_DATE (an ISO time)
// replaces the clock, for trying a night by hand.
//
//   node --test scripts/list-mutation-shards.test.mjs
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Weekdays (UTC, Sunday = 0) on which the scheduled run covers every shard.
export const FULL_NIGHTS = [0, 3];
// The full night starts at 21:00 UTC (the cron fires at 21:17).
const NIGHT_START_HOUR = 21;
const DAY_MS = 86_400_000;
// How much history to fetch before the base moment, so a quiet stretch on dev
// still has a commit before it.
const HISTORY_DAYS = 7;
// A scheduled run that starts late, after midnight UTC, still belongs to the
// night it was queued for (runs from 07:00 UTC on skip the matrix anyway).
const LATE_START_HOURS = 9;

// Paths (relative to Client/) every shard depends on: a change runs the full set.
export const GLOBAL_PATHS = [
  /^package-lock\.json$/,
  /^stryker\.config\.mjs$/,
  /^tsconfig\.json$/,
  /^vitest[^/]*\.config\.[^/]+$/,
  /^tests\/mutation\//,
  /^tests\/helpers\//,
  /^tests\/setup[^/]*\.[^/]+$/,
];

// selectShards returns the configured names to run, in config order, and
// whether that is all of them. An empty request means all; an unknown name
// throws rather than running a smaller matrix than was asked for.
export function selectShards(names, requested = "") {
  const wanted = [
    ...new Set(
      requested
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
  if (wanted.length === 0) return { names, full: true };
  const unknown = wanted.filter((n) => !names.includes(n));
  if (unknown.length) throw new Error(`unknown mutation shard(s): ${unknown.join(", ")}`);
  const selected = names.filter((n) => wanted.includes(n));
  return { names: selected, full: selected.length === names.length };
}

export function isGlobalChange(file) {
  return GLOBAL_PATHS.some((re) => re.test(file));
}

// nightOf maps a run's start time to the night it belongs to: 21:17 stays on
// its own date, 03:00 the next morning counts as the night before.
export function nightOf(start) {
  return new Date(start.getTime() - LATE_START_HOURS * 3_600_000);
}

export function isFullNight(now) {
  return FULL_NIGHTS.includes(now.getUTCDay());
}

// The start of the most recent full night before today's run (UTC).
export function lastFullNightStart(now) {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let back = 1; back <= 7; back++) {
    const d = new Date(day - back * DAY_MS);
    if (isFullNight(d)) return new Date(d.getTime() + NIGHT_START_HOUR * 3_600_000);
  }
  throw new Error("FULL_NIGHTS holds no weekday");
}

// aliasesFrom reads the tsconfig "paths" ("@lib/*": ["./src/lib/*"]) into
// [prefix, target] pairs, e.g. ["@lib/", "src/lib/"].
export function aliasesFrom(tsconfigText) {
  const paths = JSON.parse(tsconfigText.replace(/^\s*\/\/.*$/gm, "")).compilerOptions?.paths ?? {};
  return Object.entries(paths).flatMap(([key, targets]) =>
    key.endsWith("/*") && targets[0]?.endsWith("/*")
      ? [[key.slice(0, -1), posix.normalize(targets[0].slice(0, -1))]]
      : [],
  );
}

const IMPORT_RE = /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*|vi\.\w+\s*\(\s*)["']([^"']+)["']/g;

// importedFiles returns the files of `known` that a test's import specifiers
// (import/from, dynamic import, require, vi.mock and friends) resolve to.
export function importedFiles(testFile, source, aliases, known) {
  const found = new Set();
  for (const [, spec] of source.matchAll(IMPORT_RE)) {
    let base;
    if (spec.startsWith(".")) base = posix.join(posix.dirname(testFile), spec);
    else {
      const alias = aliases.find(([prefix]) => spec.startsWith(prefix));
      if (!alias) continue;
      base = posix.join(alias[1], spec.slice(alias[0].length));
    }
    for (const c of [base, base.replace(/\.[jt]s$/, ".ts"), `${base}.ts`, `${base}/index.ts`]) {
      if (known.has(c)) found.add(c);
    }
  }
  return [...found];
}

function rotating(now, names) {
  return names[Math.floor(now.getTime() / DAY_MS) % names.length];
}

// planNight decides one run. Pure: git and the file system reach it through
// `changed` (Client-relative paths changed since `base`, or null when the
// history was unavailable, with `problem` saying why), `shardOf` (Map of mutated
// file to shard name) and `importsOf(testFile)` (mutated files a test imports).
export function planNight({
  now,
  event,
  requested = "",
  names,
  shardOf = new Map(),
  changed = null,
  base = "",
  problem = "",
  importsOf = () => [],
}) {
  if (event !== "schedule") return { ...selectShards(names, requested), note: "dispatch" };
  if (isFullNight(now)) return { names, full: true, note: "full night" };
  const full = (why) => ({ names, full: true, note: `full run, ${why}` });
  if (!changed) return full(problem || "no change list");
  const global = changed.find(isGlobalChange);
  if (global) return full(`${global} changed`);
  const hit = new Set();
  for (const file of changed) {
    const colocated = /^(src\/.*)\.test\.ts$/.exec(file)?.[1];
    let files = [];
    if (shardOf.has(file)) files = [file];
    else if (colocated && shardOf.has(`${colocated}.ts`)) files = [`${colocated}.ts`];
    else if (/\.test\.ts$/.test(file)) files = importsOf(file);
    for (const f of files) hit.add(shardOf.get(f));
  }
  const mapped = hit.size;
  hit.add(rotating(now, names));
  const picked = names.filter((n) => hit.has(n));
  return {
    names: picked,
    full: picked.length === names.length,
    note: `partial, ${mapped} changed shard(s) plus one rotating, base ${base}`,
  };
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// scheduleHistory fetches the history before the last full night and lists the
// files changed since. It returns { changed, base } or { problem }.
export function scheduleHistory(now, clientDir) {
  try {
    const cutoff = lastFullNightStart(now);
    const stamp = (d) =>
      d
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, " +0000");
    const head = git(["rev-parse", "HEAD"], clientDir).trim();
    const since = new Date(cutoff.getTime() - HISTORY_DAYS * DAY_MS);
    const shallow = `--shallow-since=${stamp(since)}`;
    try {
      git(["fetch", "--quiet", shallow, "origin", head], clientDir);
    } catch {
      // A server that refuses a fetch by commit id still serves dev, which
      // holds the pinned commit's history.
      git(["fetch", "--quiet", shallow, "origin", "refs/heads/dev"], clientDir);
    }
    const base = git(
      ["rev-list", "-1", "--first-parent", `--before=${stamp(cutoff)}`, head],
      clientDir,
    ).trim();
    if (!base) return { problem: `no commit before ${stamp(cutoff)} in the fetched history` };
    const out = git(["diff", "--name-only", "--relative", "-z", base, head], clientDir);
    return { base, changed: out.split("\0").filter(Boolean) };
  } catch (err) {
    return {
      problem: `history unavailable (${
        String(err.stderr || err.message)
          .trim()
          .split("\n")[0]
      })`,
    };
  }
}

function report(text) {
  console.error(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

async function main() {
  const clientDir = new URL("..", import.meta.url).pathname;
  process.env.STRYKER_SHARD ||= "livekit-1"; // satisfy the config's own validation on import
  const { shards } = await import(join(clientDir, "tests/mutation/stryker.shard.config.mjs"));
  const all = Object.keys(shards);
  if (all.length === 0) {
    console.error("the shard config lists no shards");
    process.exit(1);
  }
  const start = process.env.OC_NIGHT_DATE ? new Date(process.env.OC_NIGHT_DATE) : new Date();
  const now = nightOf(start);
  if (Number.isNaN(now.getTime())) {
    console.error(`OC_NIGHT_DATE is not a date: ${process.env.OC_NIGHT_DATE}`);
    process.exit(1);
  }
  const event = process.env.GITHUB_EVENT_NAME ?? "";
  const shardOf = new Map(all.flatMap((name) => shards[name].map((file) => [file, name])));
  const known = new Set(shardOf.keys());
  const aliases = aliasesFrom(readFileSync(join(clientDir, "tsconfig.json"), "utf8"));
  const importsOf = (file) => {
    try {
      return importedFiles(file, readFileSync(join(clientDir, file), "utf8"), aliases, known);
    } catch {
      return []; // a deleted test names nothing to re-run
    }
  };
  const history = event === "schedule" && !isFullNight(now) ? scheduleHistory(now, clientDir) : {};
  let picked;
  try {
    picked = planNight({
      now,
      event,
      requested: process.env.MUTATION_SHARDS ?? "",
      names: all,
      shardOf,
      importsOf,
      ...history,
    });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (event === "schedule") {
    report(
      `Mutation matrix: ${picked.note}; ${picked.names.length} of ${all.length} shards, full=${picked.full}.`,
    );
  }
  process.stdout.write(`names=${JSON.stringify(picked.names)}\nfull=${picked.full}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
