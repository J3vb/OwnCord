#!/usr/bin/env node
// Fail when a vendored crate (Client/src-tauri/vendor/<crate>) differs from its
// crates.io package in a way its OWNCORD-PATCH.md does not record.
//
//   node scripts/checks/check-vendor-upstream.mjs                 # downloads the packages
//   node scripts/checks/check-vendor-upstream.mjs --print-digest  # the values to record
//   node --test scripts/checks/check-vendor-upstream.test.mjs
//
// check-vendor-patches.mjs keeps the OWNCORD-PATCH markers and the doc's index
// in step, but only sees markers. This compares the whole tree with the
// package the doc names:
//
// 1. The downloaded package must have the sha256 the doc states.
// 2. Every `.rs` file that differs from the package carries an OWNCORD-PATCH
//    marker, so each patched file is findable by the grep the doc describes.
// 3. The doc's "Patched files digest" must equal a sha256 over the content of
//    every file that differs (added, changed or removed). Any edit to the
//    vendored crate therefore fails here until the same change updates the
//    doc, which puts the patch record in front of the reviewer. OWNCORD-PATCH.md
//    itself is left out of the digest.
//
// Needs network (static.crates.io) and a `tar` on PATH. CI runs it in Rust
// Unit Tests when the vendored crate or Cargo.lock changes.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VENDORED } from "./check-vendor-patches.mjs";

const DOC = "OWNCORD-PATCH.md";
const MARKER = /OWNCORD-PATCH \([^)]+\)/;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** The package version, its checksum and the recorded digest, as the doc states them. */
export function parseDoc(doc, name) {
  const pkg = new RegExp(
    `crates\\.io package \`${name}-(\\d+\\.\\d+\\.\\d+)\`\\s+\\(checksum\\s+\`([0-9a-f]{64})\`\\)`,
  ).exec(doc);
  const digest = /^Patched files digest: `([0-9a-f]{64})`/m.exec(doc);
  return {
    version: pkg?.[1] ?? null,
    checksum: pkg?.[2] ?? null,
    digest: digest?.[1] ?? null,
  };
}

/** Every regular file under `dir`, as forward-slash paths relative to it. */
export function listFiles(dir, rel = "") {
  const out = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, p));
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

/**
 * Files that differ between the pristine package and the vendored tree, each
 * with the hash of its vendored content (`null` when the file was removed).
 * The patch doc itself is not part of the comparison.
 */
export function treeDiff(upstreamDir, vendorDir) {
  const up = new Set(listFiles(upstreamDir));
  const ours = new Set(listFiles(vendorDir).filter((f) => f !== DOC));
  const diff = [];
  for (const f of [...new Set([...up, ...ours])].sort()) {
    if (!ours.has(f)) {
      diff.push({ file: f, hash: null });
      continue;
    }
    const mine = readFileSync(path.join(vendorDir, f));
    if (up.has(f) && mine.equals(readFileSync(path.join(upstreamDir, f)))) continue;
    diff.push({ file: f, hash: sha256(mine) });
  }
  return diff;
}

/** One sha256 over the sorted list of differing files and their content hashes. */
export function digestOf(diff) {
  return sha256(diff.map(({ file, hash }) => `${hash ?? "removed"}  ${file}\n`).join(""));
}

/** Changed or added `.rs` files with no OWNCORD-PATCH marker. */
export function unmarkedFiles(diff, vendorDir) {
  return diff
    .filter(({ file, hash }) => hash !== null && file.endsWith(".rs"))
    .filter(({ file }) => !MARKER.test(readFileSync(path.join(vendorDir, file), "utf8")))
    .map(({ file }) => file);
}

/** Problems with the vendored tree against an unpacked package; empty when it agrees. */
export function compareWithUpstream(upstreamDir, vendorDir, recordedDigest) {
  const diff = treeDiff(upstreamDir, vendorDir);
  const problems = unmarkedFiles(diff, vendorDir).map(
    (f) => `${f} differs from the package but carries no OWNCORD-PATCH marker`,
  );
  const digest = digestOf(diff);
  if (recordedDigest === null) {
    problems.push(`${DOC} has no "Patched files digest" line (current value: ${digest})`);
  } else if (digest !== recordedDigest) {
    problems.push(
      [
        `the vendored crate differs from the package in a way ${DOC} does not record.`,
        `Files that differ now: ${diff.map((d) => d.file).join(", ")}.`,
        `Mark and document the change, then set "Patched files digest" to ${digest}.`,
      ].join("\n"),
    );
  }
  return { diff, digest, problems };
}

/** Problems with a downloaded package's bytes against the doc's checksum. */
export function checksumProblem(bytes, expected) {
  const got = sha256(bytes);
  return got === expected ? null : `package sha256 is ${got}, ${DOC} states ${expected}`;
}

async function download(name, version) {
  const url = `https://static.crates.io/crates/${name}/${name}-${version}.crate`;
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      console.error(`download attempt ${attempt} of ${url} failed: ${err.message}`);
    }
  }
  throw new Error(`could not download ${url}: ${last?.message}`);
}

/** Compare one vendored crate with its package; false when they disagree. */
async function checkCrate({ name, dir }, printDigest) {
  const doc = parseDoc(readFileSync(path.join(dir, DOC), "utf8"), name);
  if (!doc.version || !doc.checksum) {
    console.error(`vendored ${name}: ${DOC} does not state the package version and checksum`);
    return false;
  }
  const bytes = await download(name, doc.version);
  const bad = checksumProblem(bytes, doc.checksum);
  if (bad) {
    console.error(`vendored ${name}: ${bad}`);
    return false;
  }
  const work = mkdtempSync(path.join(tmpdir(), `${name}-upstream-`));
  try {
    const crateFile = path.join(work, "pkg.crate");
    writeFileSync(crateFile, bytes);
    execFileSync("tar", ["-xzf", crateFile, "-C", work]);
    const upstream = path.join(work, `${name}-${doc.version}`);
    const { diff, digest, problems } = compareWithUpstream(upstream, dir, doc.digest);
    if (printDigest) {
      console.log(`${name}: ${digest}`);
      return true;
    }
    if (problems.length > 0) {
      console.error(problems.map((p) => `vendored ${name}: ${p}`).join("\n"));
      return false;
    }
    console.log(
      `vendored ${name}: package ${name}-${doc.version} verified; ${diff.length} patched files match ${DOC}`,
    );
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const crate of VENDORED) {
    if (!(await checkCrate(crate, process.argv.includes("--print-digest")))) process.exitCode = 1;
  }
}
