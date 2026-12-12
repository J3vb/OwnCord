// The weekly scan (.github/workflows/weekly-supply-chain.yml) repeats the steps
// of ci.yml's supply-chain job, and release.yml's dependency-scan job repeats
// its osv-scanner scan. Bumping a pin or adding a lockfile in one and not the
// others would leave a run scanning with a different tool or a shorter list,
// so this fails Repository Hygiene when they differ.
//
//   node --test scripts/checks/check-supply-chain-sync.test.mjs
//
// Text-level like check-workflow-guards.mjs: no YAML parser among the root
// devDependencies, and these are line comparisons.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// The body of one job under `jobs:`, up to the next 2-space-indented key.
function jobBlock(src, job) {
  const jobs = src.split(/^jobs:\s*$/m)[1] ?? "";
  const start = jobs.search(new RegExp(`^  ${job}:\\s*$`, "m"));
  if (start < 0) throw new Error(`job ${job} not found`);
  const rest = jobs.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return next < 0 ? jobs.slice(start) : jobs.slice(start, start + 1 + next);
}

// What decides the scan's verdict: tool pins, the lockfile list, the Rust
// toolchain action, and the scanner invocations (osv-scanner, its stale-ignore
// check, and cargo-deny's policy and advisory checks).
function scanFingerprint(block) {
  const lines = block.split("\n").map((l) => l.trim());
  return {
    pins: lines.filter((l) => /^(OSV|CARGO_DENY)_\w+:/.test(l)),
    lockfiles: lines.filter((l) => /^-L\s/.test(l)),
    toolchain: lines.filter((l) => /dtolnay\/rust-toolchain@/.test(l)),
    commands: lines.filter((l) =>
      /^(run: )?(osv-scanner scan|cargo deny |node scripts\/checks\/osv-stale-ignores\.mjs)/.test(
        l,
      ),
    ),
  };
}

test("the weekly scan matches ci.yml's supply-chain job", () => {
  const ci = scanFingerprint(jobBlock(read(".github/workflows/ci.yml"), "supply-chain"));
  const weekly = scanFingerprint(
    jobBlock(read(".github/workflows/weekly-supply-chain.yml"), "weekly-supply-chain"),
  );
  assert.equal(ci.pins.length, 4, "ci.yml pins osv-scanner and cargo-deny by version and digest");
  assert.ok(ci.lockfiles.length >= 5, "ci.yml names every lockfile");
  assert.equal(ci.toolchain.length, 1);
  assert.equal(ci.commands.length, 4);
  assert.deepEqual(weekly, ci);
});

// release.yml rescans at tag time with osv-scanner alone: its pins, lockfile
// list and scan command must be ci.yml's.
test("the release rescan matches ci.yml's osv-scanner scan", () => {
  const osvOnly = (f) => ({
    pins: f.pins.filter((l) => l.startsWith("OSV_")),
    lockfiles: f.lockfiles,
    commands: f.commands.filter((l) => l.includes("osv-scanner scan")),
  });
  const release = jobBlock(read(".github/workflows/release.yml"), "dependency-scan");
  const ci = osvOnly(scanFingerprint(jobBlock(read(".github/workflows/ci.yml"), "supply-chain")));
  assert.equal(ci.pins.length, 2);
  assert.equal(ci.commands.length, 1);
  assert.deepEqual(scanFingerprint(release), { ...ci, toolchain: [] });
  assert.doesNotMatch(release, /continue-on-error|osv-pr-diff/, "the full verdict, not diff mode");
});

test("every release build waits for the release rescan", () => {
  const verify = jobBlock(read(".github/workflows/release.yml"), "verify-versions");
  assert.match(verify, /^ {4}needs: \[[^\]]*\bdependency-scan\b[^\]]*\]$/m);
});

