import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { resolveStrict, summarise } from "./run.mjs";

const runner = fileURLToPath(new URL("./run.mjs", import.meta.url));
// Use Node's absolute path, but leave build tools (and git) unavailable.
// Listing must not execute a task or require a prepared checkout. A strict run
// of the hygiene task runs this file too, so OWNCORD_STRICT is dropped here and
// set only by the tests that exercise it.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => key.toLowerCase() !== "path" && key !== "OWNCORD_STRICT",
  ),
);
env.PATH = "";

function list(...args) {
  return spawnSync(process.execPath, [runner, ...args], {
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
}

function taskNames(stdout) {
  return stdout.split("\n").filter((line) => line.length > 0 && !/^\s/.test(line));
}

test("bare invocation and --list retain the full task listing", () => {
  const bare = list();
  const all = list("--list");
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(all.status, 0, all.stderr);
  assert.equal(bare.stdout, all.stdout);
  assert.ok(taskNames(all.stdout).includes("check:server"));
  assert.ok(taskNames(all.stdout).includes("check:rust"));
});

test("--list check:rust prints only that task without installed build tools", () => {
  const result = list("--list", "check:rust");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(taskNames(result.stdout), ["check:rust"]);
  assert.match(result.stdout, /cargo test --lib\s+\(in Client\/src-tauri\)/);
  assert.doesNotMatch(result.stdout, /go build|npm ci|passed|FAILED/);
});

test("filtered output matches the task's section in the full listing", () => {
  const all = list("--list");
  const selected = list("--list", "check:client");
  assert.equal(all.status, 0, all.stderr);
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(taskNames(selected.stdout), ["check:client"]);
  const section = all.stdout.split("\ncheck:client\n")[1]?.split("\ncheck:rust\n")[0];
  assert.ok(section, "full listing contains the client section");
  assert.equal(selected.stdout.trim(), ("check:client\n" + section).trim());
});

test("--list rejects an unknown task instead of printing unrelated commands", () => {
  const result = list("--list", "check:typo");
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /unknown task: check:typo/);
  assert.match(result.stderr, /known:.*check:rust/);
});

test("--list rejects inherited object properties as task names", () => {
  for (const name of ["toString", "__proto__"]) {
    const result = list("--list", name);
    assert.equal(result.status, 2, name);
    assert.equal(result.stdout, "", name);
    assert.match(result.stderr, /unknown task:/);
  }
});

test("--list rejects extra arguments rather than silently ignoring them", () => {
  const result = list("--list", "check:rust", "check:client");
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /usage:.*--list.*task/);
});

