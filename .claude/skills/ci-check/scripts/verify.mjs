#!/usr/bin/env node
// Local CI mirror for agents. Picks the check stacks the changed files need
// (scripts/ci-select.mjs decides, scripts/run.mjs supplies the steps), adds
// the CI steps run.mjs leaves out, and prints one line per stack plus the end
// of any failure. The full output of every step goes to a log file.
//
//   node .claude/skills/ci-check/scripts/verify.mjs [--base <ref>] [--only <stacks>] [--all] [--plan] [--strict]
//
// Stacks: docs, hygiene, server, client, rust, scans. Exit 0 green, 1 red,
// 2 setup error. A green run that skipped a missing tool says
// "GREEN (incomplete)" and still exits 0, or 3 under --strict or
// OWNCORD_STRICT=1, as scripts/run.mjs does. Node standard library only.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const WIN = process.platform === "win32";
const STACKS = ["docs", "hygiene", "server", "client", "rust", "scans"];
const CI_ONLY = {
  browser: "Client E2E (Playwright, parity, Deck)",
  integration: "Client E2E (real server and media), Admin Panel E2E",
  native: "Client E2E (Windows native)",
  webclient: "Client E2E (web portal)",
  android: "Android APK",
  permissions: "permissions.ts mutation step",
  livekitvendor: "vendored LiveKit patch tests",
};

function parseArgs(argv) {
  const opts = { base: "origin/dev", only: null, all: false, plan: false, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") opts.base = argv[++i];
    else if (a === "--only") opts.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (a === "--all") opts.all = true;
    else if (a === "--plan") opts.plan = true;
    else if (a === "--strict") opts.strict = true;
    else return null;
  }
  if (!opts.base || (opts.only && opts.only.some((s) => !STACKS.includes(s)))) return null;
  return opts;
}

const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });

function changedPaths(base, parseNameStatus) {
  if (git("rev-parse", "--verify", "--quiet", `${base}^{commit}`).status !== 0) {
    throw new Error(`base ${base} not found; run: git fetch origin dev`);
  }
  const mb = git("merge-base", base, "HEAD");
  const from = mb.status === 0 ? mb.stdout.trim() : base;
  // --name-status keeps both sides of a rename, so the stack losing a file is selected too.
  const diff = git("diff", "--name-status", from);
  const untracked = git("ls-files", "--others", "--exclude-standard");
  if (diff.status !== 0 || untracked.status !== 0) throw new Error("git diff failed");
  const paths = new Set(
    [...parseNameStatus(diff.stdout), ...untracked.stdout.split("\n")].filter(Boolean),
  );
  mergeBase = from;
  return { from: from.slice(0, 8), paths: [...paths] };
}

const onPath = (cmd) =>
  spawnSync(WIN ? "where" : "sh", WIN ? [cmd] : ["-c", `command -v ${cmd}`], { stdio: "ignore" })
    .status === 0;

