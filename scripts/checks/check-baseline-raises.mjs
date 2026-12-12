#!/usr/bin/env node
// List every baseline a change loosens: a budget or cap that went up, a floor
// that went down, an allow or ignore list that grew. The baselines and which
// way each one loosens are in scripts/checks/baseline-inventory.mjs.
//
//   node scripts/checks/check-baseline-raises.mjs              # local: print, exit 0
//   node scripts/checks/check-baseline-raises.mjs --pr --base <ref>
//   node --test scripts/checks/check-baseline-raises.test.mjs
//
// --pr is the pull request rule (.github/workflows/baseline-label.yml): a
// loosened baseline fails unless PR_LABELS (a JSON array of label names) holds
// the label raise-baseline. With the label it passes and still lists every
// raise, as notices and in the step summary, so the raise stays visible.
// Tightening never needs the label.
//
// The head side is the working tree, so a local run sees uncommitted edits;
// the base side is `git show <base>:<path>`. Without --base the base is the
// merge base with origin/dev (origin/$GITHUB_BASE_REF in a pull request).
// Exit 0 nothing to block, 1 a loosened baseline without the label, 2 setup error.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVENTORY } from "./baseline-inventory.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RAISE_LABEL = "raise-baseline";
export const INVENTORY_FILE = "scripts/checks/baseline-inventory.mjs";

const show = (v) => (v === undefined ? "absent" : v === true ? "present" : String(v));

/**
 * The facts of `headFacts` that are looser than `baseFacts`, as
 * { key, old, new }. Tightening and unchanged facts are left out.
 */
export function looserFacts(baseFacts, headFacts) {
  const base = new Map(baseFacts.map((f) => [f.key, f]));
  const head = new Map(headFacts.map((f) => [f.key, f]));
  const out = [];
  const push = (key, o, n) => out.push({ key, old: show(o), new: show(n) });
  for (const key of new Set([...base.keys(), ...head.keys()])) {
    const b = base.get(key);
    const h = head.get(key);
    const kind = (h ?? b).kind;
    switch (kind) {
      case "max":
        if (b && (!h || h.value > b.value)) push(key, b.value, h?.value);
        break;
      case "min":
        if (b && (!h || h.value < b.value)) push(key, b.value, h?.value);
        break;
      case "allow":
        if (h && h.value > (b?.value ?? 0)) push(key, b?.value ?? 0, h.value);
        break;
      case "entry":
        if (h && !b) push(key, undefined, true);
        break;
      case "required":
        if (b && !h) push(key, true, undefined);
        break;
      case "later":
        if (b && h && h.value > b.value) push(key, b.value, h.value);
        break;
      default:
        throw new Error(`unknown fact kind ${kind} for ${key}`);
    }
  }
  return out;
}

/** The repository paths an inventory module's text names as `file: "…"`. */
export const watchedFiles = (inventoryText) =>
  [...inventoryText.matchAll(/\bfile:\s*"([^"]+)"|\b(?:dup|cap)\(\s*"([^"]+)"/g)].map(
    (m) => m[1] ?? m[2],
  );

/**
 * Compare two trees. `readBase(path)` and `readHead(path)` return a file's text
 * or null when it does not exist; `renames` maps a head path to its base path.
 * Returns { loosened: [{ file, what, key, old, new }], errors: [string] }.
 * An error means the head side cannot be read, which no label excuses.
 */
export function findLoosened({ readBase, readHead, renames = new Map(), inventory = INVENTORY }) {
  const loosened = [];
  const errors = [];
  const basePath = (p) => renames.get(p) ?? p;
  for (const entry of inventory) {
    const headText = readHead(entry.file);
    if (headText === null) {
      errors.push(`${entry.file}: listed in ${INVENTORY_FILE} but missing`);
      continue;
    }
    let headFacts;
    try {
      headFacts = entry.read(headText);
    } catch (err) {
      errors.push(`${entry.file}: cannot read it (${err.message}); update ${INVENTORY_FILE}`);
      continue;
    }
    const bad = headFacts.find((f) => f.value === undefined || f.value === null);
    if (bad) {
      errors.push(`${entry.file}: no value for ${bad.key}; update ${INVENTORY_FILE}`);
      continue;
    }
    const baseText = readBase(basePath(entry.file));
    let baseFacts = [];
    if (baseText !== null) {
      try {
        baseFacts = entry.read(baseText).filter((f) => f.value !== undefined && f.value !== null);
      } catch {
        loosened.push({
          file: entry.file,
          what: entry.what,
          key: "(whole file)",
          old: "a format this check cannot read",
          new: "changed",
        });
        continue;
      }
    }
    for (const f of looserFacts(baseFacts, headFacts)) {
      loosened.push({ file: entry.file, what: entry.what, ...f });
    }
  }
  // The inventory is a baseline too: a file it stops watching is a loosened check.
  const baseInventory = readBase(basePath(INVENTORY_FILE));
  if (baseInventory !== null) {
    const watched = new Set(inventory.map((e) => basePath(e.file)));
    for (const file of new Set(watchedFiles(baseInventory))) {
      if (!watched.has(file)) {
        loosened.push({
          file: INVENTORY_FILE,
          what: "baseline inventory",
          key: file,
          old: "watched",
          new: "not watched",
        });
      }
    }
  }
  return { loosened, errors };
}

// The values below come from files a pull request controls, so each output
// form escapes them: a plain line, a workflow command, a Markdown table cell.

/** A value on one plain line: CR and LF become spaces. */
const oneLine = (v) => String(v).replace(/[\r\n]+/g, " ");

