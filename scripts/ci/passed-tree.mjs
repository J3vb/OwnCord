#!/usr/bin/env node
// What a push to dev still has to run when its files already passed on the
// pull request.
//
//   node scripts/ci/passed-tree.mjs --tree <id> --changed <file> --out <file>
//   node --test scripts/ci/passed-tree.test.mjs
//
// A squash merge onto an unmoved dev holds exactly the files the pull request
// was tested with (its checks run on the merge with dev). Every ready pull
// request into dev uploads its selection (scripts/ci-select.mjs) as an
// artifact named after the git tree it tested. When the pushed tree has one
// from a green run, this writes the opposite selection: what the pull request
// ran is off, what it left out is on. Together the two runs cover every
// capability on this tree.
//
// Two capabilities gate steps inside a job of another one: `livekitvendor` in
// Rust Unit Tests and `permissions` in Client Static Checks. When the pull
// request ran the job without those steps, neither run covers them; the push
// to main does, and nightly-test-depth.yml repeats their tests.
//
// Exit 0: the selection is written. Exit 1: nothing usable was found, for the
// printed reason, and the caller runs everything. It reads GITHUB_REPOSITORY
// and GH_TOKEN, and appends to GITHUB_STEP_SUMMARY when it is set.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CAPABILITIES, parseNameStatus } from "../ci-select.mjs";
import { CI_PATH, client } from "./ci-rerun.mjs";

const ARTIFACT_PREFIX = "ci-selection-";
/** The file inside the artifact; ci.yml's Change selection job writes it. */
export const SELECTION_FILE = "selection.txt";

export const artifactName = (tree) => `${ARTIFACT_PREFIX}${tree}`;

/**
 * Files that are part of a cache key in ci.yml. A pull request's caches are
 * out of reach for other pull requests, only dev's are shared, so a push that
 * changes one of these runs everything and saves the new caches. The workflow
 * files count because job ids and tool versions are in the keys too.
 */
const CACHE_KEY_FILES = [
  /^\.github\//,
  /^Server\/go\.(mod|sum)$/,
  /^Client\/package-lock\.json$/,
  /^Client\/src-tauri\/(.*\/)?(Cargo\.(toml|lock)|rust-toolchain(\.toml)?)$/,
  /^Client\/src-tauri\/\.cargo\//,
  /^Client\/src-tauri\/gen\/android\/(.*\/)?([^/]*\.gradle[^/]*|(gradle-wrapper|robolectric)\.properties)$/,
  /^Client\/tests\/e2e\/scripts\/install-livekit\.mjs$/,
];

export const cacheKeyFile = (paths) =>
  paths.find((p) => CACHE_KEY_FILES.some((re) => re.test(p))) ?? null;

/**
 * Turn a pull request's selection around. Returns null unless every capability
 * is there exactly once with a decided value: a guess here would skip a check.
 */
export function remaining(text) {
  const rows = text.trimEnd().split(/\r?\n/);
  const passed = new Map();
  for (const row of rows) {
    const m = /^([a-z]+)=(true|false)$/.exec(row);
    if (!m || passed.has(m[1])) return null;
    passed.set(m[1], m[2] === "true");
  }
  if (passed.size !== CAPABILITIES.length || !CAPABILITIES.every((c) => passed.has(c))) return null;
  const rest = Object.fromEntries(CAPABILITIES.map((c) => [c, !passed.get(c)]));
  // The server jobs run the changelog test too, so it has passed with them.
  if (passed.get("server")) rest.changelog = false;
  return rest;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Find a green CI run of a pull request from this repository that tested this
 * tree. Anyone can open a pull request from a fork and upload an artifact with
 * any name, so the run behind the artifact decides, not the artifact. A merge
 * can land seconds before its run is marked finished, hence the short wait.
 */
export async function findRun({ api, repo, tree, wait = sleep, tries = 6 }) {
  const list = await api.get(
    `/repos/${repo}/actions/artifacts?name=${artifactName(tree)}&per_page=20`,
  );
  const ids = (list?.artifacts ?? [])
    .filter((a) => a.name === artifactName(tree) && !a.expired && a.workflow_run?.id)
    .map((a) => a.workflow_run.id);
  for (const id of new Set(ids)) {
    for (let i = 0; i < tries; i++) {
      const run = await api.get(`/repos/${repo}/actions/runs/${id}`);
      if (
        run?.path !== CI_PATH ||
        run.event !== "pull_request" ||
        run.head_repository?.full_name !== repo
      )
        break;
      if (run.status === "completed") {
        if (run.conclusion === "success") return run;
        break;
      }
      if (i < tries - 1) await wait(10_000);
    }
  }
  return null;
}

function download(repo, runId, name) {
  const dir = mkdtempSync(join(tmpdir(), "ci-selection-"));
  execFileSync("gh", ["run", "download", String(runId), "-R", repo, "-n", name, "-D", dir], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return readFileSync(join(dir, SELECTION_FILE), "utf8");
}

/** Returns `{ selection, run }`, or `{ why }` when everything has to run. */
export async function decide({ api, repo, tree, paths, fetchSelection = download, wait }) {
  if (!/^[0-9a-f]{40}$/.test(tree ?? "")) return { why: `"${tree}" is not a git tree id` };
  if (paths.length === 0) return { why: "the push has no readable list of changed files" };
  const key = cacheKeyFile(paths);
  if (key) return { why: `${key} is part of a cache key, so dev has to save new caches` };
  const run = await findRun({ api, repo, tree, wait });
  if (!run) return { why: `no green pull request run tested tree ${tree}` };
  const selection = remaining(fetchSelection(repo, run.id, artifactName(tree)));
  if (!selection) return { why: `the selection of run ${run.id} is not complete` };
  return { selection, run };
}

export function renderSummary({ selection, run }) {
  const pick = (on) => CAPABILITIES.filter((c) => selection[c] === on).join(", ") || "nothing";
  return [
    `These files already passed on the pull request, in [run ${run.id}](${run.html_url}).`,
    "",
    `- Passed there, not run again: ${pick(false)}`,
    `- Left out there, run now: ${pick(true)}`,
    "",
  ].join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const value = (name) => {
    const i = argv.indexOf(name);
    if (i < 0 || i + 1 >= argv.length) throw new Error(`${name} is missing`);
    return argv[i + 1];
  };
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY is not set");
  const out = value("--out");
  const result = await decide({
    api: client({ token: process.env.GH_TOKEN ?? "" }),
    repo,
    tree: value("--tree"),
    paths: parseNameStatus(readFileSync(value("--changed"), "utf8")),
  });
  if (result.why) throw new Error(result.why);
  appendFileSync(out, CAPABILITIES.map((c) => `${c}=${result.selection[c]}\n`).join(""));
  const summary = renderSummary(result);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.log(`Every check runs: ${err.message}`);
    process.exitCode = 1;
  });
}
