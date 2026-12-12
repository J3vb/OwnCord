#!/usr/bin/env node
// Root command facade (RL-04 / L-04).
//
// One entry point for the checks CI runs, so a contributor does not have to
// know which directory each stack lives in. `node scripts/run.mjs --list`
// prints every task and the exact commands it runs. Add a task name to list
// only that task, for example: node scripts/run.mjs --list check:rust.
// Add --json for a read-only command plan with argument arrays and directories.
//
// Two rules this file exists to keep:
//
//   1. Cross-platform. No `make`, no shell syntax, no `cd &&`. Every step is
//      spawned directly with an explicit `cwd`, so there is no shell to quote
//      for and nothing that behaves differently on Windows.
//   2. The facade orchestrates, it never becomes the only path. Each step
//      prints the command it runs, in the directory it runs it in, so a
//      Go-only contributor can read the output and type those commands
//      instead — and never needs Node to work on the server.
//
// Dependency-free by design: Node's standard library only, like
// .superpowers/render-ledger.mjs. Adding a dependency here would mean
// `npm run check` could not run until `npm install` had.

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";

// On Windows, bypass npm's .cmd shims and launch its JS entry point with Node.
// A shell splits tracked paths containing spaces or metacharacters. Keep the
// argument array intact instead of maintaining a second shell-quoting system.
function npmCliPath(command) {
  const entry = `${command}-cli.js`;
  const candidates = [];
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && basename(npmExecPath) === "npm-cli.js") {
    candidates.push(join(dirname(npmExecPath), entry));
  }
  for (const dir of (process.env.PATH || "").split(";")) {
    if (dir) candidates.push(join(dir.replace(/^"|"$/g, ""), "node_modules", "npm", "bin", entry));
  }
  candidates.push(join(dirname(process.execPath), "node_modules", "npm", "bin", entry));
  return candidates.find((candidate) => existsSync(candidate));
}

/** A step that always runs. `label`, when set, replaces the dumped argv in the
 *  printed banner — used by the chunked prettier steps, whose argument list is
 *  thousands of paths. */
const step = (cmd, args, cwd = ".", label = "", env = undefined) =>
  env ? { cmd, args, cwd, label, env } : { cmd, args, cwd, label };

// Windows: build.rs embeds the Common Controls manifest in the lib's unit-test
// executable only with this set (tauri-build gives it to the app binary only).
// Set for clippy too, so the build script does not rerun between the two.
const WIN_TEST_MANIFEST = WIN ? { OWNCORD_WINDOWS_TEST_MANIFEST: "1" } : undefined;

/**
 * A step that is skipped, with a printed reason, when `probe` is not on PATH.
 * Used for tools CI installs but a contributor may not have: golangci-lint has
 * no wrapper in this repo at all, and sqlc is pinned by Server/sqlc.version.
 */
const optional = (probe, cmd, args, cwd, why) => ({ cmd, args, cwd, probe, why });

/**
 * Tracked and untracked-but-not-ignored files matching `patterns` that exist
 * on disk. shellcheck and actionlint take file lists, and a filesystem glob is
 * wrong: `.claude/worktrees/` holds gitignored copies of the tree that it would
 * happily lint. Untracked files count so a new file is checked before its
 * first `git add`; CI's checkout has none, so CI sees the tracked set.
 */
const tracked = (...patterns) => {
  const r = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", ...patterns],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (r.status !== 0) return [];
  return r.stdout.split("\0").filter((f) => f && existsSync(join(ROOT, f)));
};