function runPlan(task) {
  const r = spawnSync(process.execPath, ["scripts/run.mjs", "--list", task, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`run.mjs --list ${task} failed: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout)[task];
}

const step = (cmd, args, cwd = ".", extra = {}) => ({ cmd, args, cwd, ...extra });
let mergeBase = null;
const GO_GUARD_LINT = ["run", "--enable-only", "nakedret,errorlint"];

// The duplication ratchet is slow over the whole tree, so only the targets
// a changed path belongs to run; a change to the check itself runs them all.
const DUP_TARGETS = [
  ["client", /^Client\/tests\//],
  ["client-colocated", /^Client\/src\/.*\.test\.ts$/],
  ["client-src", /^Client\/src\/.*(?<!\.test)\.ts$/],
  ["server", /^Server\/.*_test\.go$/],
  ["server-src", /^Server\/.*(?<!_test)\.go$/],
  ["rust", /^Client\/src-tauri\/src\/.*\.rs$/],
];
function dupTargets(caps, paths) {
  if (Object.values(caps).every(Boolean) && paths.length === 0) return [null];
  if (
    paths.some(
      (p) =>
        /^scripts\/checks\/(check-test-duplication|.*duplication-baseline)/.test(p) ||
        p === "package-lock.json",
    )
  )
    return [null];
  return DUP_TARGETS.filter(([, re]) => paths.some((p) => re.test(p))).map(([t]) => t);
}

// CI steps run.mjs does not carry. `after` inserts the step behind the first
// plan step whose argv contains that text, so cheap checks fail early.
function extras(stack, caps, paths) {
  const tsc = join("node_modules", "typescript", "bin", "tsc");
  switch (stack) {
    case "server":
      return [
        step(
          "golangci-lint",
          [...GO_GUARD_LINT, "--build-tags", "otel,wazero", "./..."],
          "Server",
          { probe: "golangci-lint" },
        ),
        step("golangci-lint", [...GO_GUARD_LINT, "./..."], "Server", {
          probe: "golangci-lint",
          env: { GOOS: "windows" },
          label: "GOOS=windows golangci-lint (guardrail linters)",
        }),
        step("go", ["test", "-tags", "wazero", "-count=1", "./plugin/..."], "Server"),
        step("go", ["test", "-tags", "otel", "-count=1", "./telemetry/...", "./api/..."], "Server"),
        step(
          "go",
          ["test", "-count=1", "-run", "^TestRingBuffer_WriteDoesNotAllocate$", "./admin/"],
          "Server",
        ),
        step(
          "go",
          ["test", "-count=1", "-run", "^TestWriteReady_AllocatesAFifthOfTheRoster$", "./ws/"],
          "Server",
        ),
      ];
    case "client":
      return [
        step("node", [tsc, "-p", "tsconfig.e2e.json", "--noEmit"], "Client", {
          after: "typecheck",
          label: "tsc -p tsconfig.e2e.json",
        }),
        ...(caps.deps
          ? [step("bash", ["../scripts/checks/npm-audit-gate.sh"], "Client", { probe: "bash" })]
          : []),
      ];
    case "hygiene":
      return [
        ...dupTargets(caps, paths).map((t) =>
          step("node", [
            "scripts/checks/check-test-duplication.mjs",
            ...(t ? ["--target", t] : []),
          ]),
        ),
        ...(mergeBase
          ? [
              step(
                "gitleaks",
                [
                  "git",
                  "--no-banner",
                  "--redact",
                  "--config",
                  ".gitleaks.toml",
                  `--log-opts=${mergeBase}..HEAD`,
                ],
                ".",
                { probe: "gitleaks" },
              ),
            ]
          : []),
      ];
    case "changelog":
      return [
        step("go", ["test", "-count=1", "-run", "^TestBundledChangelog", "./admin/"], "Server"),
      ];
    case "scans": {
      const out = [];
      if (caps.workflows)
        out.push(
          step(
            "zizmor",
            ["--offline", "--no-progress", ".github/workflows/", ".github/actions/"],
            ".",
            { probe: "zizmor" },
          ),
        );
      if (caps.deps) {
        const lockfiles = [
          "Server/go.mod",
          "Client/package-lock.json",
          "Client/src-tauri/Cargo.lock",
          "Client/src-tauri/crates/owncord-parse/fuzz/Cargo.lock",
          "tools/mcp-introspect/package-lock.json",
          "package-lock.json",
        ];
        out.push(
          step(
            "osv-scanner",
            [
              "scan",
              "source",
              "--config",
              "osv-scanner.toml",
              ...lockfiles.flatMap((l) => ["-L", l]),
            ],
            ".",
            { probe: "osv-scanner" },
          ),
        );
      }
      if (caps.deps) {
        out.push(
          step("cargo", ["deny", "--manifest-path", "Client/src-tauri/Cargo.toml", "check"], ".", {
            probe: "cargo-deny",
          }),
        );
      }
      return out;
    }
    default:
      return [];
  }
}

function stepsFor(stack, caps, paths) {
  if (stack === "scans" || stack === "changelog") return extras(stack, caps, paths);
  const steps = [...runPlan(`check:${stack}`)];
  for (const x of extras(stack, caps, paths)) {
    const at = x.after ? steps.findIndex((s) => s.args.join(" ").includes(x.after)) : -1;
    if (at >= 0) steps.splice(at + 1, 0, x);
    else steps.push(x);
  }
  return steps;
}

const describe = (s) => s.label || `${s.cmd} ${s.args.join(" ")}`;

function npmOnWindows(cmd) {
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", `${cmd}-cli.js`);
  return existsSync(cli) ? cli : null;
}

// Fails with a clear reason instead of the linter's own confusing refusal
// when the local golangci-lint is older than the version ci.yml pins.
function golangciTooOld() {
  const v = spawnSync("golangci-lint", ["--version"], { encoding: "utf8" }).stdout ?? "";
  const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const pin = /golangci-lint-action[\s\S]*?version:\s*v(\d+)\.(\d+)/.exec(ci);
  const have = /version (\d+)\.(\d+)/.exec(v);
  if (!pin || !have) return null;
  const older = +have[1] < +pin[1] || (+have[1] === +pin[1] && +have[2] < +pin[2]);
  return older
    ? `golangci-lint ${have[1]}.${have[2]} is older than CI's v${pin[1]}.${pin[2]}`
    : null;
}

let rustEnv = null;
function linuxRustEnv() {
  if (rustEnv) return rustEnv;
  const r = spawnSync("bash", ["Client/scripts/linux-webrtc-toolchain.sh"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) return { error: `${r.stdout}\n${r.stderr}` };
  rustEnv = Object.fromEntries(
    [...r.stdout.matchAll(/^export (\w+)=(.*)$/gm)].map((m) => [m[1], m[2]]),
  );
  return rustEnv;
}

const NOISE = /^(Not implemented: HTMLMediaElement|\s*$)/;
const strip = (t) =>
  t
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .filter((l) => !NOISE.test(l));

// The part of a failed step's output worth reading: vitest's failure section,
// Go's FAIL blocks, or the last lines for everything else.
export function excerpt(text) {
  const lines = strip(text);
  const vi = lines.findIndex((l) => /⎯ (Failed (Tests?|Suites?) \d+|Unhandled Errors?) ⎯/.test(l));
  if (vi >= 0) {
    const part = lines.slice(vi, vi + 70);
    return [...new Set([...part, ...lines.filter((l) => /^\s*(Test Files|Tests)\s/.test(l))])];
  }
  const go = [];
  lines.forEach((l, i) => {
    if (!/^(\s*--- FAIL|panic:|WARNING: DATA RACE|FAIL\s|# [\w./-]+$|\S+\.go:\d+(:\d+)?: )/.test(l))
      return;
    go.push(l);
    for (let j = i + 1; j < lines.length && j <= i + 12 && /^\s{4,}|^\t/.test(lines[j]); j++)
      go.push(lines[j]);
  });
  if (go.length) return [...new Set(go)].slice(0, 80);
  const errs = [];
  lines.forEach((l, i) => {
    if (!/^e: |^error(\[E\d+\])?: |\berror TS\d+:/.test(l)) return;
    errs.push(l);
    for (let j = i + 1; j < lines.length && j <= i + 6 && /^\s+(-->|\||= )/.test(lines[j]); j++)
      errs.push(lines[j]);
  });
  if (errs.length) return [...new Set([...errs.slice(0, 50), ...lines.slice(-8)])];
  return lines.slice(-40);
}

function runStep(s, log) {
  if (s.probe && !onPath(s.probe)) return { skip: s.probe };
  if (s.cmd === "golangci-lint") {
    const old = golangciTooOld();
    if (old) return { skip: old };
  }
  let env = { ...process.env, ...(s.env ?? {}) };
  if (s.rust && !WIN && process.platform === "linux") {
    const tc = linuxRustEnv();
    if (tc.error) return { code: 1, out: tc.error, took: 0 };
    env = { ...env, ...tc };
  }
  let [cmd, args] = [s.cmd, s.args];
  if (WIN && (cmd === "npm" || cmd === "npx")) {
    const cli = npmOnWindows(cmd);
    if (cli) [cmd, args] = [process.execPath, [cli, ...args]];
  }
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    cwd: join(ROOT, s.cwd),
    env,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  appendFileSync(log, `\n--- ${describe(s)}  [${s.cwd}]\n${out}`);
  return { code: r.error ? 1 : (r.status ?? 1), out, took: Date.now() - t0 };
}

// Warn-only locally: there is no PR label here, so a loosened baseline is a
// note that the PR will need the raise-baseline label, never a failure.
function baselineNotes(base) {
  const r = spawnSync(
    process.execPath,
    ["scripts/checks/check-baseline-raises.mjs", "--base", base],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status !== 0) return [`note  baseline check could not run: ${out.split("\n").at(-1)}`];
  if (/no baseline loosened/.test(out)) return [];
  return out.split("\n").map((l) => `note  ${l}`);
}

const secs = (ms) => `${Math.round(ms / 1000)}s`;
const STRICT_EXIT = 3;

/** The closing line and exit code. A skipped tool never reads as a plain
 *  GREEN: callers key on that word. Pure. */
export function verdict({ failed, stacks, skipped, strict = false }) {
  if (failed) return { line: `RED   ${failed} of ${stacks} stack(s) failed`, code: 1 };
  if (skipped.length === 0) return { line: `GREEN ${stacks} stack(s)`, code: 0 };
  const line = `GREEN (incomplete) ${stacks} stack(s); not run here: ${skipped.join("; ")}`;
  return strict
    ? {
        line: `INCOMPLETE ${stacks} stack(s) passed, but not run here: ${skipped.join("; ")}`,
        code: STRICT_EXIT,
      }
    : { line, code: 0 };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error(
      "usage: verify.mjs [--base <ref>] [--only docs,hygiene,server,client,rust,scans] [--all] [--plan] [--strict]",
    );
    return 2;
  }
  const { classify, CAPABILITIES, parseNameStatus } = await import(
    pathToFileURL(join(ROOT, "scripts/ci-select.mjs")).href
  );
  let caps;
  let paths = [];
  let header;
  if (opts.all) {
    caps = Object.fromEntries(CAPABILITIES.map((c) => [c, true]));
    header = "all stacks";
  } else {
    let ch = null;
    try {
      ch = changedPaths(opts.base, parseNameStatus);
    } catch (err) {
      if (!opts.only) throw err;
    }
    paths = ch?.paths ?? [];
    if (paths.length === 0 && !opts.only) {
      console.log(`verify: nothing changed against ${opts.base}; use --all to run everything`);
      return 0;
    }
    caps = paths.length ? classify(paths) : Object.fromEntries(CAPABILITIES.map((c) => [c, false]));
    header = ch ? `${paths.length} changed file(s) vs ${opts.base} (${ch.from})` : "no base";
    if (opts.only) header += `, --only ${opts.only.join(",")}`;
  }
  const stacks = opts.only ?? [
    "docs",
    "hygiene",
    ...(opts.all || caps.server ? ["server"] : caps.changelog ? ["changelog"] : []),
    ...(opts.all || caps.client ? ["client"] : []),
    ...(opts.all || caps.rust ? ["rust"] : []),
    ...(caps.workflows || caps.deps ? ["scans"] : []),
  ];
  const plan = stacks.map((name) => ({
    name,
    steps: stepsFor(name, caps, paths).map((s) => ({ ...s, rust: name === "rust" })),
  }));
  console.log(`verify: ${header} -> ${stacks.join(", ")}`);
  if (opts.plan) {
    if (mergeBase) console.log("  note: scripts/checks/check-baseline-raises.mjs (warn only)");
    for (const st of plan)
      for (const s of st.steps)
        console.log(`  ${st.name}: ${describe(s).slice(0, 150)}${s.probe ? "  [optional]" : ""}`);
    return 0;
  }

  const log = join(
    tmpdir(),
    `owncord-verify-${new Date().toISOString().replace(/[:.]/g, "-")}.log`,
  );
  writeFileSync(log, `verify: ${header}\n`);
  const skipped = new Set();
  let failed = 0;
  for (const st of plan) {
    let took = 0;
    let ran = 0;
    let bad = null;
    for (const [i, s] of st.steps.entries()) {
      const r = runStep(s, log);
      if (r.skip) {
        skipped.add(r.skip);
        continue;
      }
      ran++;
      took += r.took;
      if (r.code !== 0) {
        bad = { i, s, r };
        break;
      }
    }
    if (!bad) {
      console.log(
        `ok    ${st.name.padEnd(9)} ${String(ran).padStart(2)} steps ${secs(took).padStart(5)}`,
      );
      continue;
    }
    failed++;
    const left = st.steps.length - bad.i - 1;
    console.log(
      `FAIL  ${st.name.padEnd(9)} step ${bad.i + 1}/${st.steps.length}: ${describe(bad.s).slice(0, 160)} [${bad.s.cwd}] exit ${bad.r.code}, ${secs(bad.r.took)}`,
    );
    for (const l of excerpt(bad.r.out)) console.log(`  | ${l.slice(0, 300)}`);
    if (left > 0) console.log(`  (${left} later ${st.name} step(s) not run)`);
  }
  if (mergeBase) for (const l of baselineNotes(mergeBase)) console.log(l);
  if (skipped.size) console.log(`skip  ${[...skipped].join("; ")} (CI runs these)`);
  const ciOnly = Object.entries(CI_ONLY)
    .filter(([c]) => caps[c])
    .map(([, v]) => v);
  if (ciOnly.length) console.log(`CI-only, not run here: ${ciOnly.join("; ")}`);
  console.log(`log   ${log}`);
  const end = verdict({
    failed,
    stacks: plan.length,
    skipped: [...skipped],
    strict: opts.strict || process.env.OWNCORD_STRICT === "1",
  });
  console.log(end.line);
  return end.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(`verify: ${err.message}`);
      process.exitCode = 2;
    },
  );
}
