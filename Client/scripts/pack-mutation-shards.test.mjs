import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  areaOf,
  expandSurface,
  legacyShards,
  nonBlankLines,
  pack,
  packShards,
} from "../tests/mutation/packShards.mjs";
import {
  costFileText,
  pinTime,
  shardMinutesFromJobs,
  spreadMinutes,
  weightsFromSummary,
} from "./update-mutation-costs.mjs";

const AREAS = [
  ["alpha", ["src/a/**"]],
  ["alpha-extra", ["src/ax/**"]],
  ["rest", ["**"]],
];
const opts = (lines = {}, targetMinutes = 10) => ({
  targetMinutes,
  lines: (file) => lines[file] ?? 0,
});

test("a file lands in the first area whose rule matches, else the catch-all", () => {
  assert.equal(areaOf("src/a/x.ts", AREAS), "alpha");
  assert.equal(areaOf("src/b/x.ts", AREAS), "rest");
  assert.throws(() => areaOf("src/b/x.ts", [["alpha", ["src/a/**"]]]), /no area matches/);
});

test("the packing is deterministic whatever order the files arrive in", () => {
  const costs = {
    "src/a/1.ts": 6,
    "src/a/2.ts": 6,
    "src/a/3.ts": 5,
    "src/a/4.ts": 5,
    "src/a/5.ts": 2,
  };
  const files = Object.keys(costs);
  const first = packShards(files, costs, AREAS, opts());
  assert.deepEqual(packShards([...files].reverse(), costs, AREAS, opts()), first);
  assert.equal(Object.keys(first).length, 3);
});

test("shards stay under the ceiling and hold every file once", () => {
  const costs = Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [`src/a/f${i}.ts`, 1 + (i % 7)]),
  );
  const { shards, minutes } = pack(Object.keys(costs), costs, AREAS, opts({}, 12));
  const placed = Object.values(shards).flat();
  assert.equal(placed.length, 40);
  assert.equal(new Set(placed).size, 40);
  const total = Object.values(costs).reduce((a, b) => a + b, 0);
  assert.equal(Object.keys(shards).length, Math.ceil(total / 12));
  for (const m of Object.values(minutes)) assert.ok(m <= 12 * 1.25, `${m} minutes`);
});

test("an unknown file costs its lines at the area's median minutes per line", () => {
  const lines = { "src/a/k1.ts": 10, "src/a/k2.ts": 100, "src/a/new.ts": 50, "src/b/k.ts": 10 };
  const costs = { "src/a/k1.ts": 1, "src/a/k2.ts": 30, "src/b/k.ts": 5 };
  // alpha rates: 0.1 and 0.3 per line (median 0.2), so new.ts costs 50 * 0.2 = 10.
  const { minutes } = pack(Object.keys(lines), costs, AREAS, opts(lines, 1000));
  assert.equal(minutes["alpha-1"], 41 + 0);
  // An area with no known file falls back to the global median (0.1, 0.3 and 0.5 per line).
  const alone = pack(["src/ax/n.ts", ...Object.keys(costs)], costs, AREAS, {
    targetMinutes: 1000,
    lines: (f) => (f === "src/ax/n.ts" ? 20 : (lines[f] ?? 0)),
  });
  assert.equal(alone.minutes["alpha-extra-1"], 20 * 0.3);
});

test("cost entries for files that no longer exist are ignored", () => {
  const costs = { "src/a/live.ts": 3, "src/a/gone.ts": 500 };
  const { shards, minutes } = pack(["src/a/live.ts"], costs, AREAS, opts());
  assert.deepEqual(shards, { "alpha-1": ["src/a/live.ts"] });
  assert.equal(minutes["alpha-1"], 3);
});

test("legacy names take their area and every area extending it", () => {
  const shards = {
    "alpha-1": ["a"],
    "alpha-extra-1": ["b"],
    "alpha-extra-2": ["c"],
    "rest-1": ["d"],
  };
  assert.deepEqual(legacyShards(shards, ["alpha", "rest"]), {
    alpha: ["a", "b", "c"],
    rest: ["d"],
  });
});

test("the surface honours negative globs and sorts", () => {
  const files = expandSurface(["src/lib/**/*.ts", "!src/lib/**/*.d.ts", "!src/lib/types.ts"], ".");
  assert.ok(files.includes("src/lib/store.ts"));
  assert.ok(!files.includes("src/lib/types.ts"));
  assert.deepEqual(files, [...files].sort());
  assert.equal(nonBlankLines("a\n\n  \nb\n"), 2);
});

const job = (name, started, done, conclusion = "success") => ({
  name,
  conclusion,
  started_at: started,
  steps: [{ name: "Run mutation shard", started_at: started, completed_at: done }],
});

test("shard minutes come from the mutation step of successful jobs, across pages", () => {
  const pages = [
    {
      jobs: [
        job("Nightly mutation baseline (a-1)", "2026-01-01T00:00:00Z", "2026-01-01T00:30:30Z"),
      ],
    },
    {
      jobs: [
        job(
          "Nightly mutation baseline (b-1)",
          "2026-01-01T00:00:00Z",
          "2026-01-01T01:00:00Z",
          "cancelled",
        ),
        job("Lint", "2026-01-01T00:00:00Z", "2026-01-01T00:10:00Z"),
        { name: "Pin dev revision", started_at: "2026-01-01T00:00:05Z", steps: [] },
      ],
    },
  ];
  assert.deepEqual(shardMinutesFromJobs(pages), { "a-1": 30.5 });
  assert.equal(pinTime(pages, "run-start"), "2026-01-01T00:00:05Z");
  assert.equal(pinTime([{ jobs: [] }], "run-start"), "run-start");
});

test("a shard's minutes are spread over its files by weight", () => {
  const spread = spreadMinutes(
    { s1: 30, s2: 8, s3: 0 },
    { s1: ["x", "y"], s2: ["z", "w"], s3: ["q"], s4: ["r"] },
    (f) => ({ x: 1, y: 2, z: 0, w: 0, q: 5, r: 5 })[f],
  );
  assert.deepEqual(spread, { x: 10, y: 20, z: 4, w: 4 });
});

test("the cost file text has sorted keys, two decimals and a final newline", () => {
  const text = costFileText({
    source: { run: 1 },
    targetMinutes: 36,
    files: { "b.ts": 1.005, "a.ts": 2 },
  });
  assert.ok(text.endsWith("}\n"));
  assert.deepEqual(Object.keys(JSON.parse(text).files), ["a.ts", "b.ts"]);
  assert.match(text, /"a\.ts": 2,/);
  assert.deepEqual(weightsFromSummary({ perFile: { "a.ts": { scored: 7 } } }), { "a.ts": 7 });
});