// `git diff --exit-code` after regenerating is what `make protocol-verify` and
// `make sqlc-verify` reduce to. Inlined so neither needs make.
const PROTOCOL_VERIFY = [
  step("go", ["run", "./cmd/genprotocol"], "Server"),
  step(
    "git",
    [
      "diff",
      "--exit-code",
      "ws/message_types.go",
      "httperr/codes.go",
      "../Client/src/lib/protocolTypes.ts",
    ],
    "Server",
  ),
];
// The route, table and config-key indexes in docs/. Same shape again: the
// generator rewrites the marked blocks, git reports any drift. cmd/gendocs
// also exits non-zero on its own when a config key is documented nowhere, or
// when it was built without -tags otel,wazero -- the superset build the route
// index is generated from, since /metrics mounts only under otel.
const DOCS_VERIFY = [
  step("go", ["run", "-tags", "otel,wazero", "./cmd/gendocs"], "Server"),
  step(
    "git",
    [
      "diff",
      "--exit-code",
      "../docs/api.md",
      "../docs/schema.md",
      "../docs/server-configuration.md",
    ],
    "Server",
  ),
];
const SQLC_VERIFY = [
  optional(
    "sqlc",
    "sqlc",
    ["generate"],
    "Server",
    "sqlc not on PATH — install the version in Server/sqlc.version",
  ),
  optional("sqlc", "git", ["diff", "--exit-code", "db/dbgen"], "Server", "sqlc not on PATH"),
];

const CHECK_SERVER = [
  step("go", ["build", "./..."], "Server"),
  step("go", ["build", "-tags", "otel", "./..."], "Server"),
  step("go", ["build", "-tags", "wazero", "./..."], "Server"),
  step("go", ["build", "-tags", "otel,wazero", "./..."], "Server"),
  step("go", ["vet", "./..."], "Server"),
  // -timeout 20m matches the CI race step (ci.yml). Go's default is 10m, and
  // `ws` alone took 431 s here, so a slow machine could time out locally on a
  // suite CI passes. D7 of the check-reliability pain-points report.
  step("go", ["test", "-race", "-timeout", "20m", "./..."], "Server"),
  // The whole tree, as ci.yml runs it. This step said `./ws/` ("where lock
  // order varies") until a branch that touched no Server/admin file went red
  // on the CI deadlock leg on an admin test the narrower command never ran.
  step("go", ["test", "-tags", "deadlock", "-count=1", "./..."], "Server"),
  // -count=1 is load-bearing: TestServerBoundariesDocIsCurrent compares a
  // document that lives outside the Server module, so Go's test cache does not
  // record it as an input and `go test -race ./...` above answers a doc-only
  // change from cache. No `-run` filter: `go test -run` exits 0 when the name
  // matches nothing, so a rename would green this forever.
  step("go", ["test", "-count=1", "./cmd/dbinventory/"], "Server"),
  // Same rule, same reason: TestCommunityServicesDocIsCurrent (B5-0) reads
  // docs/architecture/community-services.md, which is outside this module, so
  // the -race run above answers a doc-only edit from cache.
  step("go", ["test", "-count=1", "./migrations/"], "Server"),
  // Same rule, same reason: TestSchemaDocBitMapCoversEveryPermissionBit
  // (B5-8) reads docs/schema.md's permission bit map, outside this module.
  step("go", ["test", "-count=1", "./permissions/"], "Server"),
  optional(
    "golangci-lint",
    "golangci-lint",
    ["run", "./..."],
    "Server",
    "golangci-lint not on PATH — CI pins v2.14.0",
  ),
  ...PROTOCOL_VERIFY,
  ...SQLC_VERIFY,
  ...DOCS_VERIFY,
];

