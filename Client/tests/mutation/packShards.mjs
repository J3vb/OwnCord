// @ts-check
import { globSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";

// Mutation shards are computed, not listed: the configured mutate surface, a
// committed cost file (tests/mutation/shard-costs.json) and the area rules in
// shardAreas.mjs decide which shard a file lands in. A new source file needs
// no edit anywhere; it is placed by its area and an estimated cost.

/** Minutes per non-blank line when neither the area nor the cost file knows one. */
const FALLBACK_MINUTES_PER_LINE = 0.05;

/**
 * Every file the base config's `mutate` globs select, sorted. Negative globs
 * ("!...") remove files again, as Stryker applies them.
 * @param {readonly string[]} globs
 * @param {string} clientDir
 */
export function expandSurface(globs, clientDir) {
  const excluded = globs.filter((g) => g.startsWith("!")).map((g) => g.slice(1));
  const files = new Set();
  for (const glob of globs.filter((g) => !g.startsWith("!"))) {
    for (const found of globSync(glob, { cwd: clientDir })) {
      const path = found.replaceAll("\\", "/");
      if (!excluded.some((g) => matchesGlob(path, g))) files.add(path);
    }
  }
  return [...files].sort();
}

/** The area a path belongs to: the first rule whose glob matches. */
export function areaOf(path, areas) {
  for (const [name, globs] of areas) if (globs.some((g) => matchesGlob(path, g))) return name;
  throw new Error(`no area matches ${path}: the last area rule must be a catch-all`);
}

/** Non-blank lines of a source text; the unit unknown files are costed by. */
export function nonBlankLines(text) {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

/** The non-blank line count of a file under clientDir, or 0 when it is unreadable. */
export function readLineCount(clientDir, path) {
  try {
    return nonBlankLines(readFileSync(join(clientDir, path), "utf8"));
  } catch {
    return 0;
  }
}

function median(values) {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const isCost = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * Packs files into shards and reports each shard's estimated minutes.
 *
 * Per area: n = max(1, ceil(areaTotal / targetMinutes)) shards, then largest
 * file first (ties by path) into the lightest shard (ties to the lowest
 * index). A file the cost file does not know costs its non-blank lines times
 * the area's median minutes per line over known files, else the global
 * median. Cost entries for files not in `files` are ignored, so a rename or
 * delete never needs a cost-file edit.
 *
 * @param {readonly string[]} files
 * @param {Record<string, number>} costs
 * @param {ReadonlyArray<readonly [string, readonly string[]]>} areas
 * @param {{ targetMinutes: number, lines: (file: string) => number }} options
 */
export function pack(files, costs, areas, { targetMinutes, lines }) {
  const unique = [...new Set(files)].sort();
  const byArea = new Map(areas.map(([name]) => [name, /** @type {string[]} */ ([])]));
  for (const file of unique) byArea.get(areaOf(file, areas))?.push(file);

  const perLine = (list) =>
    median(list.filter((f) => isCost(costs[f]) && lines(f) > 0).map((f) => costs[f] / lines(f)));
  const globalPerLine = perLine(unique) ?? FALLBACK_MINUTES_PER_LINE;

  /** @type {Record<string, string[]>} */
  const shards = {};
  /** @type {Record<string, number>} */
  const minutes = {};
  for (const [area, list] of byArea) {
    if (list.length === 0) continue;
    const rate = perLine(list) ?? globalPerLine;
    const cost = new Map(list.map((f) => [f, isCost(costs[f]) ? costs[f] : lines(f) * rate]));
    const total = [...cost.values()].reduce((a, b) => a + b, 0);
    const count = Math.max(1, Math.ceil(total / targetMinutes));
    const bins = Array.from({ length: count }, () => ({
      files: /** @type {string[]} */ ([]),
      sum: 0,
    }));
    const order = [...list].sort(
      (a, b) => cost.get(b) - cost.get(a) || (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const file of order) {
      const lightest = bins.reduce((best, bin) => (bin.sum < best.sum ? bin : best));
      lightest.files.push(file);
      lightest.sum += cost.get(file);
    }
    bins.forEach((bin, i) => {
      shards[`${area}-${i + 1}`] = bin.files.sort();
      minutes[`${area}-${i + 1}`] = Math.round(bin.sum * 100) / 100;
    });
  }
  return { shards, minutes };
}

/** `pack`, keeping only the shard lists. */
export function packShards(files, costs, areas, options) {
  return pack(files, costs, areas, options).shards;
}

/**
 * The legacy shard name -> files map: each legacy name takes every area named
 * after it or extending it with a dash suffix.
 * @param {Record<string, string[]>} shards
 * @param {readonly string[]} legacyNames
 */
export function legacyShards(shards, legacyNames) {
  const areaOfShard = (key) => key.replace(/-\d+$/, "");
  return Object.fromEntries(
    legacyNames.map((name) => [
      name,
      Object.entries(shards)
        .filter(([key]) => {
          const area = areaOfShard(key);
          return area === name || area.startsWith(`${name}-`);
        })
        .flatMap(([, list]) => list),
    ]),
  );
}
