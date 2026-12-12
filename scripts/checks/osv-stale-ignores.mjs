#!/usr/bin/env node
// Stale-ignore half of ci.yml's Supply-chain Scan: fail when an
// [[IgnoredVulns]] entry in osv-scanner.toml, or an `ignore` entry in
// cargo audit's Client/src-tauri/.cargo/audit.toml, no longer matches any
// advisory in the lockfiles.
//
//   node scripts/checks/osv-stale-ignores.mjs [-- <extra osv-scanner args>]
//   node --test scripts/checks/osv-stale-ignores.test.mjs
//
// osv-scanner reports nothing about an ignore that matches nothing, so an
// entry outlives the dependency bump, or the advisory withdrawal, that ended
// it, and would silently hide the advisory if the id ever came back. This is
// osv-scanner's counterpart of cargo-deny's `unused-ignored-advisory = "deny"`
// (Client/src-tauri/deny.toml). It scans the same lockfiles as the main step
// with an empty config, so nothing is ignored, and checks that every ignored
// id is still among the reported advisory ids or their aliases. cargo audit has
// no unused-ignore check of its own, and reads the same RustSec database.
//
// An [[IgnoredVulns]] entry whose reason starts with IMAGE_ONLY matches an
// advisory in a part of the server image that has no lockfile here (the
// bundled LiveKit binary, the distroless base), so the lockfile rescan can
// never see it. Such an entry is skipped here and carries an `effectiveUntil`
// date instead: past it osv-scanner stops ignoring it and the image scan fails
// again, so it cannot outlive its reason unnoticed.
//
// Extra arguments after `--` go to osv-scanner unchanged, for a local run where
// api.osv.dev is unreachable:
//   node scripts/checks/osv-stale-ignores.mjs -- --offline-vulnerabilities --download-offline-databases

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { LOCKFILES } from "./osv-pr-diff.mjs";

const CONFIG = "osv-scanner.toml";
const AUDIT_CONFIG = "Client/src-tauri/.cargo/audit.toml";
export const IMAGE_ONLY = "Server image only:";

function unquote(raw) {
  const v = raw.trim();
  const m = v.match(/^"((?:[^"\\]|\\.)*)"|^'([^']*)'/);
  if (!m) throw new Error(`${CONFIG}: cannot read the value ${v}`);
  return m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2];
}

/**
 * The `id` of every [[IgnoredVulns]] table, in file order. Line-based: the file
 * holds flat tables of `key = "string"` pairs, and there is no TOML parser
 * among the root devDependencies.
 * @param {string} toml
 * @returns {string[]}
 */
export function ignoredIds(toml) {
  const ids = [];
  let inIgnore = false;
  let current = null;
  const close = () => {
    if (inIgnore && current === null) {
      throw new Error(`${CONFIG}: an [[IgnoredVulns]] entry has no id`);
    }
    if (current !== null) {
      if (ids.includes(current)) throw new Error(`${CONFIG}: ${current} is ignored more than once`);
      ids.push(current);
    }
    current = null;
  };
  for (const line of toml.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    if (text.startsWith("[")) {
      close();
      inIgnore = /^\[\[\s*IgnoredVulns\s*\]\]/.test(text);
      continue;
    }
    if (!inIgnore) continue;
    const kv = text.match(/^id\s*=\s*(.*)$/);
    if (kv) current = unquote(kv[1]);
  }
  close();
  return ids;
}

/**
 * The ids of the [[IgnoredVulns]] entries whose reason starts with IMAGE_ONLY,
 * in file order. Each must also set `effectiveUntil`, or it could stay forever.
 * @param {string} toml
 * @returns {string[]}
 */
export function imageOnlyIds(toml) {
  const out = [];
  let entry = null;
  const close = () => {
    if (entry?.imageOnly) {
      if (!entry.until) {
        throw new Error(`${CONFIG}: ${entry.id} is "${IMAGE_ONLY}" but sets no effectiveUntil`);
      }
      out.push(entry.id);
    }
    entry = null;
  };
  for (const line of toml.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    if (text.startsWith("[")) {
      close();
      if (/^\[\[\s*IgnoredVulns\s*\]\]/.test(text))
        entry = { id: null, imageOnly: false, until: false };
      continue;
    }
    if (!entry) continue;
    const kv = text.match(/^(id|reason|effectiveUntil)\s*=\s*(.*)$/);
    if (!kv) continue;
    if (kv[1] === "id") entry.id = unquote(kv[2]);
    else if (kv[1] === "reason") entry.imageOnly = unquote(kv[2]).startsWith(IMAGE_ONLY);
    else entry.until = true;
  }
  close();
  return out;
}

