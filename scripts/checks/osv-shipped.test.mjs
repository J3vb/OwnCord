// node --test scripts/checks/osv-shipped.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { classify } from "../ci-select.mjs";
import { decide, isGradleInput, lockEntries } from "./osv-shipped.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "osv-shipped.mjs");
const ROOT = resolve(dirname(SCRIPT), "..", "..");

const GRADLE_INPUTS = [
  "Client/src-tauri/gen/android/app/build.gradle.kts",
  "Client/src-tauri/gen/android/build.gradle.kts",
  "Client/src-tauri/gen/android/buildSrc/build.gradle.kts",
  "Client/src-tauri/gen/android/settings.gradle",
  "Client/src-tauri/gen/android/gradle.properties",
  "Client/src-tauri/gen/android/gradle/wrapper/gradle-wrapper.properties",
  "Client/src-tauri/gen/android/gradle/libs.versions.toml",
  "Client/src-tauri/Cargo.lock",
];

test("Gradle build files and Cargo.lock are Gradle inputs; sources and other trees are not", () => {
  for (const p of GRADLE_INPUTS) assert.ok(isGradleInput(p), p);
  for (const p of [
    "Client/src-tauri/gen/android/app/src/main/java/com/owncord/client/MainActivity.kt",
    "Client/src-tauri/gen/android/app/proguard-rules.pro",
    "Client/src-tauri/Cargo.toml",
    "Client/package-lock.json",
    "other/build.gradle.kts",
  ]) {
    assert.ok(!isGradleInput(p), p);
  }
});

// The Gradle scan runs in ci.yml's Android APK job, after the build that
// resolves the dependencies, so a change to any Gradle input must select it.
test("a change to a Gradle input selects the Android job that scans it", () => {
  for (const p of GRADLE_INPUTS) assert.equal(classify([p]).android, true, p);
});

test("lockEntries reads the dependency lines and skips comments and empty=", () => {
  const text = [
    "# This is a Gradle generated file for dependency locking.",
    "androidx.webkit:webkit:1.14.0=arm64ReleaseRuntimeClasspath",
    "org.jetbrains:annotations:13.0=arm64ReleaseRuntimeClasspath,other",
    "empty=",
    "",
  ].join("\r\n");
  assert.deepEqual(lockEntries(text), [
    "androidx.webkit:webkit:1.14.0=arm64ReleaseRuntimeClasspath",
    "org.jetbrains:annotations:13.0=arm64ReleaseRuntimeClasspath,other",
  ]);
  assert.deepEqual(lockEntries("# header only\nempty=arm64ReleaseRuntimeClasspath\n"), []);
});

test("decide: clean passes, advisories fail, and a scan failure fails with a re-run message", () => {
  assert.equal(decide({ status: 0 }).exit, 0);
  const red = decide({ status: 1 });
  assert.equal(red.exit, 1);
  assert.equal(red.level, "error");
  for (const status of [127, 128, null]) {
    const broken = decide({ status, allow: true, changeTouches: false });
    assert.ok(broken.exit > 1, String(status));
    assert.match(broken.message, /Re-run the job/);
  }
});

test("decide: the release override and an untouched base turn advisories into a warning", () => {
  assert.deepEqual(
    [decide({ status: 1, allow: true }).exit, decide({ status: 1, allow: true }).level],
    [0, "warning"],
  );
  assert.equal(decide({ status: 1, changeTouches: false }).level, "warning");
  assert.equal(decide({ status: 1, changeTouches: false }).exit, 0);
  assert.equal(decide({ status: 1, changeTouches: true }).exit, 1);
  assert.equal(decide({ status: 1, changeTouches: undefined }).exit, 1);
});

