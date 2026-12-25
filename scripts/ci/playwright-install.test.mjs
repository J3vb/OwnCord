import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./playwright-install.sh", import.meta.url));

// Runs the script against stand-ins for sudo, apt-get, npx and sleep, so no
// package is installed and nothing under /etc is written. `install-deps`
// fails until its `succeedOn`-th call.
function runWith(t, succeedOn) {
  const dir = mkdtempSync(join(tmpdir(), "owncord-pw-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shim = (name, body) =>
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const log = (file) => join(dir, file);
  shim(
    "sudo",
    `case "$1" in
  tee) cat >/dev/null ;;
  timeout) shift; while [[ "$1" == --* ]]; do shift; done; echo "$1" >> "${log("bounds")}"; shift; exec "$@" ;;
  *) echo "$*" >> "${log("sudo-calls")}" ;;
esac`,
  );
  shim("apt-get", "exit 0");
  shim("sleep", `echo "$1" >> "${log("sleeps")}"`);
  shim(
    "npx",
    `if [ "$2" = install-deps ]; then
  n=$(( $(cat "${log("deps")}" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${log("deps")}"
  [ "$n" -ge ${succeedOn} ] || exit 1
else
  echo "$*" >> "${log("browser")}"
fi`,
  );
  const r = spawnSync("bash", [script], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, OWNCORD_PLAYWRIGHT_APT_CACHE: "" },
  });
  const read = (f) => (existsSync(log(f)) ? readFileSync(log(f), "utf8").trim().split("\n") : []);
  return { r, bounds: read("bounds"), sleeps: read("sleeps"), browser: read("browser") };
}

test("a healthy mirror installs once and downloads the browser", (t) => {
  const { r, bounds, sleeps, browser } = runWith(t, 1);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(bounds, ["240"]);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(browser, ["playwright install chromium"]);
});

test("a failed first attempt switches mirror and tries again", (t) => {
  const { r, bounds, sleeps } = runWith(t, 2);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(bounds, ["240", "240"]);
  assert.deepEqual(sleeps, []);
  assert.match(r.stdout, /switching to archive\.ubuntu\.com/);
});

test("a second failure waits and makes one shorter last attempt", (t) => {
  const { r, bounds, sleeps, browser } = runWith(t, 3);
  assert.equal(r.status, 0, r.stderr);
  // 240 + 240 + 15 + 150 s stays inside the step's 12-minute timeout.
  assert.deepEqual(bounds, ["240", "240", "150"]);
  assert.deepEqual(sleeps, ["15"]);
  assert.deepEqual(browser, ["playwright install chromium"]);
});

test("three failures fail the step without downloading the browser", (t) => {
  const { r, bounds, browser } = runWith(t, 4);
  assert.notEqual(r.status, 0);
  assert.deepEqual(bounds, ["240", "240", "150"]);
  assert.deepEqual(browser, []);
});