const CHECK_CLIENT = [
  step("node", ["--test", "scripts/checks/check-tauri-versions.test.mjs"]),
  step("node", ["scripts/checks/check-tauri-versions.mjs"]),
  step("npm", ["run", "typecheck"], "Client"),
  // The shipped build's project: no Node types, so a Node global in src/ that
  // the test-inclusive typecheck above accepts fails here, as it does in CI's
  // desktop build.
  step("npm", ["run", "typecheck:build"], "Client"),
  // ARCH-10 stage 1: the admin panel is Server-owned, so no tsconfig under
  // Client/ covers it. This is a shrink-only checkJs ratchet over
  // Server/admin/static/js, run from Client/ because that is where the
  // TypeScript compiler and the script live.
  step("npm", ["run", "check:admin-types"], "Client"),
  step("npm", ["run", "lint"], "Client"),
  step("npm", ["run", "knip"], "Client"),
  step("npm", ["run", "knip:prod"], "Client"),
  // D6: the CI job that runs this on every PR (client-check) mirrors ci.yml, so
  // the nightly mutation union check cannot drift unnoticed.
  step("node", ["scripts/check-mutation-shards.mjs"], "Client"),
  step(
    "node",
    [
      "--test",
      "scripts/aggregate-mutation-shards.test.mjs",
      "scripts/list-mutation-shards.test.mjs",
      "scripts/pack-mutation-shards.test.mjs",
    ],
    "Client",
  ),
  // D1: the quarantine list is what keeps a known-flaky required test out of
  // the run. Both halves are self-tested, like the count and migration
  // matchers: the audit, and the pattern the Playwright configs actually apply.
  step("node", ["--test", "scripts/check-quarantine.test.mjs"], "Client"),
  step("node", ["scripts/check-quarantine.mjs"], "Client"),
  // Every e2e spec must be selected by some Playwright project.
  step("node", ["--test", "scripts/check-e2e-specs.test.mjs"], "Client"),
  step("node", ["scripts/check-e2e-specs.mjs"], "Client"),
  // The parity run's skip budget, applied to merged shard reports.
  step("node", ["--test", "scripts/skip-budget-shards.test.mjs"], "Client"),
  step("node", ["--test", "scripts/check-artifact-size.test.mjs"], "Client"),
  step(
    "node",
    ["--test", "scripts/perf-stats.test.mjs", "scripts/analyze-perf.test.mjs"],
    "Client",
  ),
  step("npm", ["run", "test:coverage"], "Client"),
  // B7-7 bundle budgets: scratch --manifest build (dist-budget/, never the
  // shipped dist/) then the gate. Node zlib, not the gzip CLI, so it runs
  // identically on every platform — no optional() probe needed. Outside CI the
  // gate also prints the growth against origin/dev as a warning.
  step("node", ["--test", "scripts/bundle-budget.test.mjs"], "Client"),
  step("npm", ["run", "build:budget"], "Client"),
  step("npm", ["run", "check:budgets"], "Client"),
];

// Matches ci.yml's Rust Unit Tests job exactly: --lib for tests, --all-targets
// for clippy. They differ deliberately; do not "align" them.
const CHECK_RUST = [
  step("cargo", ["fmt", "--all", "--", "--check"], "Client/src-tauri"),
  step("cargo", ["test", "--lib"], "Client/src-tauri", "", WIN_TEST_MANIFEST),
  step("cargo", ["test", "-p", "owncord-parse"], "Client/src-tauri"),
  step(
    "cargo",
    ["clippy", "--all-targets", "--", "-D", "warnings"],
    "Client/src-tauri",
    "",
    WIN_TEST_MANIFEST,
  ),
  step(
    "cargo",
    ["clippy", "-p", "owncord-parse", "--all-targets", "--", "-D", "warnings"],
    "Client/src-tauri",
  ),
  step(
    "cargo",
    [
      "check",
      "--locked",
      "--bins",
      "--manifest-path",
      "crates/owncord-parse/fuzz/Cargo.toml",
      "--target-dir",
      "target/fuzz-check",
    ],
    "Client/src-tauri",
  ),
];

// RL-07. FINDINGS.md is not tracked, so there is no committed rendering to
// drift — the gate is that generation must succeed. Rendering subsumes
// `--check`: main() validates and exits 1 on a schema problem before it writes.
// It also leaves the contributor a readable copy, which is the point of running
// it locally. CI additionally renders twice and compares, to prove the output
// is a pure function of the ledger; that needs a temp path, so it lives in
// ci.yml rather than here.
// `step`, not `optional`: this file is itself Node, so probing for it is theatre.
// The --base step compares with origin/dev's ledger at the merge base: nothing
// removed, no id given to a second finding. ci.yml compares with the PR's base.
const LEDGER_VERIFY = [
  step("node", [".superpowers/render-ledger.mjs", "--selftest"], "."),
  step("node", [".superpowers/render-ledger.mjs", "--check", "--base", "origin/dev"], "."),
  step("node", [".superpowers/render-ledger.mjs"], "."),
];

