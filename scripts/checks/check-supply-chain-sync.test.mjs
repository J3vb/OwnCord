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
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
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
  assert.doesNotMatch(
    release,
    /^\s+continue-on-error:|osv-pr-diff/m,
    "the full verdict, not diff mode",
  );
});

// The release scan's exit handling, run for real with a stand-in scanner:
// advisories (exit 1) pass only under the release override, with a warning
// and a summary line; a scanner that fails to scan fails either way.
function runReleaseScan(scannerExit, allow) {
  const job = jobBlock(read(".github/workflows/release.yml"), "dependency-scan");
  const step = job
    .split(/^ {6}- /m)
    .find((s) => s.startsWith("name: Scan the dependency manifests"));
  assert.ok(step, "the release scan step");
  const body = step.split(/^ {8}run: \|\n/m)[1];
  const script = body
    .split("\n")
    .filter((l) => l.startsWith("          ") || l === "")
    .map((l) => l.slice(10))
    .join("\n");
  const dir = mkdtempSync(join(tmpdir(), "release-scan-"));
  try {
    writeFileSync(join(dir, "osv-scanner"), `#!/bin/sh\necho "scanned $*"\nexit ${scannerExit}\n`, {
      mode: 0o755,
    });
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const r = spawnSync("bash", ["-e", "-c", script], {
      encoding: "utf8",
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        ALLOW_RED_NIGHTLY: String(allow),
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    return { status: r.status, out: r.stdout + r.stderr, summary: readFileSync(summary, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the release scan passes when the scanner finds nothing", () => {
  for (const allow of [false, true]) {
    const r = runReleaseScan(0, allow);
    assert.equal(r.status, 0);
    assert.match(r.out, /scanned scan source --config osv-scanner\.toml -L Server\/go\.mod/);
    assert.doesNotMatch(r.out, /::warning::|::error::/);
    assert.equal(r.summary, "");
  }
});

test("advisories fail the release scan unless the override is on", () => {
  const red = runReleaseScan(1, false);
  assert.equal(red.status, 1);
  assert.match(red.out, /::error::osv-scanner reported vulnerabilities/);
  const overridden = runReleaseScan(1, true);
  assert.equal(overridden.status, 0);
  assert.match(overridden.out, /::warning::releasing with known dependency advisories/);
  assert.match(overridden.summary, /Released with dependency advisories overridden/);
});

test("a scanner that cannot scan fails even with the override on", () => {
  for (const code of [127, 128]) {
    const r = runReleaseScan(code, true);
    assert.equal(r.status, code);
    assert.doesNotMatch(r.out, /::warning::/);
  }
});

test("the release scan uses the nightly override exactly as nightly-drills does", () => {
  const src = read(".github/workflows/release.yml");
  const expr = (job) => jobBlock(src, job).match(/^ {10}ALLOW_RED_NIGHTLY: (.+)$/m)?.[1];
  assert.ok(expr("nightly-drills"));
  assert.equal(expr("dependency-scan"), expr("nightly-drills"));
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

// The scans of the parts with no committed lockfile (scripts/checks/osv-shipped.mjs):
// the APK's resolved Gradle dependencies and the server image's contents.
const WORKFLOWS = [
  ".github/workflows/ci.yml",
  ".github/workflows/weekly-supply-chain.yml",
  ".github/workflows/release.yml",
];

test("every osv-scanner install in every workflow uses the same pins", () => {
  const pins = new Set();
  let installs = 0;
  for (const wf of WORKFLOWS) {
    for (const line of read(wf).split("\n")) {
      if (/^\s+OSV_(VERSION|SHA256):/.test(line)) pins.add(line.trim());
      if (/osv-scanner\/releases\/download/.test(line)) installs++;
    }
  }
  assert.equal(pins.size, 2, [...pins].join("\n"));
  assert.ok(installs >= 7, `found ${installs} osv-scanner installs`);
});

// What a job does to resolve and scan the Gradle dependencies, as text.
function gradleScan(block) {
  const lines = block.split("\n").map((l) => l.trim());
  return lines.filter((l) =>
    /gradle-resolved-lock\.gradle|--write-locks|^mv app\/gradle\.lockfile|osv-shipped\.mjs gradle/.test(
      l,
    ),
  );
}

test("ci.yml and release.yml resolve the APK's Gradle dependencies the same way, after the build", () => {
  const ci = jobBlock(read(".github/workflows/ci.yml"), "android-build");
  const release = jobBlock(read(".github/workflows/release.yml"), "release-client-android");
  for (const job of [ci, release]) {
    const resolveAt = job.indexOf("gradle-resolved-lock.gradle");
    assert.ok(resolveAt > job.indexOf("tauri android build"), "resolved after the build");
    assert.ok(job.indexOf("osv-shipped.mjs gradle") > resolveAt, "scanned after it is resolved");
    assert.match(job, /--configuration arm64ReleaseRuntimeClasspath --write-locks/);
  }
  const resolve = (job) => gradleScan(job).filter((l) => !l.includes("osv-shipped"));
  assert.deepEqual(resolve(release), resolve(ci));
  assert.match(ci, /osv-shipped\.mjs gradle "\$lock" --base "\$BASE_SHA"/);
  assert.doesNotMatch(release, /--base|continue-on-error/);
});

test("the image is scanned weekly and again at tag time, after the smoke", () => {
  const weekly = jobBlock(read(".github/workflows/weekly-supply-chain.yml"), "weekly-image-scan");
  assert.match(weekly, /docker build .*Server\//);
  assert.match(weekly, /osv-shipped\.mjs image owncord-scan:weekly/);
  const smoke = jobBlock(read(".github/workflows/release.yml"), "smoke-server-docker");
  const scan = smoke.indexOf("osv-shipped.mjs image owncord-smoke:candidate");
  assert.ok(scan > smoke.indexOf("docker-smoke.sh"), "after the image booted");
});

test("the release scans of the APK and the image use the nightly override", () => {
  const src = read(".github/workflows/release.yml");
  const override = jobBlock(src, "nightly-drills").match(/^ {10}ALLOW_RED_NIGHTLY: (.+)$/m)[1];
  for (const job of ["release-client-android", "smoke-server-docker"]) {
    const got = jobBlock(src, job).match(/^ {10}OSV_ALLOW_ADVISORIES: (.+)$/m)?.[1];
    assert.equal(got, override, job);
  }
});
