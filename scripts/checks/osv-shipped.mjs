#!/usr/bin/env node
// Advisory scan of the shipped parts that have no committed lockfile: the
// Android app's resolved Gradle dependencies and the server Docker image
// (the server binary, the bundled LiveKit binary and the distroless base).
//
//   node scripts/checks/osv-shipped.mjs gradle <gradle.lockfile> [--base <sha>]
//   node scripts/checks/osv-shipped.mjs image <image-ref>
//   node --test scripts/checks/osv-shipped.test.mjs
//
// The gradle.lockfile is written by the job that built the APK
// (scripts/ci/gradle-resolved-lock.gradle); the image is the one the job just
// built and loaded. Both scans read osv-scanner.toml, so its [[IgnoredVulns]]
// entries apply here as they do to the lockfile scan.
//
// The verdict follows ci.yml's Supply-chain Scan and release.yml's
// dependency-scan:
//   - an advisory fails;
//   - with --base (a pull request, or a push to dev) an advisory fails only
//     when the change touches what decides the Gradle dependencies; otherwise
//     it is a warning, since it is already on the base and is not the change's
//     to fix;
//   - OSV_ALLOW_ADVISORIES=true (release.yml's nightly override) turns an
//     advisory into a warning;
//   - any other osv-scanner exit is a failure to scan, never a verdict, and
//     fails even under the override.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { command, oneLine } from "../../Client/scripts/workflow-output.mjs";

const ANDROID = "Client/src-tauri/gen/android/";

// A workflow command with no properties, escaped by workflow-output.mjs.
const annotate = (level, message) =>
  command(level, {}, message).replace(`::${level} ::`, `::${level}::`);

/**
 * Whether a changed path can move the Android app's resolved Gradle
 * dependencies: a Gradle build file, its properties or version catalog under
 * the Android project, or Cargo.lock, whose tauri and plugin versions decide
 * the Android libraries Tauri adds to the build.
 * @param {string} path
 */
export function isGradleInput(path) {
  const p = String(path).replaceAll("\\", "/");
  if (p === "Client/src-tauri/Cargo.lock") return true;
  if (!p.startsWith(ANDROID)) return false;
  return /(\.gradle|\.gradle\.kts|gradle(-wrapper)?\.properties|\.versions\.toml)$/.test(p);
}

/**
 * The dependency lines of a gradle.lockfile (`group:name:version=configs`).
 * @param {string} text
 * @returns {string[]}
 */
export function lockEntries(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[^#=\s:]+:[^=\s:]+:[^=\s:]+=/.test(l));
}

/**
 * What one osv-scanner exit means for the job.
 * @param {{ status: number | null, allow?: boolean, changeTouches?: boolean }} o
 *   status: osv-scanner's exit code; allow: the release override is on;
 *   changeTouches: false when a pull request or dev push did not touch the
 *   scanned part's inputs (undefined: no base, the full verdict).
 * @returns {{ exit: number, level: "notice" | "warning" | "error", message: string }}
 */
export function decide({ status, allow = false, changeTouches }) {
  if (status === 0) return { exit: 0, level: "notice", message: "no known advisories" };
  if (status !== 1) {
    return {
      exit: typeof status === "number" && status > 1 ? status : 2,
      level: "error",
      message: `osv-scanner could not finish the scan (exit ${status ?? "signal"}): a tool or network failure, not a verdict. Re-run the job.`,
    };
  }
  if (allow) {
    return {
      exit: 0,
      level: "warning",
      message:
        "releasing with known advisories (allow_red_nightly input or RELEASE_ALLOW_RED_NIGHTLY repository variable; remove the variable after this release); the findings are listed above",
    };
  }
  if (changeTouches === false) {
    return {
      exit: 0,
      level: "warning",
      message:
        "osv-scanner reported advisories (listed above) that are already on the base commit; this change does not touch the inputs, and the release scan reports them",
    };
  }
  return {
    exit: 1,
    level: "error",
    message:
      "osv-scanner reported advisories (listed above). Bump the dependency, or baseline the advisory with a reason in osv-scanner.toml.",
  };
}

function changedPaths(base) {
  const out = execFileSync("git", ["diff", "--name-only", base, "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out.split("\n").filter(Boolean);
}

function usage() {
  process.stderr.write(
    "usage: node scripts/checks/osv-shipped.mjs gradle <gradle.lockfile> [--base <sha>]\n" +
      "       node scripts/checks/osv-shipped.mjs image <image-ref>\n",
  );
  process.exit(2);
}

function main(argv) {
  const [kind, target, flag, base] = argv;
  if (!target || (kind !== "gradle" && kind !== "image")) usage();
  if (flag !== undefined && (kind !== "gradle" || flag !== "--base" || !base)) usage();

  let args;
  if (kind === "gradle") {
    const entries = lockEntries(readFileSync(target, "utf8"));
    if (entries.length === 0) {
      console.log(
        annotate(
          "error",
          `${oneLine(target)} lists no dependencies, so there is nothing to scan; the Gradle step did not resolve the configuration`,
        ),
      );
      process.exit(1);
    }
    console.log(`Scanning ${entries.length} resolved Gradle dependencies.`);
    args = ["scan", "source", "--config", "osv-scanner.toml", "-L", target];
  } else {
    args = ["scan", "image", "--config", "osv-scanner.toml", target];
  }

  let changeTouches;
  if (base) {
    try {
      const touched = changedPaths(base).filter(isGradleInput);
      changeTouches = touched.length > 0;
      if (changeTouches) console.log(`This change touches: ${touched.map(oneLine).join(", ")}`);
    } catch {
      // Without the diff the change cannot be cleared: the full verdict applies.
      changeTouches = undefined;
    }
  }

  const run = spawnSync("osv-scanner", args, { stdio: "inherit" });
  const verdict = decide({
    status: run.error ? null : run.status,
    allow: process.env.OSV_ALLOW_ADVISORIES === "true",
    changeTouches,
  });
  console.log(annotate(verdict.level, `${kind} scan: ${verdict.message}`));
  if (verdict.level === "warning" && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${kind} scan: ${verdict.message}\n`);
  }
  process.exit(verdict.exit);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
