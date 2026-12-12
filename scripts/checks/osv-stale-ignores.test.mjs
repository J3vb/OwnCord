import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  auditIgnoredIds,
  ignoredIds,
  imageOnlyIds,
  liveIds,
  staleIgnores,
} from "./osv-stale-ignores.mjs";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const report = (...packages) => ({ results: [{ source: { path: "x" }, packages }] });
const pkg = (name, vulns, groups = []) => ({
  package: { ecosystem: "npm", name, version: "1.0.0" },
  vulnerabilities: vulns,
  groups,
});

test("reads every IgnoredVulns id and nothing from other tables", () => {
  const toml = [
    '# a comment with id = "NOT-AN-ID"',
    "[[IgnoredVulns]]",
    'id = "GHSA-aaaa-bbbb-cccc"',
    'reason = "id = \\"ALSO-NOT\\""',
    "",
    "[[IgnoredVulns]]",
    "  id='RUSTSEC-2025-0001'  # trailing comment",
    "",
    "[[PackageOverrides]]",
    'name = "left-pad"',
    'id = "OVERRIDE-NOT-AN-IGNORE"',
  ].join("\n");
  assert.deepEqual(ignoredIds(toml), ["GHSA-aaaa-bbbb-cccc", "RUSTSEC-2025-0001"]);
});

test("an IgnoredVulns entry without an id is an error, not a silent skip", () => {
  assert.throws(() => ignoredIds('[[IgnoredVulns]]\nreason = "x"\n'), /no id/);
});

test("a duplicated ignore is an error", () => {
  const toml = '[[IgnoredVulns]]\nid = "X-1"\n[[IgnoredVulns]]\nid = "X-1"\n';
  assert.throws(() => ignoredIds(toml), /more than once/);
});

test("an advisory's id, its aliases and its group ids all count as live", () => {
  const live = liveIds(
    report(
      pkg("a", [{ id: "GHSA-1", aliases: ["CVE-1"] }]),
      pkg("b", [{ id: "RUSTSEC-2" }], [{ ids: ["RUSTSEC-2", "GHSA-2"], aliases: ["CVE-2"] }]),
    ),
  );
  assert.deepEqual([...live].sort(), ["CVE-1", "CVE-2", "GHSA-1", "GHSA-2", "RUSTSEC-2"]);
});

test("an ignore still matching an advisory is not stale", () => {
  const r = report(pkg("a", [{ id: "GHSA-1" }]));
  assert.deepEqual(staleIgnores(["GHSA-1"], r), []);
});

test("an ignore matching only an alias is not stale", () => {
  const r = report(pkg("glib", [{ id: "RUSTSEC-2024-0429", aliases: ["GHSA-wrw7-89jp-8q8g"] }]));
  assert.deepEqual(staleIgnores(["GHSA-wrw7-89jp-8q8g"], r), []);
});

test("an ignore whose advisory left the scan is stale", () => {
  const r = report(pkg("a", [{ id: "GHSA-1" }]));
  assert.deepEqual(staleIgnores(["GHSA-1", "GHSA-gone"], r), ["GHSA-gone"]);
});

test("every ignore is stale against a clean scan", () => {
  assert.deepEqual(staleIgnores(["A", "B"], { results: [] }), ["A", "B"]);
  assert.deepEqual(staleIgnores(["A"], {}), ["A"]);
});

test("the committed baseline parses", () => {
  const ids = ignoredIds(read("../../osv-scanner.toml"));
  assert.ok(ids.length > 0);
  for (const id of ids) assert.match(id, /^[A-Z]+-[\w-]+$/);
});

test("image-only entries are picked by their reason and must set effectiveUntil", () => {
  const toml = [
    "[[IgnoredVulns]]",
    'id = "GO-1"',
    'effectiveUntil = "2027-01-31T00:00:00Z"',
    'reason = "Server image only: bundled binary"',
    "",
    "[[IgnoredVulns]]",
    'id = "GO-2"',
    'reason = "a lockfile dependency"',
  ].join("\n");
  assert.deepEqual(imageOnlyIds(toml), ["GO-1"]);
  assert.throws(
    () => imageOnlyIds('[[IgnoredVulns]]\nid = "GO-3"\nreason = "Server image only: x"\n'),
    /GO-3 .* sets no effectiveUntil/,
  );
});