// Fast and dependency-free, so it goes first: a dangling citation should not
// wait behind ten minutes of -race. ci.yml's Docs & Ledger Consistency job runs
// this list, so the local run and CI cannot drift; scripts/run.test.mjs fails
// when ci.yml runs a Node self-test that no task here carries.
const CHECK_DOCS = [
  // A reference document that cites a path which no longer exists reads fine
  // and proves nothing. This ran inside Server/migrations' doc gate until the
  // change selector landed: the paths cited are mostly under Client/ and docs/,
  // and a diff confined to those selects no server job, so the gate was skipped
  // by exactly the pull requests most likely to break it. Self-tested first,
  // for the same reason the count and migration matchers are.
  step("node", ["--test", "scripts/checks/check-doc-citations.test.mjs"], "."),
  step("node", ["scripts/checks/check-doc-citations.mjs"], "."),
  // OC-0395. A shipped migration is immutable: migrate.go tracks one by
  // filename and keeps no content hash, so editing it changes nothing for any
  // installation that already applied it. Nothing else can see that — a fresh
  // database applies the new text and every test passes. `step`, not
  // `optional`: it is Node, and this file is Node.
  step("node", ["--test", "scripts/checks/check-migrations.test.mjs"], "."),
  step("node", ["scripts/checks/check-migrations.mjs"], "."),
  // Plan and ticket ids in code comments only go down: see docs/code-style.md,
  // "Comments". Node with no dependencies, so it sits with the other matchers.
  step("node", ["--test", "scripts/checks/check-comment-ids.test.mjs"], "."),
  step("node", ["scripts/checks/check-comment-ids.mjs"], "."),
  // The vendored LiveKit patch doc lists every OWNCORD-PATCH marker in the crate.
  step("node", ["--test", "scripts/checks/check-vendor-patches.test.mjs"], "."),
  // Its upstream comparison needs the network and runs in Rust Unit Tests
  // (CI_ONLY_NODE_STEPS); the self-test runs here.
  step("node", ["--test", "scripts/checks/check-vendor-upstream.test.mjs"], "."),
  // Offline self-tests of scripts that otherwise run only at night or at tag
  // time, some against the real docs/STATUS.md and CHANGELOG.md.
  step("node", ["--test", "Server/scripts/k6/ws-load.test.mjs"], "."),
  step("node", ["--test", "Server/scripts/bench/bench-gate.test.mjs"], "."),
  step("node", ["--test", "scripts/release/verify-gate-evidence.test.mjs"], "."),
  step("node", ["--test", "scripts/release/verify-nightly-drills.test.mjs"], "."),
  step("node", ["--test", "scripts/release/verify-release-status.test.mjs"], "."),
  step("node", ["--test", "scripts/release/verify-client-updater-signatures.test.mjs"], "."),
  step(
    "node",
    [
      "--test",
      "scripts/release/verify-release-notes.test.mjs",
      "scripts/release/release-page-notes.test.mjs",
    ],
    ".",
  ),
  step("node", ["--test", "scripts/merge-ledger.test.mjs"], "."),
  step("node", ["--test", "scripts/checks/osv-pr-diff.test.mjs"], "."),
  step("node", ["--test", "scripts/checks/osv-stale-ignores.test.mjs"], "."),
  step("node", ["--test", "scripts/checks/osv-shipped.test.mjs"], "."),
  step("node", ["--test", "scripts/ci/ci-cost-report.test.mjs"], "."),
  step(
    "node",
    [
      "--test",
      "scripts/ci/ci-rerun.test.mjs",
      "scripts/ci/retry.test.mjs",
      "scripts/ci/playwright-install.test.mjs",
      "scripts/ci/robolectric-prefetch.test.mjs",
    ],
    ".",
  ),
  step("node", ["--test", "scripts/ci/fuzz-ci.test.mjs"], "."),
  // The crash and readiness rules of the nightly Android emulator smoke.
  step("node", ["--test", "scripts/ci/android-smoke.test.mjs"], "."),
  ...LEDGER_VERIFY,
];