test("a drifted pin is caught", () => {
  const job = (v) => `jobs:\n  a:\n    steps:\n      - env:\n          OSV_VERSION: ${v}\n  b:\n`;
  assert.notDeepEqual(
    scanFingerprint(jobBlock(job("2.6.0"), "a")),
    scanFingerprint(jobBlock(job("2.7.0"), "a")),
  );
});

test("a job block stops at the next job", () => {
  const src = "jobs:\n  a:\n    x: 1\n  b:\n    OSV_VERSION: 9\n";
  assert.deepEqual(scanFingerprint(jobBlock(src, "a")).pins, []);
});

// The Android build runs the committed Gradle wrapper, which downloads Gradle.
// The jar is checked against Gradle's published checksums before anything
// runs it, and the download against the checksum pinned beside its URL.
const ANDROID = "Client/src-tauri/gen/android";

test("the Gradle wrapper pins its distribution checksum", () => {
  const props = read(`${ANDROID}/gradle/wrapper/gradle-wrapper.properties`);
  assert.match(props, /^distributionUrl=\S+-bin\.zip$/m);
  assert.match(props, /^distributionSha256Sum=[0-9a-f]{64}$/m);
});

test("the Android job validates the wrapper jar before it runs Gradle", () => {
  const job = jobBlock(read(".github/workflows/ci.yml"), "android-build");
  const validate = job.search(/uses: gradle\/actions\/wrapper-validation@[0-9a-f]{40} # v\S+/);
  assert.ok(validate > 0, "a wrapper-validation step pinned to a commit SHA");
  for (const runsGradle of ["tauri android build", "./gradlew"]) {
    assert.ok(job.indexOf(runsGradle) > validate, `${runsGradle} runs after the validation`);
  }
});

test("the Android job compares the APK signer with the committed release certificate", () => {
  const cert = read(`${ANDROID}/signing-cert.sha256`);
  assert.match(cert, /^[0-9a-f]{64}\n$/);
  const job = jobBlock(read(".github/workflows/ci.yml"), "android-build");
  assert.match(job, /< src-tauri\/gen\/android\/signing-cert\.sha256\)/);
  assert.match(job, /certificate SHA-256 digest:/);
});

// The release build repeats both Android checks on the APK that ships.
test("the release Android job validates the wrapper and compares the signer", () => {
  const job = jobBlock(read(".github/workflows/release.yml"), "release-client-android");
  const validate = job.search(/uses: gradle\/actions\/wrapper-validation@[0-9a-f]{40} # v\S+/);
  assert.ok(validate > 0, "a wrapper-validation step pinned to a commit SHA");
  assert.ok(job.indexOf("tauri android build") > validate, "the build runs after the validation");
  const ciPin = jobBlock(read(".github/workflows/ci.yml"), "android-build").match(
    /gradle\/actions\/wrapper-validation@\S+ # v\S+/,
  )[0];
  assert.ok(job.includes(ciPin), "the same wrapper-validation pin as ci.yml");
  assert.match(job, /< src-tauri\/gen\/android\/signing-cert\.sha256\)/);
  const compare = job.indexOf("certificate SHA-256 digest:");
  assert.ok(compare > job.indexOf('apksigner" verify "$APK"'), "after the APK is verified");
  assert.ok(compare < job.indexOf("tauri signer sign"), "before it is signed for the updater");
});

test("a change to cargo audit's ignores selects the Supply-chain Scan", () => {
  assert.match(read("scripts/ci-select.mjs"), /"Client\/src-tauri\/\.cargo\/audit\.toml"/);
});

test("in the weekly scan every step after the osv-scanner scan runs even when it fails", () => {
  const job = jobBlock(read(".github/workflows/weekly-supply-chain.yml"), "weekly-supply-chain");
  const after = job.slice(job.indexOf("osv-scanner scan source"));
  const steps = after.split(/^ {6}- /m).slice(1);
  assert.ok(steps.length >= 6, "the stale-ignore check, the toolchain and the cargo-deny steps");
  for (const step of steps) {
    assert.match(step, /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m, step.split("\n")[0]);
  }
});
