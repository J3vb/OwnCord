import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import {
  checksumProblem,
  compareWithUpstream,
  digestOf,
  parseDoc,
  treeDiff,
} from "./check-vendor-upstream.mjs";
import { VENDORED } from "./check-vendor-patches.mjs";

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

function tree(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "vendor-upstream-test-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const pristine = {
  "Cargo.toml": "[package]\nname = 'livekit'\n",
  "src/lib.rs": "pub mod room;\n",
  "src/room/options.rs": "pub struct Options;\n",
};
const patched = {
  ...pristine,
  "src/room/options.rs":
    "// OWNCORD-PATCH (stereo publish)\npub struct Options { pub stereo: bool }\n",
  "rustfmt.toml": "max_width = 100\n",
  "OWNCORD-PATCH.md": "doc\n",
};

function recorded() {
  return digestOf(treeDiff(tree(pristine), tree(patched)));
}

test("a vendored tree matching its recorded digest passes", () => {
  const { problems, diff } = compareWithUpstream(tree(pristine), tree(patched), recorded());
  assert.deepEqual(problems, []);
  assert.deepEqual(
    diff.map((d) => d.file),
    ["rustfmt.toml", "src/room/options.rs"],
  );
});

test("an unmarked edit to an otherwise pristine file is caught", () => {
  const edited = tree({ ...patched, "src/lib.rs": "pub mod room;\npub fn extra() {}\n" });
  const { problems } = compareWithUpstream(tree(pristine), edited, recorded());
  assert.ok(problems.some((p) => p.includes("src/lib.rs differs from the package")));
  assert.ok(problems.some((p) => p.includes("does not record")));
});

test("a behaviour change on an already marked line is caught", () => {
  const edited = tree({
    ...patched,
    "src/room/options.rs": patched["src/room/options.rs"].replace("bool", "u8"),
  });
  const { problems } = compareWithUpstream(tree(pristine), edited, recorded());
  assert.equal(problems.length, 1);
  assert.match(problems[0], /does not record/);
});

test("a removed upstream file is caught", () => {
  const ours = tree(patched);
  unlinkSync(path.join(ours, "Cargo.toml"));
  const { problems, diff } = compareWithUpstream(tree(pristine), ours, recorded());
  assert.ok(diff.some((d) => d.file === "Cargo.toml" && d.hash === null));
  assert.match(problems[0], /does not record/);
});

test("an edit to a non-Rust file is caught by the digest alone", () => {
  const edited = tree({ ...patched, "Cargo.toml": "[package]\nname = 'livekit'\nbuild = 'x'\n" });
  const { problems } = compareWithUpstream(tree(pristine), edited, recorded());
  assert.equal(problems.length, 1);
  assert.match(problems[0], /does not record/);
});

test("the patch doc itself is not part of the digest", () => {
  const edited = tree({ ...patched, "OWNCORD-PATCH.md": "doc, reworded\n" });
  assert.deepEqual(compareWithUpstream(tree(pristine), edited, recorded()).problems, []);
});

test("a doc with no digest line is reported with the value to record", () => {
  const { problems, digest } = compareWithUpstream(tree(pristine), tree(patched), null);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes(digest));
});

test("a package is accepted only with the stated checksum", () => {
  const bytes = Buffer.from("not the package");
  assert.equal(checksumProblem(bytes, createHash("sha256").update(bytes).digest("hex")), null);
  assert.match(checksumProblem(bytes, "0".repeat(64)), /states 0{64}/);
});

test("the real patch docs state a version, a checksum and a digest", () => {
  for (const { name, dir } of VENDORED) {
    const doc = parseDoc(readFileSync(path.join(dir, "OWNCORD-PATCH.md"), "utf8"), name);
    assert.match(doc.version ?? "", /^\d+\.\d+\.\d+$/, name);
    assert.match(doc.checksum ?? "", /^[0-9a-f]{64}$/, name);
    assert.match(doc.digest ?? "", /^[0-9a-f]{64}$/, name);
  }
});