// The script run for real against a stand-in osv-scanner that records its
// arguments and exits with the given code.
function runScript(args, { scannerExit = 0, env = {}, cwd = ROOT } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "osv-shipped-"));
  try {
    const log = join(dir, "args.txt");
    writeFileSync(
      join(dir, "osv-scanner"),
      `#!/bin/sh\necho "$*" > "${log}"\nexit ${scannerExit}\n`,
      { mode: 0o755 },
    );
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        GITHUB_STEP_SUMMARY: summary,
        ...env,
      },
    });
    let scanned = null;
    try {
      scanned = readFileSync(log, "utf8").trim();
    } catch {}
    return {
      status: r.status,
      out: r.stdout + r.stderr,
      scanned,
      summary: readFileSync(summary, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function lockfile(lines) {
  const dir = mkdtempSync(join(tmpdir(), "osv-shipped-lock-"));
  const path = join(dir, "gradle.lockfile");
  writeFileSync(path, ["# generated", ...lines, "empty="].join("\n"));
  return path;
}

test("the gradle scan reads the lockfile with osv-scanner.toml", () => {
  const lock = lockfile(["androidx.webkit:webkit:1.14.0=arm64ReleaseRuntimeClasspath"]);
  const r = runScript(["gradle", lock]);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.scanned, `scan source --config osv-scanner.toml -L ${lock}`);
  const red = runScript(["gradle", lock], { scannerExit: 1 });
  assert.equal(red.status, 1);
  assert.match(red.out, /::error::gradle scan: osv-scanner reported advisories/);
});

test("an empty resolved list fails before any scan", () => {
  const r = runScript(["gradle", lockfile([])]);
  assert.equal(r.status, 1);
  assert.equal(r.scanned, null);
  assert.match(r.out, /lists no dependencies/);
});

test("the image scan passes the image to osv-scanner and honours the release override", () => {
  const r = runScript(["image", "owncord-smoke:candidate"]);
  assert.equal(r.status, 0);
  assert.equal(r.scanned, "scan image --config osv-scanner.toml owncord-smoke:candidate");
  const overridden = runScript(["image", "x:y"], {
    scannerExit: 1,
    env: { OSV_ALLOW_ADVISORIES: "true" },
  });
  assert.equal(overridden.status, 0);
  assert.match(overridden.out, /::warning::image scan: releasing with known advisories/);
  assert.match(overridden.summary, /releasing with known advisories/);
  const broken = runScript(["image", "x:y"], {
    scannerExit: 128,
    env: { OSV_ALLOW_ADVISORIES: "true" },
  });
  assert.equal(broken.status, 128);
  assert.match(broken.out, /Re-run the job/);
});

test("with --base, advisories fail only when the change touches a Gradle input", () => {
  const repo = mkdtempSync(join(tmpdir(), "osv-shipped-git-"));
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    const gradle = join(repo, "Client/src-tauri/gen/android/app/build.gradle.kts");
    mkdirSync(dirname(gradle), { recursive: true });
    writeFileSync(gradle, "a\n");
    writeFileSync(join(repo, "README"), "a\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "README"), "b\n");
    git("commit", "-qam", "docs");
    const lock = lockfile(["a:b:1=c"]);
    const untouched = runScript(["gradle", lock, "--base", base], { scannerExit: 1, cwd: repo });
    assert.equal(untouched.status, 0, untouched.out);
    assert.match(untouched.out, /::warning::gradle scan: .*already on the base commit/);
    writeFileSync(gradle, "b\n");
    git("commit", "-qam", "bump");
    const touched = runScript(["gradle", lock, "--base", base], { scannerExit: 1, cwd: repo });
    assert.equal(touched.status, 1, touched.out);
    assert.match(touched.out, /This change touches: Client\/src-tauri\/gen\/android\/app/);
    // A base git cannot read leaves the full verdict.
    const unknown = runScript(["gradle", lock, "--base", "0".repeat(40)], {
      scannerExit: 1,
      cwd: repo,
    });
    assert.equal(unknown.status, 1, unknown.out);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a bad command line is a usage error", () => {
  assert.equal(runScript([]).status, 2);
  assert.equal(runScript(["image", "x", "--base", "abc"]).status, 2);
});