/** One readable line per loosened value. */
export const describe = (l) => oneLine(`${l.file}: ${l.what}, ${l.key}: ${l.old} -> ${l.new}`);

// Workflow command values: % CR LF, and in properties also : and ,.
const escData = (v) => String(v).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (v) => escData(v).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** `::level k=v,…::message` with every property value and the message escaped. */
const command = (level, props, message) =>
  `::${level} ${Object.entries(props)
    .map(([k, v]) => `${k}=${escProp(v)}`)
    .join(",")}::${escData(message)}`;

/**
 * A Markdown table cell: backslash first, then pipe, line breaks to a space,
 * and &, <, > and backtick as HTML entities so a value cannot leave its cell
 * or start markup.
 */
const mdCell = (v) =>
  String(v)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "&#96;");

/**
 * What to print and the exit code. `mode` is "local" or "pr"; `labels` is the
 * pull request's label names. Pure, for the test.
 */
export function report({ loosened, errors }, { mode, labels = [] }) {
  const lines = [];
  const summary = [];
  if (errors.length) {
    for (const e of errors)
      lines.push(
        mode === "pr"
          ? command("error", { title: "Baseline check" }, e)
          : `baseline check: ${oneLine(e)}`,
      );
    return { lines, summary, code: 2 };
  }
  if (!loosened.length) {
    lines.push("baseline check: no baseline loosened");
    return { lines, summary, code: 0 };
  }
  const labelled = labels.includes(RAISE_LABEL);
  if (mode === "local") {
    lines.push(`baseline check: this change loosens ${loosened.length} baseline value(s):`);
    for (const l of loosened) lines.push(`  ${describe(l)}`);
    lines.push(
      `baseline check: the PR will need the label ${RAISE_LABEL}, and its description must say why.`,
    );
    return { lines, summary, code: 0 };
  }
  const level = labelled ? "notice" : "error";
  const title = labelled ? `Baseline loosened (label ${RAISE_LABEL})` : "Baseline loosened";
  for (const l of loosened) {
    const msg = `${l.what}, ${l.key}: ${l.old} -> ${l.new}.${labelled ? "" : ` Add the label ${RAISE_LABEL} if this is intended.`}`;
    lines.push(command(level, { file: l.file, title }, msg));
  }
  lines.push(
    labelled
      ? `baseline check: ${loosened.length} baseline value(s) loosened; the label ${RAISE_LABEL} is set, so this passes.`
      : `baseline check: ${loosened.length} baseline value(s) loosened. Add the label ${RAISE_LABEL} if this is intended, and say why in the PR description.`,
  );
  summary.push(
    `### Baselines loosened by this pull request`,
    "",
    labelled
      ? `The label \`${RAISE_LABEL}\` is set; each raise below should be explained in the PR description.`
      : `The label \`${RAISE_LABEL}\` is not set, so this check fails. Add it if these raises are intended.`,
    "",
    "| File | Baseline | Value | Old | New |",
    "| --- | --- | --- | --- | --- |",
    ...loosened.map((l) => `| ${[l.file, l.what, l.key, l.old, l.new].map(mdCell).join(" | ")} |`),
    "",
  );
  return { lines, summary, code: labelled ? 0 : 1 };
}

// ── git wrapper ─────────────────────────────────────────────────────────────

function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

function resolveBase(explicit, env) {
  if (explicit) {
    const sha = git(["rev-parse", "--verify", "--quiet", `${explicit}^{commit}`]);
    if (!sha) throw new Error(`base ${explicit} not found`);
    return sha.trim();
  }
  const refs = [
    ...new Set(
      [env.GITHUB_BASE_REF && `origin/${env.GITHUB_BASE_REF}`, "origin/dev", "dev"].filter(Boolean),
    ),
  ];
  for (const ref of refs) {
    if (!git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) continue;
    const mb = git(["merge-base", ref, "HEAD"]);
    if (mb) return mb.trim();
  }
  throw new Error("no base branch found; run: git fetch origin dev");
}

/** Head path -> base path for the renames between `base` and the working tree. */
export function parseRenames(nameStatus) {
  const out = new Map();
  for (const line of nameStatus.split("\n")) {
    const [status, from, to] = line.split("\t");
    if (status?.startsWith("R") && from && to) out.set(to, from);
  }
  return out;
}

function parseArgs(argv) {
  const opts = { pr: false, base: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pr") opts.pr = true;
    else if (argv[i] === "--base") opts.base = argv[++i];
    else return null;
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts || opts.base === undefined) {
    console.error("usage: check-baseline-raises.mjs [--pr] [--base <ref>]");
    return 2;
  }
  let labels = [];
  if (opts.pr) {
    try {
      labels = JSON.parse(process.env.PR_LABELS ?? "");
      if (!Array.isArray(labels)) throw new Error("not an array");
    } catch (err) {
      console.error(
        `baseline check: PR_LABELS must be a JSON array of label names (${err.message})`,
      );
      return 2;
    }
  }
  let base;
  try {
    base = resolveBase(opts.base, process.env);
  } catch (err) {
    console.error(`baseline check: ${err.message}`);
    return 2;
  }
  const renamesOut = git(["diff", "--name-status", "-M", "--diff-filter=R", base, "--"]);
  if (renamesOut === null) {
    console.error("baseline check: git diff failed");
    return 2;
  }
  const result = findLoosened({
    readBase: (p) => git(["show", `${base}:${p}`]),
    readHead: (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), "utf8") : null),
    renames: parseRenames(renamesOut),
  });
  const out = report(result, { mode: opts.pr ? "pr" : "local", labels });
  for (const l of out.lines) console.log(l);
  if (out.summary.length && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.summary.join("\n")}\n`);
  }
  return out.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
