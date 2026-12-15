#!/usr/bin/env node
// Bundle budget gate for the client (B7-7). Reads the Vite manifest emitted by
// `npm run build:budget` (dist-budget/, NOT the shipped dist/ — the manifest
// must not leak into beforeBuildCommand's output) and checks two things:
//
// - Ceilings: every gzip size stays under its number in bundle-budgets.json.
//   The ceilings carry real headroom and are reviewed monthly; they are a
//   backstop against slow creep, not a number each pull request raises.
// - Growth (pull requests into dev): each budgeted line is compared with the
//   same line built from the PR's base, and growing one by more than
//   `growth.limit` fails unless the PR carries the raise-baseline label. Only
//   the PR's own growth counts, so merging dev into a branch cannot fail it.
//
// From Client/:
//   npm run build:budget && node scripts/bundle-budget.mjs
//       ceilings, then the growth against origin/dev as a warn-only note
//   node scripts/bundle-budget.mjs --ceilings-only     (push to dev or main)
//   node scripts/bundle-budget.mjs --pr --base HEAD^1  (a pull request into dev)
//
// The base is built from a temporary git worktree of the base commit, in the
// same job and with the same toolchain as the head, so its sizes can be neither
// stale nor from another machine. Its node_modules is a link to this one when
// the lockfiles match; otherwise --pr runs `npm ci` there and a local run skips
// the note.
//
// In --pr mode the labels are read from the REST API when the check runs
// (PR_NUMBER, GITHUB_TOKEN, GITHUB_REPOSITORY), so adding the label and
// re-running the failed job is enough. They are read only when a line is over
// the growth limit.
//
// Fails closed like coverage-floor.sh: a missing or unparseable manifest, or a
// budget naming a chunk the manifest does not contain, is exit 2 — a gate that
// passes over an empty set of chunks is not a gate. Exit 1 is a ceiling, lazy
// or unlabelled growth failure.
//
// gzip method: Node zlib.gzipSync level 9 (owner decision 2026-09-20). The
// earlier decision 10 named `gzip -9`; this keeps the level and format but pins
// the implementation, so the number is identical on every OS with no external
// binary to probe for. The CLI figures for the same build are recorded once in
// docs/archive/plans/b7-0-client-baseline-2026-09-19.md as a bridge to the B7-0 record.
//
// Startup budget: the JS of the entry's STATIC CLOSURE — the index.html entry
// file plus everything reachable through its `imports` — not a fixed file list.
// A list cannot see a new eagerly-imported chunk, which is the one thing a
// startup budget exists to catch.
//
// CSS is deliberately NOT part of this number (D5, 2026-09-28). With
// `cssCodeSplit: false` every stylesheet merged into one file linked from the
// entry, so a UI PR that only added a rule to app.css moved the startup budget
// and it was raised almost daily. PERF-07 is scoped to the JS chain; every
// emitted stylesheet is budgeted separately on the `css-total` line, which
// still ratchets CSS growth without touching the startup JS figure.
//
// The pure helpers below are exported so a unit test can drive them with a
// fixture manifest; importing this module must not touch the filesystem.

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { command, mdCell, oneLine, RAISE_LABEL } from "../../scripts/checks/workflow-output.mjs";

const DIST = "dist-budget";
const MANIFEST_PATH = `${DIST}/.vite/manifest.json`;

/** The JS files statically reachable from the entry, by manifest key. Throws
 *  on an import edge that has no manifest node — a manifest budget cannot ride
 *  on a graph it cannot resolve. */
export function startupClosureFiles(manifest) {
  const entry = manifest["index.html"];
  if (!entry?.file) throw new Error("manifest has no index.html entry");
  const files = new Set([entry.file]);
  const visited = new Set();
  const walk = (key) => {
    if (visited.has(key)) return;
    visited.add(key);
    const node = manifest[key];
    if (!node) return;
    for (const imp of node.imports ?? []) {
      if (!manifest[imp]) throw new Error(`manifest import '${imp}' of '${key}' has no node`);
      files.add(manifest[imp].file);
      walk(imp);
    }
  };
  walk("index.html");
  return files;
}

