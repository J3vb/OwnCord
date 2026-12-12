import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { selectShards } from "./list-mutation-shards.mjs";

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