test("a missing executable reports the command and working directory", () => {
  const fixture = mkdtempSync(join(tmpdir(), "owncord-runner-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client", "src-tauri"), { recursive: true });
    copyFileSync(runner, join(fixture, "scripts", "run.mjs"));
    const result = spawnSync(
      process.execPath,
      [join(fixture, "scripts", "run.mjs"), "check:rust"],
      {
        env,
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FAILED: cargo fmt --all -- --check\s+\[in Client\/src-tauri\]/);
    assert.match(result.stderr, /not installed or not on PATH/);
    assert.doesNotMatch(result.stderr, /working directory does not exist/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("a missing working directory is not reported as a missing executable", () => {
  const fixture = mkdtempSync(join(tmpdir(), "owncord-runner-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client"));
    copyFileSync(runner, join(fixture, "scripts", "run.mjs"));
    const result = spawnSync(
      process.execPath,
      [join(fixture, "scripts", "run.mjs"), "check:rust"],
      {
        env,
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FAILED: cargo fmt --all -- --check\s+\[in Client\/src-tauri\]/);
    assert.match(result.stderr, /working directory does not exist/);
    assert.doesNotMatch(result.stderr, /not installed or not on PATH/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("--help is short and works without build tools", () => {
  for (const flag of ["--help", "-h"]) {
    const result = list(flag);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /usage:/);
    assert.match(result.stdout, /--list.*--json/);
    assert.match(result.stdout, /check:rust/);
    assert.doesNotMatch(result.stdout, /cargo clippy|passed|FAILED/);
  }
});

test("JSON listings expose command arguments and directories without terminal text", () => {
  for (const args of [
    ["--list", "check:rust", "--json"],
    ["--list", "--json", "check:rust"],
  ]) {
    const result = list(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const plan = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(plan), ["check:rust"]);
    assert.deepEqual(plan["check:rust"][1], {
      cmd: "cargo",
      args: ["test", "--lib"],
      cwd: "Client/src-tauri",
      label: "",
    });
  }
});

test("full JSON listings retain optional-tool metadata", () => {
  const result = list("--list", "--json");
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.ok(plan["check:server"].some((step) => step.probe === "sqlc" && step.why));
  assert.ok(plan["check:client"].length > 0);
});

test("invalid execution arguments fail before checking the environment or running tools", () => {
  for (const args of [["check:rust", "extra"], ["--json"], ["--help", "extra"]]) {
    const result = list(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage:/);
    assert.doesNotMatch(result.stderr, /run this from|FAILED|TypeError/);
  }
  for (const name of ["check:typo", "toString", "__proto__"]) {
    const result = list(name);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unknown task:/);
    assert.doesNotMatch(result.stderr, /run this from|TypeError/);
  }
});

test("JSON listing rejects duplicate or unknown options without partial output", () => {
  for (const args of [
    ["--list", "--json", "--json"],
    ["--list", "check:rust", "--typo"],
  ]) {
    const result = list(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  }
});

test("piped JSON, help and validation errors finish writing before exit", () => {
  // Pipes may write asynchronously. Defer writes deterministically so this
  // regression is portable instead of depending on pipe capacity or the OS.
  const delayedOutput =
    "data:text/javascript," +
    encodeURIComponent(
      "for (const stream of [process.stdout, process.stderr]) {" +
        " const write = stream.write.bind(stream);" +
        " stream.write = (...args) => { setTimeout(() => write(...args), 10); return true; };" +
        "}",
    );
  for (const args of [["--list", "check:rust", "--json"], ["--help"], ["--list", "check:typo"]]) {
    const result = spawnSync(process.execPath, ["--import", delayedOutput, runner, ...args], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    if (args.includes("--json")) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(Object.keys(JSON.parse(result.stdout)), ["check:rust"]);
    } else if (args.includes("--help")) {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /usage:/);
      assert.match(result.stdout, /Tasks:.*check:rust/);
    } else {
      assert.equal(result.status, 2);
      assert.match(result.stderr, /unknown task: check:typo/);
      assert.match(result.stderr, /known:.*check:rust/);
    }
  }
});

test("a failing check preserves its exit code and stops later steps", () => {
  const fixture = mkdtempSync(join(tmpdir(), "owncord-runner-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client"));
    mkdirSync(join(fixture, "scripts", "checks"));
    copyFileSync(runner, join(fixture, "scripts", "run.mjs"));
    writeFileSync(join(fixture, "scripts", "checks", "check-doc-citations.test.mjs"), "");
    writeFileSync(
      join(fixture, "scripts", "checks", "check-doc-citations.mjs"),
      "process.exitCode = 7;",
    );
    const marker = join(fixture, "unexpected-next-step");
    writeFileSync(
      join(fixture, "scripts", "checks", "check-migrations.test.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");`,
    );
    const result = spawnSync(
      process.execPath,
      [join(fixture, "scripts", "run.mjs"), "check:docs"],
      {
        env: { ...env, PATH: dirname(process.execPath) },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.equal(result.status, 7, result.stderr);
    assert.match(result.stderr, /FAILED: node scripts\/checks\/check-doc-citations.mjs exited 7/);
    assert.equal(existsSync(marker), false, "later check did not run");
    assert.doesNotMatch(result.stdout, /check:docs: passed/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("a skipped optional tool is named and the task still passes", () => {
  const fixture = mkdtempSync(join(tmpdir(), "owncord-runner-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client"));
    const source = readFileSync(runner, "utf8");
    const task = '"check:docs": CHECK_DOCS,';
    assert.ok(source.includes(task), "run.mjs registers check:docs");
    writeFileSync(
      join(fixture, "scripts", "run.mjs"),
      source.replace(
        task,
        `"check:docs": [
          step("node", ["-e", ""], "."),
          optional("owncord-absent-tool", "owncord-absent-tool", ["--check"], ".", "owncord-absent-tool not on PATH"),
        ],`,
      ),
    );
    const result = spawnSync(
      process.execPath,
      [join(fixture, "scripts", "run.mjs"), "check:docs"],
      {
        env: { ...env, PATH: dirname(process.execPath) },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /--- SKIP\s+owncord-absent-tool --check\s+\(owncord-absent-tool not on PATH\)/,
    );
    assert.match(
      result.stdout,
      /check:docs: passed, with owncord-absent-tool skipped \(not installed\)\. CI runs them\./,
    );
    assert.equal(result.stderr, "");
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("strict mode turns a skipped tool into exit 3 and INCOMPLETE", () => {
  const r = summarise("check", ["golangci-lint", "sqlc", "sqlc"], { strict: true });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /check: INCOMPLETE, golangci-lint, sqlc not installed/);
  assert.equal(r.stdout, "");
});

test("the default summary still passes with the skip line", () => {
  const r = summarise("check", ["sqlc"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /check: passed, with sqlc skipped \(not installed\)\. CI runs them\./);
  assert.equal(r.stderr, "");
});

test("strict mode with nothing skipped passes", () => {
  const r = summarise("check", [], { strict: true });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /check: passed$/);
  assert.equal(r.stderr, "");
});

test("release:preflight is strict by default and --no-strict opts out loudly", () => {
  assert.equal(resolveStrict("release:preflight", { env: {} }), true);
  assert.equal(resolveStrict("check", { env: {} }), false);
  assert.equal(resolveStrict("check", { env: { OWNCORD_STRICT: "1" } }), true);
  assert.equal(resolveStrict("check", { strict: true, env: {} }), true);
  assert.equal(resolveStrict("release:preflight", { noStrict: true, env: {} }), false);
  assert.equal(
    resolveStrict("release:preflight", { noStrict: true, env: { OWNCORD_STRICT: "1" } }),
    false,
  );
  const r = summarise("release:preflight", ["sqlc"], { noStrict: true });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /release:preflight: passed, but INCOMPLETE \(--no-strict\): sqlc skipped/);
});

function runSkipFixture(args, extraEnv = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "owncord-runner-"));
  try {
    mkdirSync(join(fixture, "scripts"));
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client"));
    const source = readFileSync(runner, "utf8");
    const task = '"check:docs": CHECK_DOCS,';
    writeFileSync(
      join(fixture, "scripts", "run.mjs"),
      source.replace(
        task,
        `"check:docs": [
          step("node", ["-e", ""], "."),
          optional("owncord-absent-tool", "owncord-absent-tool", ["--check"], ".", "not on PATH"),
        ],`,
      ),
    );
    return spawnSync(process.execPath, [join(fixture, "scripts", "run.mjs"), ...args], {
      env: { ...env, ...extraEnv, PATH: dirname(process.execPath) },
      encoding: "utf8",
      timeout: 10_000,
    });
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("--strict and OWNCORD_STRICT=1 end a skipped run with exit 3", () => {
  for (const result of [
    runSkipFixture(["check:docs", "--strict"]),
    runSkipFixture(["--strict", "check:docs"]),
    runSkipFixture(["check:docs"], { OWNCORD_STRICT: "1" }),
  ]) {
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /check:docs: INCOMPLETE, owncord-absent-tool not installed/);
    assert.doesNotMatch(result.stdout, /check:docs: passed/);
  }
});

test("--strict with --no-strict is a usage error", () => {
  const result = runSkipFixture(["check:docs", "--strict", "--no-strict"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage:/);
});

test("--help documents strict mode", () => {
  const result = list("--help");
  assert.match(result.stdout, /--strict/);
  assert.match(result.stdout, /--no-strict/);
  assert.match(result.stdout, /release:preflight/);
});

test("Windows npm and npx launch without a shell and preserve argument boundaries", () => {
  const fixture = mkdtempSync(join(tmpdir(), "owncord runner spaces "));
  try {
    const scripts = join(fixture, "scripts");
    const cliDir = join(fixture, "npm installation", "bin");
    mkdirSync(scripts);
    mkdirSync(cliDir, { recursive: true });
    mkdirSync(join(fixture, "Server"));
    mkdirSync(join(fixture, "Client"));
    copyFileSync(runner, join(scripts, "run.mjs"));
    const record = join(fixture, "arguments.json");
    const cli = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2))); process.exitCode = 7;`;
    writeFileSync(join(cliDir, "npm-cli.js"), cli);
    writeFileSync(join(cliDir, "npx-cli.js"), cli);
    const filename = "Client/src/assets/logo with spaces & symbols.svg";
    // run.mjs lists only files that exist, as a deleted-but-tracked path would
    // make prettier fail on a file that is not there.
    mkdirSync(join(fixture, "Client", "src", "assets"), { recursive: true });
    writeFileSync(join(fixture, filename), "<svg/>");
    const preload =
      "data:text/javascript," +
      encodeURIComponent(
        'import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";' +
          'Object.defineProperty(process, "platform", { value: "win32" });' +
          "const spawn = cp.spawnSync;" +
          'cp.spawnSync = (cmd, args, options) => cmd === "git" ? {status:0, stdout:' +
          JSON.stringify(filename + "\0") +
          "} : spawn(cmd, args, options); syncBuiltinESMExports();",
      );
    const options = {
      env: { ...env, npm_execpath: join(cliDir, "npm-cli.js") },
      encoding: "utf8",
      timeout: 10_000,
    };
    const npx = spawnSync(
      process.execPath,
      ["--import", preload, join(scripts, "run.mjs"), "check:hygiene"],
      options,
    );
    assert.equal(npx.status, 7, npx.stderr);
    assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), [
      "prettier",
      "--check",
      "--ignore-unknown",
      filename,
    ]);
    const npm = spawnSync(
      process.execPath,
      ["--import", preload, join(scripts, "run.mjs"), "bootstrap"],
      options,
    );
    assert.equal(npm.status, 7, npm.stderr);
    assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), ["ci"]);
    rmSync(record);
    const hideCli =
      "data:text/javascript," +
      encodeURIComponent(
        'import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";' +
          "const exists = fs.existsSync;" +
          'fs.existsSync = (p) => String(p).endsWith("npm-cli.js") || String(p).endsWith("npx-cli.js") ? false : exists(p);' +
          "syncBuiltinESMExports();",
      );
    const missing = spawnSync(
      process.execPath,
      ["--import", preload, "--import", hideCli, join(scripts, "run.mjs"), "bootstrap"],
      options,
    );
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /cannot locate npm's JavaScript CLI/);
    assert.equal(existsSync(record), false);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

// ── ci.yml and the local task lists ─────────────────────────────────────────
//
// The rule: every Node self-test (`node --test <file>`) and every
// `scripts/checks/*.mjs` gate that ci.yml runs is also a step of some task
// here, or is listed below with the reason it cannot run locally. Paths are
// compared repository-relative, so a step run from Client/ as `../scripts/x`
// and one run from the root as `scripts/x` are the same step.

const REPO = fileURLToPath(new URL("..", import.meta.url));

// Gates ci.yml runs that no run.mjs task carries, each with the reason.
const CI_ONLY_NODE_STEPS = {
  "run:scripts/checks/osv-pr-diff.mjs":
    "needs the pull request's base SHA and osv-scanner; the ci-check skill runs osv-scanner itself",
  "run:scripts/checks/osv-stale-ignores.mjs": "needs osv-scanner on PATH",
  "run:scripts/checks/osv-shipped.mjs":
    "needs osv-scanner and the built Android project; its self-test runs with the osv tests",
  "run:scripts/checks/check-test-duplication.mjs":
    "slow over the whole tree; the ci-check skill runs it for the changed targets",
  "run:scripts/checks/check-vendor-upstream.mjs":
    "downloads the vendored crates' packages from crates.io; its self-test runs in CHECK_DOCS",
};

/** Resolve a script path named on a ci.yml line to one repository path. */
function resolveCiPath(raw) {
  const hits = new Set(
    [raw, `Client/${raw}`, `Server/${raw}`]
      .map((p) => posix.normalize(p))
      .filter((p) => !p.startsWith("..") && existsSync(join(REPO, p))),
  );
  assert.equal(
    hits.size,
    1,
    `ci.yml names ${raw}, which resolves to ${[...hits].join(", ") || "no file"}`,
  );
  return [...hits][0];
}

/** `test:<path>` and `run:<path>` keys for the Node steps a ci.yml text runs. */
function ciNodeSteps(yml) {
  const keys = new Set();
  for (const rawLine of yml.split("\n")) {
    const line = rawLine.replace(/^\s*#.*$/, "").replace(/^\s*(-\s*)?run:\s*/, "");
    for (const m of line.matchAll(
      /(?:^|[\s;&|(!])node\s+(--test\s+)?((?:[^\s;&|)"']+\.mjs\s*)+)/g,
    )) {
      const files = m[2].trim().split(/\s+/);
      if (m[1]) for (const f of files) keys.add(`test:${resolveCiPath(f)}`);
      else if (/(^|\/)scripts\/checks\/[^/]+\.mjs$/.test(files[0]))
        keys.add(`run:${resolveCiPath(files[0])}`);
    }
  }
  return keys;
}

/** The same keys for every Node step of every run.mjs task. */
function localNodeSteps() {
  const result = list("--list", "--json");
  assert.equal(result.status, 0, result.stderr);
  const keys = new Set();
  for (const steps of Object.values(JSON.parse(result.stdout))) {
    for (const s of steps) {
      if (s.cmd !== "node") continue;
      const isTest = s.args[0] === "--test";
      for (const a of s.args.filter((x) => x.endsWith(".mjs"))) {
        keys.add(`${isTest ? "test" : "run"}:${posix.normalize(posix.join(s.cwd, a))}`);
      }
    }
  }
  return keys;
}

test("every Node gate ci.yml runs is in a run.mjs task or named as CI-only", () => {
  const yml = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  // The two root jobs run the lists themselves rather than respelling them.
  assert.match(yml, /^\s+run: npm run check:docs$/m);
  assert.match(yml, /^\s+run: npm run check:hygiene$/m);
  const ci = ciNodeSteps(yml);
  assert.ok(ci.size >= 5, `parsed only ${ci.size} Node steps out of ci.yml; did its shape move?`);
  const local = localNodeSteps();
  const missing = [...ci].filter((k) => !local.has(k) && !Object.hasOwn(CI_ONLY_NODE_STEPS, k));
  assert.deepEqual(
    missing,
    [],
    "ci.yml runs these, but no scripts/run.mjs task does, so the local check would pass " +
      "where CI fails. Add each to the matching CHECK_* list (and have ci.yml run that " +
      "list), or name it in CI_ONLY_NODE_STEPS with the reason.",
  );
  const stale = Object.keys(CI_ONLY_NODE_STEPS).filter((k) => !ci.has(k) || local.has(k));
  assert.deepEqual(stale, [], "CI_ONLY_NODE_STEPS entries that no longer apply");
});

test("the ci.yml parser reads test lists, working-directory paths and checks scripts only", () => {
  const keys = ciNodeSteps(
    [
      "      - run: node --test scripts/run.test.mjs scripts/ci-select.test.mjs",
      "        run: |",
      "          node --test ../scripts/checks/check-tauri-versions.test.mjs",
      "          node ../scripts/checks/check-tauri-versions.mjs",
      "          if ! node scripts/ci-select.mjs --all; then",
      "      # node --test scripts/merge-ledger.test.mjs",
    ].join("\n"),
  );
  assert.deepEqual([...keys].sort(), [
    "run:scripts/checks/check-tauri-versions.mjs",
    "test:scripts/checks/check-tauri-versions.test.mjs",
    "test:scripts/ci-select.test.mjs",
    "test:scripts/run.test.mjs",
  ]);
});
