#!/usr/bin/env node
// Prints the shard names from tests/mutation/stryker.shard.config.mjs as
// GitHub Actions output lines (names=["livekit-1",...] and full=true|false).
// The nightly workflow builds its mutation matrix from it, so the config alone
// decides how many shards run.
//
// MUTATION_SHARDS (the workflow's `shards` dispatch input) narrows the matrix
// to a comma-separated list of shard names, so a fix can be proved on the
// shards it touches. full=false then tells the workflow to skip the
// full-surface score, which needs every shard's report.
//
//   node --test scripts/list-mutation-shards.test.mjs
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// selectShards returns the configured names to run, in config order, and
// whether that is all of them. An empty request means all; an unknown name
// throws rather than running a smaller matrix than was asked for.
export function selectShards(names, requested = "") {
  const wanted = [
    ...new Set(
      requested
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
  if (wanted.length === 0) return { names, full: true };
  const unknown = wanted.filter((n) => !names.includes(n));
  if (unknown.length) throw new Error(`unknown mutation shard(s): ${unknown.join(", ")}`);
  const selected = names.filter((n) => wanted.includes(n));
  return { names: selected, full: selected.length === names.length };
}

async function main() {
  const clientDir = new URL("..", import.meta.url).pathname;
  process.env.STRYKER_SHARD ||= "livekit-1"; // satisfy the config's own validation on import
  const { shards } = await import(join(clientDir, "tests/mutation/stryker.shard.config.mjs"));
  const all = Object.keys(shards);
  if (all.length === 0) {
    console.error("the shard config lists no shards");
    process.exit(1);
  }
  let picked;
  try {
    picked = selectShards(all, process.env.MUTATION_SHARDS ?? "");
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  process.stdout.write(`names=${JSON.stringify(picked.names)}\nfull=${picked.full}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