/** Every emitted stylesheet, deduplicated by file: a manifest node's `css`
 *  array plus a standalone `.css` manifest entry (the old single bundle). */
export function allCssFiles(manifest) {
  const files = new Set();
  for (const node of Object.values(manifest)) {
    for (const c of node.css ?? []) files.add(c);
    if (node.file?.endsWith(".css")) files.add(node.file);
  }
  return files;
}

/** Longest a `note` may be. Notes say what a budget covers; why a budget moved
 *  goes in the commit and PR that move it (bundle-budget-history.md has the
 *  reasoning from before 2026-10-17). Every lane appending to one note made
 *  bundle-budgets.json conflict on nearly every pair of client PRs. */
export const MAX_NOTE_LENGTH = 300;

/** The base64 encoding of the WASM magic bytes `\0asm`. */
export const WASM_MARKER = "AGFzbQ";

/** Problems with the shape of bundle-budgets.json, as messages; empty when it
 *  is well formed. Every text field is capped and unknown keys are refused, so
 *  history appended to any of them (or to a new sibling key) fails here, and so
 *  does anything appended to the WASM marker, which would make that check search
 *  for text no chunk contains. */
export function validateBudgets(budgets) {
  const problems = [];
  if (budgets === null || typeof budgets !== "object") {
    return ["bundle-budgets.json must be an object"];
  }
  const text = (label, value) => {
    if (value === undefined) return;
    if (typeof value !== "string") {
      problems.push(`${label} must be a string`);
    } else if (value.length > MAX_NOTE_LENGTH) {
      problems.push(
        `${label} is ${value.length} characters (max ${MAX_NOTE_LENGTH}); ` +
          "put the reason for a raise in the commit and PR, not this file",
      );
    }
  };
  const keys = (label, obj, allowed) => {
    for (const key of Object.keys(obj ?? {})) {
      if (!allowed.includes(key)) problems.push(`${label}: unknown key '${key}'`);
    }
  };
  const entry = (label, spec, allowed) => {
    if (spec === null || typeof spec !== "object") {
      problems.push(`${label} must be an object`);
      return;
    }
    keys(label, spec, allowed);
    if (!Number.isInteger(spec.budget) || spec.budget <= 0) {
      problems.push(`${label}: budget must be a positive integer`);
    }
    if (spec.lazy !== undefined && typeof spec.lazy !== "boolean") {
      problems.push(`${label}: lazy must be true or false`);
    }
    text(`${label}.note`, spec.note);
  };
  keys("bundle-budgets.json", budgets, [
    "method",
    "ratchet",
    "history",
    "startup",
    "chunks",
    "forbidEmbeddedWasm",
    "css",
    "growth",
  ]);
  for (const key of ["method", "ratchet", "history"]) text(key, budgets[key]);
  entry("startup", budgets.startup, ["budget", "note"]);
  entry("css", budgets.css, ["budget", "note"]);
  for (const [name, spec] of Object.entries(budgets.chunks ?? {})) {
    entry(`chunks.${name}`, spec, ["budget", "lazy", "note"]);
  }
  if (budgets.growth === null || typeof budgets.growth !== "object") {
    problems.push("growth must be an object");
  } else {
    keys("growth", budgets.growth, ["limit", "note"]);
    if (!Number.isInteger(budgets.growth.limit) || budgets.growth.limit <= 0) {
      problems.push("growth: limit must be a positive integer");
    }
    text("growth.note", budgets.growth.note);
  }
  keys("forbidEmbeddedWasm", budgets.forbidEmbeddedWasm, ["marker", "note"]);
  if (budgets.forbidEmbeddedWasm?.marker !== WASM_MARKER) {
    problems.push(`forbidEmbeddedWasm.marker must be exactly '${WASM_MARKER}'`);
  }
  text("forbidEmbeddedWasm.note", budgets.forbidEmbeddedWasm?.note);
  return problems;
}

/** The budgeted lines, in report order: the startup closure, the CSS total,
 *  then each chunk named in bundle-budgets.json. */
export const lineLabels = (budgets) => [
  "startup-closure",
  "css-total",
  ...Object.keys(budgets.chunks ?? {}),
];