// D8 of the check-reliability pain-points report: `npx prettier --check .`
// walks the FILESYSTEM, not the tracked set, so it fails on a git-excluded
// agent file (`.opencode/plugins/fm-busy-state.js` here) and walked the ~23 GB
// `Client/src-tauri/target/` that only a nested .gitignore excludes. The
// tracked set is the only correct list, as it already is for shellcheck and
// actionlint above. `--ignore-unknown` is required when paths are named
// explicitly: the directory walk only visits known extensions, but an explicit
// `.sql`/`.sh`/`.toml` path with no inferred parser is a fatal error. Prettier
// still honours `.prettierignore` for explicitly-passed files, so the generated
// and frozen paths there stay excluded.
//
// Chunked because the tracked list is ~100 KB of paths. Windows caps a spawned
// command line at ~8 KB, so there the list is split into several
// `prettier --check` calls; on POSIX ARG_MAX is ~2 MB and the single call is
// both correct and faster than many Node startups. `--ignore-unknown` lets a
// chunk that lands on only extensionless paths pass rather than erroring.
const PRETTIER_CHUNK = WIN ? 6000 : 100000;
const PRETTIER_TRACKED = (() => {
  const files = tracked();
  // A git that cannot list the tree must not silently drop the gate: fall back
  // to the old filesystem walk (which still honours .prettierignore) so the
  // step fails or passes on the real tree rather than vanishing.
  if (files.length === 0) return [step("npx", ["prettier", "--check", "."], ".")];
  const chunks = [];
  let batch = [];
  let len = 0;
  for (const f of files) {
    if (batch.length > 0 && len + f.length + 1 > PRETTIER_CHUNK) {
      chunks.push(batch);
      batch = [];
      len = 0;
    }
    batch.push(f);
    len += f.length + 1;
  }
  if (batch.length > 0) chunks.push(batch);
  const label = (i) => (chunks.length > 1 ? ` (chunk ${i + 1}/${chunks.length})` : "");
  return chunks.map((b, i) =>
    step("npx", ["prettier", "--check", "--ignore-unknown", ...b], ".", `Prettier${label(i)}`),
  );
})();

