// @ts-check

// The shards are computed here, at import, so a new source file needs no edit:
// packShards() (packShards.mjs) takes the configured mutate surface, the
// per-file minutes in shard-costs.json and the area rules in shardAreas.mjs.
// The workflow reads the shard names from `shards`, so a bigger surface just
// adds matrix jobs. scripts/check-mutation-shards.mjs proves every surface
// file lands in exactly one shard and that none is over its ceiling.
//
// Sizing: the 90-minute job ceiling is fixed, the dry run takes up to ~20
// minutes on a slow runner, and the same shard's mutation work varies by up
// to ~1.8x from night to night with runner speed. So each area is cut into
// shards of ~targetMinutes (32) of mutation work, largest file first into the
// lightest shard. A file missing from the cost file is costed by its lines;
// refresh the file from a nightly run with
//   node scripts/update-mutation-costs.mjs --run <run id>
// or lower targetMinutes in the cost file when shards run long.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import base from "../../stryker.config.mjs";
import { expandSurface, legacyShards, pack, readLineCount } from "./packShards.mjs";
import { AREAS, LEGACY_AREAS } from "./shardAreas.mjs";

const clientDir = fileURLToPath(new URL("../..", import.meta.url));
const costFile = JSON.parse(readFileSync(new URL("./shard-costs.json", import.meta.url), "utf8"));

const packed = pack(expandSurface(base.mutate, clientDir), costFile.files, AREAS, {
  targetMinutes: costFile.targetMinutes,
  lines: (file) => readLineCount(clientDir, file),
});
export const shards = packed.shards;
// Estimated mutation minutes per shard, for scripts/check-mutation-shards.mjs.
export const shardMinutes = packed.minutes;

// The six pre-split names stay accepted until a release carries the new matrix
// to main: the schedule runs main's copy of the workflow against dev.
export const legacy = legacyShards(shards, LEGACY_AREAS);

const shard = process.env.STRYKER_SHARD;
if (!shard) {
  throw new Error("STRYKER_SHARD is not set; expected one of: " + Object.keys(shards).join(", "));
}
if (!Object.hasOwn(shards, shard) && !Object.hasOwn(legacy, shard)) {
  throw new Error(
    `Unknown STRYKER_SHARD "${shard}"; expected one of: ` + Object.keys(shards).join(", "),
  );
}

// Stryker reprints every file it mutates, even one with no mutants left after
// ignoreStatic: such a file carries no instrumentation marker, but its comments
// can move to another line. Tests that read source as text use this list to
// leave the shard's files alone (Client/tests/helpers/instrumented.ts).
process.env.OC_MUTATED_FILES = (shards[shard] ?? legacy[shard]).join("\n");

// Base imported so OC_ALLOW_UNPINNED_TZ survives: Stryker's vitest runner forces
// pool "threads", and the TZ-pinned blocks abort without that opt-out.
//
// Report-only: no `break`, so a score drop never fails the shard. The flip to a
// `break` threshold is gated on the error population being triaged and ~5
// consecutive nightly runs establishing the spread (see the plan, Task 5).
// Every shard skips static mutants (code that runs at module load, so each one
// re-runs the whole suite). On run 40297762092 they were 3-11% of a shard's
// mutants but Stryker estimated 83-97% of its test time, and eight shards hit
// 90 min. Skipped mutants report as Ignored and leave the score's denominator.

export default {
  ...base,
  mutate: shards[shard] ?? legacy[shard],
  ignoreStatic: true,
  // The base list has no "json", so jsonReporter.fileName alone writes nothing.
  reporters: [...base.reporters, "json"],
  // Per-shard report paths: parallel shard jobs (and a local serial run) each
  // keep their own report, so the workflow can upload one artifact per shard.
  htmlReporter: {
    fileName: `reports/mutation/${shard}/index.html`,
  },
  jsonReporter: {
    fileName: `reports/mutation/${shard}/mutation.json`,
  },
  thresholds: {
    high: base.thresholds.high,
    low: base.thresholds.low,
  },
};
