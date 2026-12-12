// Reads Client/coverage-floor.json into the `coverage.thresholds` object
// vitest.config.ts hands to vitest. The file is the one place the client's
// floors live: scripts/coverage-floor.sh reads its "aggregate" (statements) in
// CI, and this reads all of it.
//
// Fails closed. vitest skips a threshold that is not a number, and a glob that
// matches no file has an empty summary that meets any floor, so a typo, a
// rename or a moved folder would quietly switch a floor off. Each of those
// throws here instead, which stops the run before a single test starts.

import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const METRICS = ["statements", "branches", "functions", "lines"];

function floorValue(value, where) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(
      `coverage-floor: ${where} must be a number from 0 to 100, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/** Source files a glob names, relative to root. Tests and type declarations
 *  are left out because coverage never counts them. */
export function sourceFilesFor(glob, root) {
  return globSync(glob, { cwd: root }).filter((f) => !/\.(test|d)\.ts$/.test(f));
}

/**
 * @param {unknown} floors parsed coverage-floor.json
 * @param {string} root the directory globs are relative to (Client/)
 */
export function coverageThresholds(floors, root) {
  if (floors === null || typeof floors !== "object") {
    throw new Error("coverage-floor: the floor file is not a JSON object");
  }
  const thresholds = {
    // "aggregate" is the statements floor; the name is shared with the server
    // floor file and with scripts/coverage-floor.sh.
    statements: floorValue(floors.aggregate, "aggregate"),
    branches: floorValue(floors.branches, "branches"),
    functions: floorValue(floors.functions, "functions"),
    lines: floorValue(floors.lines, "lines"),
  };
  const globs = floors.globs ?? {};
  if (globs === null || typeof globs !== "object" || Array.isArray(globs)) {
    throw new Error('coverage-floor: "globs" must be an object of glob -> floors');
  }
  for (const [glob, entry] of Object.entries(globs)) {
    if (entry === null || typeof entry !== "object") {
      throw new Error(`coverage-floor: globs["${glob}"] must be an object`);
    }
    const unknown = Object.keys(entry).filter((k) => !METRICS.includes(k));
    if (unknown.length > 0) {
      throw new Error(`coverage-floor: globs["${glob}"] has unknown keys: ${unknown.join(", ")}`);
    }
    const floor = {};
    for (const metric of METRICS)
      floor[metric] = floorValue(entry[metric], `globs["${glob}"].${metric}`);
    if (sourceFilesFor(glob, root).length === 0) {
      throw new Error(`coverage-floor: globs["${glob}"] matches no source file under ${root}`);
    }
    thresholds[glob] = floor;
  }
  return thresholds;
}

/** Reads and checks the floor file; globs are relative to its directory. */
export function loadCoverageThresholds(fileUrl) {
  const floors = JSON.parse(readFileSync(fileUrl, "utf8"));
  return coverageThresholds(floors, fileURLToPath(new URL(".", fileUrl)));
}