// Repository-wide formatting and script/workflow lint (RL-19 / L-13, S-05).
//
// No `gofmt -l` step here on purpose: `gofmt -l` prints offenders and still
// exits 0, so it cannot fail a build. Go formatting is enforced by the
// `formatters` block in Server/.golangci.yml, which runs inside the pinned
// Lint check, and by .githooks/pre-commit on staged files.
const CHECK_HYGIENE = [
  ...PRETTIER_TRACKED,
  step("node", ["--test", "scripts/run.test.mjs"], "."),
  step("node", ["--test", "scripts/ci/protocol-n1-compat.test.mjs"], "."),
  optional(
    "shellcheck",
    "shellcheck",
    tracked("*.sh", ".githooks/pre-commit", ".githooks/pre-push"),
    ".",
    "shellcheck not on PATH — no clean Windows install; CI runs it",
  ),
  optional(
    "actionlint",
    "actionlint",
    tracked(".github/workflows/*.yml"),
    ".",
    "actionlint not on PATH — no clean Windows install; CI runs it",
  ),
  // L-16. actionlint validates expression syntax and action inputs; it has no
  // concept of who a condition admits or how long a job may run. This asserts
  // the guards on workflows that spend. `step`, not `optional`: it is Node, and
  // this file is Node. It lives in check:hygiene so it runs inside the pinned
  // Repository Hygiene job rather than needing a new required check.
  step("node", ["--test", "scripts/checks/check-workflow-guards.test.mjs"], "."),
  step("node", ["scripts/checks/check-workflow-guards.mjs"], "."),
  // OC-0397 / R-09. A job in release.yml that pushes an image or cuts a
  // GitHub Release must carry `environment: release`, or it publishes with
  // no required-reviewer approval. Same rationale as the guard check above:
  // Node checking Node, run here so it rides the pinned Repository Hygiene
  // job instead of a new required check.
  step("node", ["--test", "scripts/release/check-release-environment.test.mjs"], "."),
  step("node", ["scripts/release/check-release-environment.mjs"], "."),
  // OC-0448. Execute the release verification/promotion shell with a fake
  // registry and assert that no release tag moves before verification passes.
  step("node", ["--test", "scripts/release/check-release-docker.test.mjs"], "."),
  step("node", ["--test", "tools/mcp-introspect/transport.test.mjs"], "."),
  // Claude Code Bash hook: `cd` in compounds and `.env` reads.
  step("node", ["--test", "scripts/claude-hook.test.mjs"], "."),
  // B7-2 / RL-17. `engine-strict=true` makes `engines` a hard failure but does
  // not narrow it: `>=24` admitted the owner's Node 26 while CI ran 24 and
  // nothing failed. `Client/.nvmrc` is the source of truth and this asserts
  // every other statement of the version agrees with it. Same rationale as the
  // two checks above: Node checking Node, run here so it rides the pinned
  // Repository Hygiene job instead of a new required check.
  step("node", ["--test", "scripts/checks/check-node-policy.test.mjs"], "."),
  step("node", ["scripts/checks/check-node-policy.mjs"], "."),
  // The change selector decides which of the OTHER jobs run at all, so a wrong
  // rule here is a test that silently did not execute — the same shape of
  // failure as the two guards above, and for the same reason it is self-tested
  // on every PR rather than only at release. `ci-select.mjs` cannot check
  // itself: its own path selects every capability, so this step always runs.
  step("node", ["--test", "scripts/ci-select.test.mjs"], "."),
  // WP 0-5. weekly-supply-chain.yml repeats ci.yml's supply-chain steps; this
  // fails when their pins or lockfile list drift apart.
  step("node", ["--test", "scripts/checks/check-supply-chain-sync.test.mjs"], "."),
  // The test-duplication ratchet itself runs per changed target in the
  // ci-check skill and over the whole tree in ci.yml; its self-test is cheap.
  step("node", ["--test", "scripts/checks/check-test-duplication.test.mjs"], "."),
  // The baseline-raise rule runs in baseline-label.yml; its self-test, which
  // also reads every listed baseline in the real tree, rides this job.
  step("node", ["--test", "scripts/checks/check-baseline-raises.test.mjs"], "."),
  // weekly-flake-hunt.yml plans its legs and judges their reports with this
  // script; the workflow blocks nothing, so its self-test rides this job.
  step("node", ["--test", "scripts/checks/flake-hunt.test.mjs"], "."),
  // The ci-check skill's verdict line and flake matcher.
  step("node", ["--test", ".claude/skills/ci-check/scripts/ci-check.test.mjs"], "."),
];

// Every check, in the order `check` has always run them. release:preflight
// reuses this instead of respelling the same five spreads, so the two lists
// cannot silently drift apart.
const CHECK_ALL = [
  ...CHECK_DOCS,
  ...CHECK_HYGIENE,
  ...CHECK_SERVER,
  ...CHECK_CLIENT,
  ...CHECK_RUST,
];

const TASKS = {
  bootstrap: [
    step("npm", ["ci"], "."),
    step("npm", ["ci"], "Client"),
    step("npm", ["ci"], "tools/mcp-introspect"),
  ],
  "check:server": CHECK_SERVER,
  "check:client": CHECK_CLIENT,
  "check:rust": CHECK_RUST,
  "check:docs": CHECK_DOCS,
  "check:hygiene": CHECK_HYGIENE,
  check: CHECK_ALL,
  generate: [
    step("go", ["run", "./cmd/genprotocol"], "Server"),
    optional(
      "sqlc",
      "sqlc",
      ["generate"],
      "Server",
      "sqlc not on PATH — install the version in Server/sqlc.version",
    ),
    // After sqlc: gendocs compiles the api package, which imports db/dbgen.
    step("go", ["run", "-tags", "otel,wazero", "./cmd/gendocs"], "Server"),
    // The shape table reads the hand-written payload types, not the generated ones.
    step("npm", ["run", "gen:wire"], "Client"),
  ],
  format: [
    step("npx", ["prettier", "--write", "."], "."),
    optional("gofmt", "gofmt", ["-w", "."], "Server", "gofmt not on PATH"),
    step("cargo", ["fmt", "--all"], "Client/src-tauri"),
  ],
  "release:preflight": [...CHECK_ALL, step("npm", ["run", "build"], "Client")],
};