/**
 * The ids in the `ignore = [...]` array of audit.toml's [advisories] table, in
 * file order. Line-based for the same reason as ignoredIds; comments may sit
 * between the entries.
 * @param {string} toml
 * @returns {string[]}
 */
export function auditIgnoredIds(toml) {
  let table = "";
  let body = null;
  for (const line of toml.split(/\r?\n/)) {
    const text = line.replace(/#.*$/, "").trim();
    if (body !== null) {
      body += ` ${text}`;
      if (text.includes("]")) break;
      continue;
    }
    if (text.startsWith("[")) table = text;
    const m = text.match(/^ignore\s*=\s*\[(.*)$/);
    if (m && table === "[advisories]") {
      body = m[1];
      if (body.includes("]")) break;
    }
  }
  if (body === null) return [];
  if (!body.includes("]")) throw new Error(`${AUDIT_CONFIG}: the ignore array is not closed`);
  const ids = [];
  for (const part of body.slice(0, body.indexOf("]")).split(",")) {
    if (part.trim() === "") continue;
    const id = unquote(part);
    if (ids.includes(id)) throw new Error(`${AUDIT_CONFIG}: ${id} is ignored more than once`);
    ids.push(id);
  }
  return ids;
}

/**
 * Every advisory id and alias in an osv-scanner JSON report.
 * @param {{ results?: { packages?: { vulnerabilities?: { id: string, aliases?: string[] }[], groups?: { ids?: string[], aliases?: string[] }[] }[] }[] }} report
 * @returns {Set<string>}
 */
export function liveIds(report) {
  const live = new Set();
  for (const result of report.results ?? []) {
    for (const pkg of result.packages ?? []) {
      for (const v of pkg.vulnerabilities ?? []) {
        live.add(v.id);
        for (const a of v.aliases ?? []) live.add(a);
      }
      for (const g of pkg.groups ?? []) {
        for (const id of [...(g.ids ?? []), ...(g.aliases ?? [])]) live.add(id);
      }
    }
  }
  return live;
}

/** The ignored ids that no advisory in the report carries. */
export function staleIgnores(ignored, report) {
  const live = liveIds(report);
  return ignored.filter((id) => !live.has(id));
}

// osv-scanner exits 1 when it found advisories and 0 when it found none; any
// other exit is a failure to scan, never a verdict.
function scanUnfiltered(extraArgs) {
  const dir = mkdtempSync(join(tmpdir(), "osv-stale-"));
  const empty = join(dir, "osv-scanner.toml");
  writeFileSync(empty, "");
  const args = ["scan", "source", "--config", empty, "--format", "json", ...extraArgs];
  for (const file of LOCKFILES) args.push("-L", file);
  try {
    return JSON.parse(
      execFileSync("osv-scanner", args, {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
  } catch (err) {
    if (err?.status === 1 && err.stdout) return JSON.parse(err.stdout);
    throw new Error(
      `osv-scanner failed to scan: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const sep = process.argv.indexOf("--");
  const extra = sep < 0 ? [] : process.argv.slice(sep + 1);
  const config = readFileSync(CONFIG, "utf8");
  const imageOnly = imageOnlyIds(config);
  if (imageOnly.length > 0) {
    process.stdout.write(
      `Not checked here (server image only, expire by effectiveUntil): ${imageOnly.join(", ")}\n`,
    );
  }
  const lists = [
    { file: CONFIG, ignored: ignoredIds(config).filter((id) => !imageOnly.includes(id)) },
    { file: AUDIT_CONFIG, ignored: auditIgnoredIds(readFileSync(AUDIT_CONFIG, "utf8")) },
  ];
  if (lists.every((l) => l.ignored.length === 0)) {
    process.stdout.write(`${CONFIG} and ${AUDIT_CONFIG} ignore nothing; nothing to check.\n`);
    return;
  }
  const report = scanUnfiltered(extra);
  let failed = false;
  for (const { file, ignored } of lists) {
    const stale = staleIgnores(ignored, report);
    if (stale.length === 0) {
      process.stdout.write(`All ${ignored.length} ignores in ${file} still match an advisory.\n`);
      continue;
    }
    failed = true;
    process.stdout.write(
      `These ${file} ignores match no advisory in the scanned lockfiles any more. ` +
        "Remove each entry (its dependency moved past the advisory, or the advisory was withdrawn):\n",
    );
    for (const id of stale) process.stdout.write(`  ${id}\n`);
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