test("the committed image-only entries all expire", () => {
  const toml = read("../../osv-scanner.toml");
  const ids = imageOnlyIds(toml);
  for (const id of ids) assert.ok(ignoredIds(toml).includes(id));
});

test("reads cargo audit's ignore array, with comments between entries, and nothing else", () => {
  const toml = [
    "[output]",
    'ignore = ["NOT-ADVISORIES"]',
    "[advisories]",
    "ignore = [",
    '    # a comment with "NOT-AN-ID"',
    '    "RUSTSEC-2024-0429",',
    "    'RUSTSEC-2026-0001', # trailing",
    "]",
  ].join("\n");
  assert.deepEqual(auditIgnoredIds(toml), ["RUSTSEC-2024-0429", "RUSTSEC-2026-0001"]);
  assert.deepEqual(auditIgnoredIds('[advisories]\nignore = ["A-1", "A-2"]\n'), ["A-1", "A-2"]);
  assert.deepEqual(auditIgnoredIds("[advisories]\n"), []);
  assert.throws(() => auditIgnoredIds('[advisories]\nignore = [\n"A-1",\n'), /not closed/);
  assert.throws(() => auditIgnoredIds('[advisories]\nignore = ["A-1", "A-1"]'), /more than once/);
});

// cargo audit has no unused-ignore check, so an entry it keeps after the
// osv-scanner and cargo-deny baselines dropped it would go unnoticed. Holding
// it to osv-scanner.toml's list keeps one reviewed exception list; the scan in
// main() then proves each of them still matches an advisory.
test("every cargo audit ignore is also an osv-scanner.toml ignore", () => {
  const text = read("../../Client/src-tauri/.cargo/audit.toml");
  const audit = auditIgnoredIds(text);
  const osv = new Set(ignoredIds(read("../../osv-scanner.toml")));
  assert.match(text, /^\[advisories\]$[\s\S]*^ignore\s*=\s*\[/m);
  assert.deepEqual(
    audit.filter((id) => !osv.has(id)),
    [],
  );
});

test("ci.yml's Supply-chain Scan runs the check, fatal everywhere cargo-deny's advisories are", () => {
  const ci = read("../../.github/workflows/ci.yml");
  const job = ci.slice(ci.indexOf("\n  supply-chain:"));
  const end = job.indexOf("\n  client-tests:");
  const block = end < 0 ? job : job.slice(0, end);
  const step = block.slice(block.indexOf("- name: Fail on stale osv-scanner ignores"));
  assert.ok(step.length < block.length, "the step is in the supply-chain job");
  const body = step.slice(0, step.indexOf("\n\n"));
  assert.match(body, /node scripts\/checks\/osv-stale-ignores\.mjs/);
  const coe = body.match(/continue-on-error: (.*)/);
  assert.ok(coe, "the step states when it only warns");
  assert.equal(
    coe[1].trim(),
    "${{ github.event_name == 'push' && github.ref == 'refs/heads/dev' }}",
  );
});

test("the weekly scan runs the check too", () => {
  const weekly = read("../../.github/workflows/weekly-supply-chain.yml");
  assert.match(weekly, /\n\s+run: node scripts\/checks\/osv-stale-ignores\.mjs\n/);
});

test("ci.yml self-tests this script, through run.mjs's check:docs list", () => {
  const docs = read("../run.mjs").split("const CHECK_DOCS = [")[1]?.split("\n];")[0] ?? "";
  assert.match(docs, /"--test", "scripts\/checks\/osv-stale-ignores\.test\.mjs"/);
  assert.match(read("../../.github/workflows/ci.yml"), /\n\s+run: npm run check:docs\n/);
});

test("a change to this script selects the Supply-chain Scan", () => {
  assert.match(read("../ci-select.mjs"), /"scripts\/checks\/osv-stale-ignores\.mjs"/);
});
