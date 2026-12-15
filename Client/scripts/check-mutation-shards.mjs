#!/usr/bin/env node
// Proves the mutation shards still cover the base config's configured surface
// exactly once, so no file silently drops out of the nightly baseline. The
// shards are computed by tests/mutation/packShards.mjs, so this guards the
// packer: the union is the surface, no file sits in two shards, and no shard
// is over its ceiling in estimated minutes (a shard of one file is exempt:
// it cannot be split further). Cost-file entries for files that no longer
// exist only warn; the packer ignores them.
//
//   node --test scripts/pack-mutation-shards.test.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expandSurface } from "../tests/mutation/packShards.mjs";

// Estimated mutation minutes a shard may hold. The sizing target is lower;
// this only catches a packer or cost-file mistake, well inside the 90-minute
// job limit once the dry run is added.
export const CEILING_MINUTES = 45;

const clientDir = fileURLToPath(new URL("..", import.meta.url));
process.env.STRYKER_SHARD ||= "livekit-1"; // satisfy the config's own validation on import
const {
  shards,
  shardMinutes,
  default: shardConfig,
} = await import(pathToFileURL(join(clientDir, "tests/mutation/stryker.shard.config.mjs")).href);
const base = (await import(pathToFileURL(join(clientDir, "stryker.config.mjs")).href)).default;

if (!shardConfig.reporters?.includes("json")) {
  console.error('shard config must list the "json" reporter, or mutation.json is never written');
  process.exit(1);
}

const expected = new Set(expandSurface(base.mutate, clientDir));
const placements = new Map();
for (const [name, files] of Object.entries(shards)) {
  for (const file of files) placements.set(file, [...(placements.get(file) ?? []), name]);
}

const missing = [...expected].filter((p) => !placements.has(p)).sort();
const extra = [...placements.keys()].filter((p) => !expected.has(p)).sort();
const doubled = [...placements].filter(([, names]) => names.length > 1);
const heavy = Object.entries(shards).filter(
  ([name, files]) => files.length > 1 && shardMinutes[name] > CEILING_MINUTES,
);

const problems = [];
if (missing.length)
  problems.push(`missing from every shard (${missing.length}):\n  ${missing.join("\n  ")}`);
if (extra.length)
  problems.push(`in a shard but outside the surface (${extra.length}):\n  ${extra.join("\n  ")}`);
if (doubled.length) {
  const rows = doubled.map(([file, names]) => `${file}: ${names.join(", ")}`);
  problems.push(`in more than one shard (${doubled.length}):\n  ${rows.join("\n  ")}`);
}
if (heavy.length) {
  const rows = heavy.map(([name]) => `${name}: ${shardMinutes[name]} min`);
  problems.push(
    `over the ${CEILING_MINUTES}-minute ceiling (${heavy.length}); lower targetMinutes in shard-costs.json:\n  ${rows.join("\n  ")}`,
  );
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const costs = JSON.parse(readFileSync(join(clientDir, "tests/mutation/shard-costs.json"), "utf8"));
const stale = Object.keys(costs.files).filter((file) => !expected.has(file));
if (stale.length) {
  console.warn(
    `warning: shard-costs.json lists ${stale.length} file(s) outside the surface (ignored); refresh it with scripts/update-mutation-costs.mjs`,
  );
}
console.log(
  `shards cover the configured surface: ${expected.size} files in ${Object.keys(shards).length} shards`,
);
