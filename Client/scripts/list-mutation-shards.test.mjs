import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  aliasesFrom,
  importedFiles,
  isFullNight,
  lastFullNightStart,
  nightOf,
  planNight,
  selectShards,
} from "./list-mutation-shards.mjs";

const names = ["livekit-1", "livekit-2", "stores-1"];

test("no request runs every shard and the full score", () => {
  assert.deepEqual(selectShards(names), { names, full: true });
  assert.deepEqual(selectShards(names, " , "), { names, full: true });
});

test("a subset runs those shards in config order and skips the full score", () => {
  assert.deepEqual(selectShards(names, "stores-1, livekit-1,livekit-1"), {
    names: ["livekit-1", "stores-1"],
    full: false,
  });
});

test("naming every shard is the full run", () => {
  assert.equal(selectShards(names, names.join(",")).full, true);
});

test("an unknown shard name fails rather than running fewer shards", () => {
  assert.throws(
    () => selectShards(names, "livekit-1,livekit-99"),
    /unknown mutation shard\(s\): livekit-99/,
  );
});

test("the script prints both output lines from the real shard config", () => {
  const script = fileURLToPath(new URL("./list-mutation-shards.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script], {
    env: { ...process.env, MUTATION_SHARDS: "livekit-2" },
    encoding: "utf8",
  });
  assert.equal(out, 'names=["livekit-2"]\nfull=false\n');
});

// 2026-12-13 is a Sunday: the 14th-16th are partial nights, the 16th a Wednesday.
const night = (day) => new Date(`2026-12-${day}T21:17:00Z`);
const many = ["a-1", "a-2", "a-3", "a-4", "b-1", "b-2"];
const shardOf = new Map([
  ["src/lib/x.ts", "a-1"],
  ["src/lib/y.ts", "a-2"],
  ["src/stores/z.ts", "b-1"],
]);
const plan = (extra) =>
  planNight({ now: night(15), event: "schedule", names: many, shardOf, base: "abc", ...extra });
// Day 15's rotating shard: floor(epoch days) % 6.
const rotation = many[Math.floor(night(15).getTime() / 86_400_000) % many.length];

test("a dispatch behaves as before the nightly plan", () => {
  assert.deepEqual(
    planNight({ now: night(15), event: "workflow_dispatch", names: many }).full,
    true,
  );
  const some = planNight({
    now: night(15),
    event: "workflow_dispatch",
    names: many,
    requested: "b-2",
  });
  assert.deepEqual([some.names, some.full], [["b-2"], false]);
});

test("Sunday and Wednesday nights run every shard without reading history", () => {
  for (const day of [13, 16]) {
    assert.equal(isFullNight(night(day)), true);
    const run = planNight({ now: night(day), event: "schedule", names: many });
    assert.deepEqual([run.names, run.full], [many, true]);
  }
  assert.equal(isFullNight(night(15)), false);
  assert.equal(lastFullNightStart(night(15)).toISOString(), "2026-12-13T21:00:00.000Z");
  assert.equal(lastFullNightStart(night(18)).toISOString(), "2026-12-16T21:00:00.000Z");
});

test("a run that starts after midnight UTC counts as the night it was queued for", () => {
  const wednesdayLate = nightOf(new Date("2026-12-17T03:40:00Z"));
  assert.equal(isFullNight(wednesdayLate), true);
  assert.equal(nightOf(new Date("2026-12-16T21:17:00Z")).getUTCDate(), 16);
});

test("a partial night runs the changed shards and one rotating shard, not the full score", () => {
  const run = plan({ changed: ["src/lib/y.ts", "src/lib/y.ts", "docs/readme.md"] });
  assert.deepEqual(
    run.names,
    many.filter((n) => ["a-2", rotation].includes(n)),
  );
  assert.equal(run.full, false);
});

test("a changed test selects the shards of the sources it names or imports", () => {
  const run = plan({
    changed: ["src/lib/x.test.ts", "tests/unit/other.test.ts", "tests/unit/gone.test.ts"],
    importsOf: (file) => (file === "tests/unit/other.test.ts" ? ["src/stores/z.ts"] : []),
  });
  assert.deepEqual(
    run.names,
    many.filter((n) => ["a-1", "b-1", rotation].includes(n)),
  );
  assert.equal(run.full, false);
});

test("a global file runs every shard", () => {
  for (const file of [
    "package-lock.json",
    "stryker.config.mjs",
    "tsconfig.json",
    "vitest.config.browser.ts",
    "tests/mutation/shard-costs.json",
    "tests/helpers/instrumented.ts",
    "tests/setup.ts",
  ]) {
    const run = plan({ changed: ["src/lib/x.ts", file] });
    assert.deepEqual([run.names, run.full], [many, true], file);
  }
});

test("a missing base or history runs every shard and says why", () => {
  const run = plan({ changed: null, problem: "no commit before the cutoff" });
  assert.deepEqual([run.names, run.full], [many, true]);
  assert.match(run.note, /no commit before the cutoff/);
});

test("nothing changed runs exactly one rotating shard", () => {
  for (const changed of [[], ["docs/a.md", "src/unmapped.ts"]]) {
    const run = plan({ changed });
    assert.deepEqual([run.names, run.full], [[rotation], false]);
  }
  const days = new Set(
    [14, 15, 17, 18].map(
      (d) => planNight({ now: night(d), event: "schedule", names: many, changed: [] }).names[0],
    ),
  );
  assert.equal(days.size, 4);
});

test("the plan is full only when every shard runs", () => {
  const two = ["a-1", "a-2"];
  const all = planNight({
    now: night(15),
    event: "schedule",
    names: two,
    shardOf: new Map([
      ["src/p.ts", "a-1"],
      ["src/q.ts", "a-2"],
    ]),
    changed: ["src/p.ts", "src/q.ts"],
  });
  assert.equal(all.full, true);
  assert.equal(plan({ changed: ["src/lib/x.ts"] }).full, false);
});

test("imports resolve through relative paths and the tsconfig aliases", () => {
  const aliases = aliasesFrom(
    '{\n// c\n"compilerOptions": { "paths": { "@lib/*": ["./src/lib/*"] } } }',
  );
  assert.deepEqual(aliases, [["@lib/", "src/lib/"]]);
  const known = new Set(["src/lib/x.ts", "src/lib/net/index.ts", "src/stores/z.ts"]);
  const source = [
    'import { a } from "@lib/x";',
    'import("../../src/stores/z.js");',
    'vi.mock("@lib/net", () => ({}));',
    'import "vitest";',
  ].join("\n");
  assert.deepEqual(importedFiles("tests/unit/t.test.ts", source, aliases, known).sort(), [
    "src/lib/net/index.ts",
    "src/lib/x.ts",
    "src/stores/z.ts",
  ]);
});