/** The ceiling bundle-budgets.json sets for one line. */
export function ceilingOf(budgets, label) {
  if (label === "startup-closure") return budgets.startup.budget;
  if (label === "css-total") return budgets.css.budget;
  return budgets.chunks[label].budget;
}

/**
 * The gzip size of every budgeted line of one build: label -> { size, detail,
 * eager }, or null for a chunk the manifest does not contain. `eager` says the
 * chunk's file is in the startup closure. `gz(file)` is the gzip size of an
 * emitted file. Throws when the import graph cannot be resolved.
 */
export function measure(manifest, budgets, gz) {
  const closure = startupClosureFiles(manifest);
  const cssFiles = allCssFiles(manifest);
  const sum = (files) => [...files].reduce((total, f) => total + gz(f), 0);
  const lines = new Map();
  lines.set("startup-closure", {
    size: sum(closure),
    detail: ` over ${closure.size} files`,
    eager: true,
  });
  lines.set("css-total", {
    size: sum(cssFiles),
    detail: ` over ${cssFiles.size} files`,
    eager: true,
  });
  const byName = new Map();
  for (const node of Object.values(manifest)) {
    if (node.name && node.file) byName.set(node.name, node);
  }
  for (const name of Object.keys(budgets.chunks ?? {})) {
    const node = byName.get(name);
    if (!node) {
      lines.set(name, null);
      continue;
    }
    let size = gz(node.file);
    let detail = "";
    if (node.css) {
      const css = sum(node.css);
      size += css;
      detail = ` (incl. css ${css} B)`;
    }
    lines.set(name, { size, detail, eager: closure.has(node.file) });
  }
  return lines;
}

/**
 * Judge the head build against the ceilings and, when `base` is given, the
 * growth limit. Pure, for the test. Returns
 *   { rows, missing, lazyFailures, ceilingFailures, overAtBase, growth }
 * where `growth` lists the lines over the limit as
 *   { label, base, head, growth, why: "grew" | "new" | "eager" }.
 *
 * Rules with a base:
 * - a line grows by head - base; over `limit` needs the label;
 * - a chunk absent from the base build (new, or renamed) counts its whole size;
 * - a chunk outside the startup closure at the base and inside it now needs the
 *   label whatever its size (the startup line shows the bytes too);
 * - over a ceiling fails, label or not, when the PR grew that line; a line the
 *   base already had over its ceiling and the PR did not grow is only reported,
 *   so merging dev cannot fail a PR on dev's own size.
 * A chunk dropped from the budgets is not judged here; removing its budget is a
 * loosened baseline for the label check.
 */
export function judge({ budgets, head, base = null }) {
  const limit = budgets.growth.limit;
  const out = {
    rows: [],
    missing: [],
    lazyFailures: [],
    ceilingFailures: [],
    overAtBase: [],
    growth: [],
  };
  for (const label of lineLabels(budgets)) {
    const h = head.get(label);
    if (!h) {
      out.missing.push(label);
      continue;
    }
    const ceiling = ceilingOf(budgets, label);
    const lazy = budgets.chunks?.[label]?.lazy === true;
    if (lazy && h.eager) out.lazyFailures.push(label);
    const b = base ? (base.get(label) ?? null) : undefined;
    const grew = b === undefined || b === null || h.size > b.size;
    const over = h.size > ceiling;
    if (over && grew) out.ceilingFailures.push(label);
    else if (over) out.overAtBase.push(label);
    out.rows.push({ label, size: h.size, ceiling, detail: h.detail, lazy, base: b });
    if (b === undefined) continue;
    if (b === null) {
      if (h.size > limit)
        out.growth.push({ label, base: null, head: h.size, growth: h.size, why: "new" });
    } else if (!b.eager && h.eager) {
      out.growth.push({ label, base: b.size, head: h.size, growth: h.size - b.size, why: "eager" });
    } else if (h.size - b.size > limit) {
      out.growth.push({ label, base: b.size, head: h.size, growth: h.size - b.size, why: "grew" });
    }
  }
  return out;
}

const signed = (n) => (n >= 0 ? `+${n}` : String(n));

/** One sentence for a line over the growth limit: chunk, base size, PR size,
 *  growth and limit. */
