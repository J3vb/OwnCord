import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./retry.sh", import.meta.url));

// A command that fails until it has been called `succeedOn` times, counting
// its calls in a file so the test can see how many attempts were made.
function flaky(t, succeedOn) {
  const dir = mkdtempSync(join(tmpdir(), "owncord-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const count = join(dir, "count");
  writeFileSync(count, "0");
  const cmd = join(dir, "cmd.sh");
  writeFileSync(
    cmd,
    `n=$(( $(cat "${count}") + 1 )); echo "$n" > "${count}"; [ "$n" -ge ${succeedOn} ] || exit 7\n`,
  );
  return { cmd, calls: () => Number(readFileSync(count, "utf8")) };
}

const run = (args) =>
  spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, RETRY_BASE_SECS: "0" },
  });

test("a command that passes first time runs once", (t) => {
  const { cmd, calls } = flaky(t, 1);
  const r = run(["3", "bash", cmd]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls(), 1);
});

test("a command that fails twice then passes is retried to success", (t) => {
  const { cmd, calls } = flaky(t, 3);
  const r = run(["3", "bash", cmd]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls(), 3);
  assert.match(r.stderr, /attempt 2\/3; retrying/);
});

test("a command that keeps failing stops at the limit with its own exit status", (t) => {
  const { cmd, calls } = flaky(t, 99);
  const r = run(["3", "bash", cmd]);
  assert.equal(r.status, 7);
  assert.equal(calls(), 3);
  assert.match(r.stderr, /failed 3 time\(s\), giving up \(exit 7\)/);
});

test("the wait doubles after each failure", (t) => {
  const { cmd } = flaky(t, 99);
  const dir = mkdtempSync(join(tmpdir(), "owncord-retry-sleep-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A `sleep` on PATH that records its argument instead of waiting.
  const log = join(dir, "sleeps");
  writeFileSync(join(dir, "sleep"), `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 });
  const r = spawnSync("bash", [script, "4", "bash", cmd], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RETRY_BASE_SECS: "5" },
  });
  assert.equal(r.status, 7);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["5", "10", "20"]);
});

test("a missing or malformed attempt count is a usage error", () => {
  for (const args of [[], ["3"], ["0", "true"], ["x", "true"], ["-1", "true"]]) {
    const r = run(args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(r.stderr, /usage/);
  }
});