// Resolve against PATH directly instead of shelling out to `where`/`command`.
// Both probes were unreliable: `where.exe` lives in C:\WINDOWS\System32, which a
// Git Bash PATH does not always contain (it can carry only the subdirectories),
// and a probe that cannot start reports "not installed" for a tool that is. That
// turned every optional() step into a permanent SKIP on Windows.
function onPath(cmd) {
  const exts = WIN ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  const dirs = (process.env.PATH || "").split(WIN ? ";" : ":");
  return dirs.some((dir) => dir && exts.some((ext) => existsSync(join(dir, cmd + ext))));
}

const STRICT_DEFAULT_TASKS = new Set(["release:preflight"]);
const STRICT_EXIT = 3;

/**
 * Whether skipped optional tools should fail `name`. --no-strict wins over
 * everything, then --strict and OWNCORD_STRICT=1, then the per-task default.
 */
export function resolveStrict(name, { strict = false, noStrict = false, env = process.env } = {}) {
  if (noStrict) return false;
  return strict || env.OWNCORD_STRICT === "1" || STRICT_DEFAULT_TASKS.has(name);
}

/** The closing report of a task whose steps all passed. `skipped` lists the
 *  probes of optional steps that did not run. Pure: returns what to print. */
export function summarise(name, skipped, { strict = false, noStrict = false } = {}) {
  const missing = [...new Set(skipped)];
  if (missing.length === 0) return { code: 0, stdout: `\n${name}: passed`, stderr: "" };
  if (strict) {
    return {
      code: STRICT_EXIT,
      stdout: "",
      stderr: `\n${name}: INCOMPLETE, ${missing.join(", ")} not installed. Install them, or CI is the only place these checks run.`,
    };
  }
  if (noStrict && STRICT_DEFAULT_TASKS.has(name)) {
    return {
      code: 0,
      stdout: `\n${name}: passed, but INCOMPLETE (--no-strict): ${missing.join(", ")} skipped. Do not release on this result.`,
      stderr: "",
    };
  }
  return {
    code: 0,
    stdout: `\n${name}: passed, with ${missing.join(", ")} skipped (not installed). CI runs them.`,
    stderr: "",
  };
}

function runTask(name, options = {}) {
  const steps = TASKS[name];
  const describe = (s) => (s.label ? `${s.cmd} ${s.label}` : `${s.cmd} ${s.args.join(" ")}`);
  const skipped = [];
  for (const s of steps) {
    if (s.probe && !onPath(s.probe)) {
      console.log(`\n--- SKIP  ${describe(s)}  (${s.why})`);
      skipped.push(s.probe);
      continue;
    }
    const where = s.cwd === "." ? "" : `  [in ${s.cwd}]`;
    console.log(`\n--- ${describe(s)}${where}`);
    const cwd = join(ROOT, s.cwd);
    const attempt = `${describe(s)}${where || "  [in repository root]"}`;
    if (!existsSync(cwd)) {
      console.error(`\nFAILED: ${attempt}: working directory does not exist (${cwd}).`);
      return 1;
    }
    const npmCommand = WIN && (s.cmd === "npm" || s.cmd === "npx");
    const npmCli = npmCommand ? npmCliPath(s.cmd) : undefined;
    if (npmCommand && !npmCli) {
      console.error(
        `\nFAILED: ${attempt}: cannot locate ${s.cmd}'s JavaScript CLI. Install npm on PATH.`,
      );
      return 1;
    }
    const r = spawnSync(npmCli ? process.execPath : s.cmd, npmCli ? [npmCli, ...s.args] : s.args, {
      cwd,
      stdio: "inherit",
      shell: false,
      env: s.env ? { ...process.env, ...s.env } : process.env,
    });
    if (r.error && r.error.code !== "ENOENT") {
      console.error(`\nFAILED: ${attempt} could not be started: ${r.error.code}`);
      return 1;
    }
    if (r.error && r.error.code === "ENOENT") {
      console.error(`\nFAILED: ${attempt}: executable is not installed or not on PATH.`);
      return 1;
    }
    if (r.status !== 0) {
      console.error(`\nFAILED: ${describe(s)}${where} exited ${r.status}`);
      return r.status ?? 1;
    }
  }
  const report = summarise(name, skipped, options);
  if (report.stdout) console.log(report.stdout);
  if (report.stderr) console.error(report.stderr);
  return report.code;
}