export function growthMessage(item, limit) {
  if (item.why === "new") {
    return oneLine(
      `${item.label}: not in the base build (a new or renamed chunk), ${item.head} B on this pull request, ` +
        `so ${signed(item.growth)} B counts as growth; the limit is +${limit} B per chunk`,
    );
  }
  if (item.why === "eager") {
    return oneLine(
      `${item.label}: lazy at the base, loaded at startup on this pull request ` +
        `(${item.base} B at the base, ${item.head} B on this pull request, ${signed(item.growth)} B)`,
    );
  }
  return oneLine(
    `${item.label}: ${item.base} B at the base, ${item.head} B on this pull request, ` +
      `${signed(item.growth)} B; the limit is +${limit} B per chunk`,
  );
}

/**
 * What to print, the step summary and the exit code. `mode` is "ceilings"
 * (no base), "local" (growth is a warning) or "pr" (growth needs the label).
 * Pure, for the test.
 */
export function report(judged, { mode, limit, labelled = false }) {
  const lines = [];
  const summary = [];
  const pr = mode === "pr";
  if (judged.missing.length) {
    for (const name of judged.missing) {
      const msg = `chunk '${name}' not in manifest — renamed?`;
      lines.push(
        pr ? command("error", { title: "Bundle budgets" }, msg) : `bundle-budget: ${oneLine(msg)}`,
      );
    }
    return { lines, summary, code: 2 };
  }
  let code = 0;
  const fail = (title, msg) => {
    code = 1;
    lines.push(pr ? command("error", { title }, msg) : `bundle-budget: FAIL ${oneLine(msg)}`);
  };
  for (const r of judged.rows) {
    const verdict = judged.ceilingFailures.includes(r.label) ? "FAIL" : "ok";
    let extra = r.detail;
    if (r.lazy && !judged.lazyFailures.includes(r.label)) extra += " [lazy]";
    if (r.base) extra += ` growth ${signed(r.size - r.base.size)} B`;
    else if (r.base === null) extra += " (not in the base build)";
    lines.push(
      oneLine(`bundle-budget: ${verdict} ${r.label} ${r.size} B (ceiling ${r.ceiling} B)${extra}`),
    );
  }
  for (const label of judged.lazyFailures) {
    fail("Bundle budgets", `${label} must be lazy (statically reachable from the entry)`);
  }
  for (const label of judged.ceilingFailures) {
    const r = judged.rows.find((x) => x.label === label);
    fail(
      "Bundle ceiling",
      `${label} is ${r.size} B, over its ceiling of ${r.ceiling} B. The label ${RAISE_LABEL} does not ` +
        "lift a ceiling: shrink the chunk, or raise its budget in bundle-budgets.json in a labelled PR that says why.",
    );
  }
  for (const label of judged.overAtBase) {
    const r = judged.rows.find((x) => x.label === label);
    const msg =
      `${label} is ${r.size} B, over its ceiling of ${r.ceiling} B already at the base; ` +
      "this pull request does not grow it, so it passes. The ceiling needs its review.";
    lines.push(
      pr
        ? command("warning", { title: "Bundle ceiling" }, msg)
        : `bundle-budget: warn ${oneLine(msg)}`,
    );
  }
  const items = judged.growth;
  if (mode === "local" && items.length) {
    lines.push(
      `bundle-budget: warn ${items.length} chunk(s) grow past the growth limit against the base:`,
    );
    for (const item of items) lines.push(`  ${growthMessage(item, limit)}`);
    lines.push(
      `bundle-budget: warn the pull request will need the label ${RAISE_LABEL}, and its description must say why.`,
    );
  }
  if (pr && items.length) {
    const title = labelled ? `Bundle growth (label ${RAISE_LABEL})` : "Bundle growth";
    for (const item of items) {
      lines.push(command(labelled ? "notice" : "error", { title }, growthMessage(item, limit)));
    }
    if (labelled) {
      lines.push(
        `bundle-budget: ${items.length} chunk(s) grow past the growth limit; the label ${RAISE_LABEL} is set, so this passes.`,
      );
    } else {
      code = 1;
      lines.push(
        `bundle-budget: ${items.length} chunk(s) grow past the growth limit of +${limit} B. ` +
          `If the growth is intended, add the label ${RAISE_LABEL} to the pull request, say why in its ` +
          "description, and re-run this job; no new push is needed.",
      );
    }
    summary.push(
      "### Bundle growth past the limit",
      "",
      labelled
        ? `The label \`${RAISE_LABEL}\` is set; the PR description should say why each chunk grows.`
        : `The label \`${RAISE_LABEL}\` is not set, so this check fails. Add it if the growth is intended, then re-run the job.`,
      "",
      `| Chunk | Base (B) | This PR (B) | Growth (B) | Limit (B) |`,
      "| --- | --- | --- | --- | --- |",
      ...items.map(
        (i) =>
          `| ${[
            i.label + (i.why === "eager" ? " (now loaded at startup)" : ""),
            i.base ?? "not built",
            i.head,
            signed(i.growth),
            `+${limit}`,
          ]
            .map(mdCell)
            .join(" | ")} |`,
      ),
      "",
    );
  }
  if (code === 0) lines.push("bundle-budget: all budgets ok");
  return { lines, summary, code };
}

