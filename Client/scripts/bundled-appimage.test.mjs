import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "bundled-appimage.sh");

function run(t, files) {
  const bundle = mkdtempSync(join(tmpdir(), "owncord-appimage-"));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  for (const file of files) {
    const path = join(bundle, "appimage", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  const result = spawnSync("bash", [SCRIPT, bundle], { encoding: "utf8" });
  return { ...result, bundle };
}

// The script only runs in the Linux builds.
const linuxBuild = { skip: process.platform === "win32" };
const APP = "OwnCord_9.8.7_aarch64.AppImage";

test("picks the app's AppImage, not the bundler's tools in the folder below", linuxBuild, (t) => {
  const { status, stdout, bundle } = run(t, [
    "tools/linuxdeploy-07333c6-aarch64.AppImage",
    APP,
    `${APP}.tar.gz`,
    `${APP}.sig`,
  ]);
  assert.equal(status, 0);
  assert.equal(stdout.trim(), join(bundle, "appimage", APP));
});

test("fails when only the bundler's tools are there", linuxBuild, (t) => {
  const { status, stdout, stderr } = run(t, ["tools/linuxdeploy-07333c6-aarch64.AppImage"]);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /expected one \.AppImage in .*, found 0/);
});

test("fails when two app AppImages are there", linuxBuild, (t) => {
  const { status, stderr } = run(t, [APP, "OwnCord_9.8.6_aarch64.AppImage"]);
  assert.equal(status, 1);
  assert.match(stderr, /found 2/);
});