// Return an exit code so piped stdout/stderr can drain before Node exits.
function main(rawArgv) {
  let argv = rawArgv;
  let strict = false;
  let noStrict = false;
  const head = rawArgv[0];
  if (head !== "--help" && head !== "-h" && head !== "--list") {
    argv = rawArgv.filter((a) => a !== "--strict" && a !== "--no-strict");
    strict = rawArgv.includes("--strict");
    noStrict = rawArgv.includes("--no-strict");
  }
  const arg = argv[0];
  const usage =
    "usage: node scripts/run.mjs --list [task] [--json]\n" +
    "       node scripts/run.mjs <task> [--strict | --no-strict]\n" +
    "       node scripts/run.mjs --help";
  const strictHelp =
    "\n\n--strict (or OWNCORD_STRICT=1): a task that skipped an optional tool exits 3 with\n" +
    "  '<task>: INCOMPLETE' instead of passing. release:preflight is strict by default;\n" +
    "  --no-strict opts out and prints a loud incomplete-result line.";
  function usageError() {
    console.error(usage);
    return 2;
  }
  function requireTask(name) {
    if (!Object.hasOwn(TASKS, name)) {
      console.error(`unknown task: ${name}\nknown: ${Object.keys(TASKS).join(", ")}`);
      return false;
    }
    return true;
  }
  if (arg === "--help" || arg === "-h") {
    if (argv.length !== 1) return usageError();
    console.log(`${usage}${strictHelp}\n\nTasks: ${Object.keys(TASKS).join(", ")}`);
    return 0;
  }
  if (!arg || arg === "--list") {
    const options = argv.slice(1);
    const names = options.filter((value) => value !== "--json");
    if (names.length > 1 || options.filter((value) => value === "--json").length > 1) {
      return usageError();
    }
    const selected = names[0];
    if (selected !== undefined && !requireTask(selected)) return 2;
    const entries = selected === undefined ? Object.entries(TASKS) : [[selected, TASKS[selected]]];
    if (options.includes("--json")) {
      console.log(JSON.stringify(Object.fromEntries(entries), null, 2));
      return 0;
    }
    for (const [name, steps] of entries) {
      console.log(`\n${name}`);
      for (const s of steps) {
        const where = s.cwd === "." ? "" : `   (in ${s.cwd})`;
        const label = s.label ? `${s.cmd} ${s.label}` : `${s.cmd} ${s.args.join(" ")}`;
        console.log(`  ${s.probe ? "[optional] " : ""}${label}${where}`);
      }
    }
    console.log("");
    return 0;
  }
  if (argv.length !== 1 || arg.startsWith("-") || (strict && noStrict)) return usageError();
  if (!requireTask(arg)) return 2;
  if (!existsSync(join(ROOT, "Server")) || !existsSync(join(ROOT, "Client"))) {
    console.error("run this from the repository root");
    return 2;
  }
  return runTask(arg, { strict: resolveStrict(arg, { strict, noStrict }), noStrict });
}

// Run only as the entry point, so tests can import the helpers. Real paths, and
// no case on Windows, so a symlinked checkout or a lower-case drive letter
// still runs instead of exiting 0 having done nothing.
function isEntryPoint() {
  if (!process.argv[1]) return false;
  const norm = (p) => {
    const real = realpathSync(resolve(p));
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return norm(process.argv[1]) === norm(fileURLToPath(import.meta.url));
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