/** The label names of a pull request, from the REST API. */
export async function fetchLabels(env, fetchImpl = fetch) {
  const { PR_NUMBER, GITHUB_TOKEN, GITHUB_REPOSITORY } = env;
  if (!/^\d+$/.test(PR_NUMBER ?? "") || !GITHUB_TOKEN || !GITHUB_REPOSITORY) {
    throw new Error("PR_NUMBER, GITHUB_TOKEN and GITHUB_REPOSITORY must be set to read the labels");
  }
  const api = env.GITHUB_API_URL || "https://api.github.com";
  const res = await fetchImpl(`${api}/repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${GITHUB_TOKEN}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`reading the pull request's labels answered HTTP ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body.labels)) throw new Error("the pull request reply has no labels list");
  return body.labels.map((l) => l.name);
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const run = (cmd, args, cwd) =>
  spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32" && cmd === "npm",
  });

function gzOf(dist) {
  return (file) => gzipSync(readFileSync(`${dist}/${file}`), { level: 9 }).length;
}

/**
 * Build `ref` in a temporary worktree and measure it with the head's budget
 * list. Returns { lines } or { skipped: reason }; throws on a setup error.
 * `install` allows `npm ci` when the base lockfile differs.
 */
function measureBase(ref, budgets, { install }) {
  const top = run("git", ["rev-parse", "--show-toplevel"], ".");
  if (top.status !== 0) throw new Error("not in a git checkout");
  const root = top.stdout.trim();
  const sha = run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], root);
  if (sha.status !== 0) return { skipped: `base ${ref} not found` };
  const dir = mkdtempSync(join(tmpdir(), "bundle-base-"));
  const tree = join(dir, "tree");
  const link = join(tree, "Client", "node_modules");
  try {
    const add = run(
      "git",
      ["worktree", "add", "--detach", "--quiet", tree, sha.stdout.trim()],
      root,
    );
    if (add.status !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim()}`);
    const lock = (r) => readFileSync(join(r, "Client", "package-lock.json"), "utf8");
    if (lock(root) === lock(tree)) {
      symlinkSync(
        realpathSync(join(root, "Client", "node_modules")),
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
    } else if (install) {
      const ci = run("npm", ["ci", "--no-audit", "--no-fund"], join(tree, "Client"));
      if (ci.status !== 0)
        throw new Error(`npm ci in the base tree failed:\n${ci.stdout}${ci.stderr}`);
    } else {
      return { skipped: "the base has a different package-lock.json" };
    }
    const build = run("npm", ["run", "build:budget"], join(tree, "Client"));
    if (build.status !== 0) {
      throw new Error(`the base tree does not build:\n${build.stdout}${build.stderr}`);
    }
    const dist = join(tree, "Client", DIST);
    const manifest = JSON.parse(readFileSync(join(dist, ".vite", "manifest.json"), "utf8"));
    return { lines: measure(manifest, budgets, gzOf(dist)) };
  } finally {
    if (existsSync(link)) {
      try {
        unlinkSync(link);
      } catch {
        // an installed node_modules is a directory; worktree remove deletes it
      }
    }
    run("git", ["worktree", "remove", "--force", tree], root);
    rmSync(dir, { recursive: true, force: true });
    run("git", ["worktree", "prune"], root);
  }
}

function parseArgs(argv) {
  const opts = { pr: false, base: null, ceilingsOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pr") opts.pr = true;
    else if (argv[i] === "--ceilings-only") opts.ceilingsOnly = true;
    else if (argv[i] === "--base" && argv[i + 1]) opts.base = argv[++i];
    else return null;
  }
  if (opts.pr && (!opts.base || opts.ceilingsOnly)) return null;
  return opts;
}

/** The merge base with origin/dev, for the local warn-only note. */
function localBase() {
  const mb = run("git", ["merge-base", "origin/dev", "HEAD"], ".");
  return mb.status === 0 ? mb.stdout.trim() : null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error("usage: bundle-budget.mjs [--ceilings-only | --pr --base <ref> | --base <ref>]");
    return 2;
  }
  const budgets = JSON.parse(
    readFileSync(new URL("../bundle-budgets.json", import.meta.url), "utf8"),
  );
  const problems = validateBudgets(budgets);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`bundle-budget: ${problem}`);
    return 2;
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  } catch (err) {
    console.error(`bundle-budget: cannot read ${MANIFEST_PATH}: ${err.message}`);
    console.error("bundle-budget: run 'npm run build:budget' first");
    return 2;
  }

  let head;
  try {
    head = measure(manifest, budgets, gzOf(DIST));
  } catch (err) {
    console.error(`bundle-budget: ${err.message}`);
    return 2;
  }

  // A local run outside CI notes the growth against origin/dev when that is
  // cheap (a link to node_modules and one more ~1 s build); CI on a push has no
  // pull request to judge, so it passes --ceilings-only.
  let base = null;
  let mode = "ceilings";
  const baseRef = opts.ceilingsOnly ? null : (opts.base ?? (process.env.CI ? null : localBase()));
  if (baseRef) {
    try {
      const got = measureBase(baseRef, budgets, { install: opts.pr });
      if (got.skipped) {
        if (opts.pr) {
          console.error(`bundle-budget: cannot build the base: ${got.skipped}`);
          return 2;
        }
        console.log(`bundle-budget: growth note skipped: ${got.skipped}`);
      } else {
        base = got.lines;
        mode = opts.pr ? "pr" : "local";
      }
    } catch (err) {
      if (opts.pr) {
        console.error(`bundle-budget: ${err.message}`);
        return 2;
      }
      console.log(`bundle-budget: growth note skipped: ${oneLine(err.message)}`);
    }
  }

  const judged = judge({ budgets, head, base });
  let labelled = false;
  if (mode === "pr" && judged.growth.length) {
    try {
      labelled = (await fetchLabels(process.env)).includes(RAISE_LABEL);
    } catch (err) {
      console.error(`bundle-budget: ${err.message}; re-run the job`);
      return 2;
    }
  }
  const out = report(judged, { mode, limit: budgets.growth.limit, labelled });
  // No emitted JS chunk may embed WASM, in any mode.
  const marker = budgets.forbidEmbeddedWasm.marker;
  const wasm = findEmbeddedWasm(DIST, marker);
  for (const l of out.lines) {
    if (!(wasm.length && l === "bundle-budget: all budgets ok")) console.log(l);
  }
  for (const file of wasm) {
    console.error(`bundle-budget: FAIL ${file} embeds the WASM marker '${marker}'`);
  }
  const code = wasm.length ? Math.max(out.code, 1) : out.code;
  if (out.summary.length && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.summary.join("\n")}\n`);
  }
  return code;
}

/** Every emitted .js file under `dir` (relative paths) that contains `marker`.
 *  Walks the directory, not the manifest: worklets and workers copied from
 *  public/ never appear in it. */
export function findEmbeddedWasm(dir, marker) {
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(".js") && readFileSync(`${dir}/${f}`, "utf8").includes(marker))
    .sort();
}

if (process.argv[1] === import.meta.filename) {
  process.exitCode = await main();
}
