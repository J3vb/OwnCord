#!/usr/bin/env node
// Decide which CI jobs a change needs, from the set of paths it changes.
//
//   node scripts/ci-select.mjs --paths-file <file> [--out <file>]
//   node scripts/ci-select.mjs --all [--reason <text>] [--out <file>]
//
// Emits one `key=true|false` line per capability. The workflow turns those into
// job conditions, so a capability that is false SKIPS a job and a capability
// that is true RUNS it.
//
// ─── Why a hand-written classifier rather than a paths-filter action ────────
// Every gate in this repository is self-tested on every PR (check-migrations,
// check-doc-citations, npm-audit-gate, verify-gate-evidence), because a gate whose
// own logic is never exercised rots silently. The selection rules ARE a gate —
// a wrong `false` here stops tests from running — so they live in a pure
// function with a unit suite next to them (scripts/ci-select.test.mjs) rather
// than in an action's configuration.
//
// ─── The safety rule ────────────────────────────────────────────────────────
// Selection may only ever be wrong in the direction of running MORE jobs.
// Anything unrecognised, and any failure to obtain a diff at all, selects every
// capability. A false `false` is a test that silently did not run; a false
// `true` is a few wasted minutes.
//
// ─── Traced cross-boundary dependencies ─────────────────────────────────────
// These are files that a test in ANOTHER component reads, so the component that
// owns the test must run even though nothing under it moved. Each entry was
// read off the source, not guessed:
//
//   Server reads outside Server/:
//     protocol/schema.json                     api/absence_contract_test.go
//     docs/schema.md                           permissions/schema_doc_test.go
//     docs/api.md                              cmd/gendocs (gendocs blocks)
//     docs/server-configuration.md             cmd/gendocs (gendocs blocks)
//     docs/architecture/server-boundaries.md   cmd/dbinventory/doc_test.go
//     docs/architecture/community-services.md  migrations/community_services_doc_test.go
//     Client/src/lib/types.ts                  permissions/schema_doc_test.go
//     Client/src-tauri/tauri.conf.json         updater/tauri_key_contract_test.go
//     .superpowers/findings-ledger.json        cmd/smoke/drills.go (go run ./cmd/smoke)
//     Client/tests/e2e/scripts/install-livekit.mjs  docker_image_test.go (LiveKit pin)
//     Client/voice-join-budget.json            docker_image_test.go (LiveKit pin)
//     CHANGELOG.md                             admin/changelog_bundle_test.go
//                                              (the `changelog` capability runs
//                                              only that test; see CHANGELOG_PATH)
//
//   Client reads outside Client/:
//     docs/api.md                              tests/contract/api-profile-route.test.ts
//     Server/ws/ready_capabilities.go          tests/contract/ready-capabilities.test.ts
//     Server/api/batch_handler.go              tests/contract/batch-allow-list.test.ts
//     Server/api/router_health.go              tests/contract/e2eHandshakeMocks.test.ts
//     Server/admin/support_event_codes*.go,    src/lib/diagnostics/eventCodes.test.ts
//       Server/admin/support_redaction.go,
//       docs/architecture/client-diagnostics.md
//     docs/architecture/platform-contracts.md  tests/unit/platform-contracts-counts.test.ts
//     Server/admin/static/ (all of it)         tests/contract/server-admin-*.test.ts
//     Server/admin/testdata/settings-schema.json  tests/helpers/adminPanelFetch.ts
//     Server/invitepage/static/                tests/contract/server-admin-invite-page.test.ts
//     CHANGELOG.md                             bundled by vite.config.ts (About tab)
//     protocol/schema.json                     src/lib/protocolTypes.ts is generated from it
//
//   Rust reads outside Client/src-tauri/:
//     Server/safefetch/testdata/classify_vectors.json  external_content.rs's tests
//     Client/scripts/linux-webrtc-toolchain.sh         rust-tests / tauri-build run it
//     Client/scripts/check-glibc-floor.sh              rust-tests runs its --selftest
//     Client/scripts/check-nvenc-linked.sh             tauri-build runs it on the built binary
//     Client/package.json, package-lock.json,          rust-tests installs the client npm tree
//       .npmrc, patches/                               and loads livekit-client from it
//     Client/tests/e2e/support/process.ts,             the native-voice interop spec and its
//       scripts/check-quarantine.mjs,                  Playwright config import or read them
//       tests/e2e/quarantine.json
//     Client/tests/e2e/scripts/install-livekit.mjs     rust-tests runs it for the interop test
//
//   Browser (mocked Playwright) reads outside its prefixes:
//     Client/src-tauri/tauri.conf.json         tests/e2e/stream-popout.spec.ts (app CSP)
//
// scripts/ci-select.test.mjs scans the test trees for literal reads of
// repository paths and fails when one of them does not select the job that
// runs the reading test, so a new cross-component read has to land here too.
//
// The two architecture docs are the trap this table exists for: they are
// Markdown, so a docs-only rule would skip them, and the Go tests that read
// them run with -count=1 precisely because Go's test cache cannot see an input
// outside the module.

import { readFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Every capability the workflow can gate a job on. */
export const CAPABILITIES = [
  "server", // Server Build & Test (both OS legs), Server Deadlock & Tag Tests, Server Race Tests, Server Coverage Floor
  "client", // Client Static Checks, Client Unit Tests (both zones), Node policy
  "rust", // Rust Unit Tests, Client Rust checks (Windows)
  "livekitvendor", // the vendored crates' patch tests, a step inside Rust Unit Tests
  "browser", // Client E2E (Playwright) + Client E2E (parity subset) + Client E2E (Deck)
  "integration", // Client E2E (real server and media) + Admin Panel E2E
  "native", // Client E2E (Windows native), its app, installer and Rust jobs
  "webclient", // Client E2E (web portal against a real server and LiveKit)
  "workflows", // Workflow Security Lint (zizmor over .github/workflows/ and .github/actions/)
  "deps", // Supply-chain Scan (osv-scanner + cargo-deny over the lockfiles)
  "permissions", // the permissions.ts mutation hotspot step inside Client Static Checks
  "changelog", // TestBundledChangelog alone, without the race legs (see CHANGELOG_PATH)
  "android", // Android APK (signed arm64 build of the client, uploaded as an artifact)
];

/** Server paths outside the Client/Server pair that a Server test reads. */
const SERVER_READS_OUTSIDE = new Set([
  "protocol/schema.json",
  // The three documents `make docs-verify` regenerates and compares. Leaving
  // any one out means a hand-edit to it merges without cmd/gendocs ever
  // running, which is the drift the gate exists to catch.
  "docs/schema.md",
  "docs/api.md",
  "docs/server-configuration.md",
  "docs/architecture/server-boundaries.md",
  "docs/architecture/community-services.md",
  "Client/src/lib/types.ts",
  "Client/src-tauri/tauri.conf.json",
  ".superpowers/findings-ledger.json",
  // GENERATED from protocol/schema.json, but asserted from the Server side:
  // `make protocol-verify` regenerates Server/ws/message_types.go,
  // Server/httperr/codes.go and this file and fails on drift, so editing, deleting or renaming this path has to
  // run the server job. The Go half needs no entry — it lives under Server/,
  // which already selects the job.
  "Client/src/lib/protocolTypes.ts",
  // Server/docker_image_test.go checks the LiveKit version pinned in each.
  "Client/tests/e2e/scripts/install-livekit.mjs",
  "Client/voice-join-budget.json",
]);

/**
 * The admin panel embeds a copy of CHANGELOG.md's released sections, and
 * TestBundledChangelog fails when a release moves notes under a version
 * heading without refreshing it. That one test is the server's only reader of
 * the file. A changelog edit selects `changelog` rather than `server`: the
 * required ubuntu server leg then runs that one test alone (its "Changelog
 * gate" step) and Server Lint & Invariants reports it early. Almost every
 * client PR adds a changelog line, and `server` would put both 30-35 minute
 * race legs on each of them for a test that takes under a second.
 */
const CHANGELOG_PATH = "CHANGELOG.md";

/** Client paths outside Client/ that a Client test reads. */
const CLIENT_READS_OUTSIDE = new Set([
  "protocol/schema.json",
  "docs/api.md",
  "docs/architecture/platform-contracts.md",
  "Server/admin/static/index.html",
  "Server/ws/ready_capabilities.go",
  "Server/api/batch_handler.go",
  "Server/api/router_health.go",
  "Server/admin/support_redaction.go",
  "docs/architecture/client-diagnostics.md",
  // The settings schema the admin panel's contract tests answer GET /settings/schema with.
  "Server/admin/testdata/settings-schema.json",
  // Built into the About tab and the What's new dialog, and parsed by
  // tests/unit/whats-new-changelog.test.ts.
  "CHANGELOG.md",
]);

/**
 * eventCodes.test.ts reads every Server/admin/support_event_codes*.go file, so
 * a new file in that family is an input before anyone lists it.
 */
const CLIENT_READS_OUTSIDE_PREFIXES = ["Server/admin/support_event_codes"];

/** Paths outside Client/src-tauri/ that a Rust test reads or runs. */
const RUST_READS_OUTSIDE = new Set([
  // The C-09 classifier corpus: Server/safefetch's Go tests and the desktop
  // broker's Rust tests (external_content.rs) both read it at run time. A
  // vector added in a server-only PR must still run the Rust suite, or the
  // corpus looks like a shared gate and only one side is ever checked.
  "Server/safefetch/testdata/classify_vectors.json",
  // The Linux native-voice build scripts. `Client/` selects client/browser/
  // integration/native, but NOT rust — so editing the toolchain installer, whose
  // only consumer is the rust-tests job (`bash ../scripts/linux-webrtc-toolchain.sh`)
  // and the tauri-build Linux legs, could merge with the Rust suite never
  // running against it. Same class as the corpus above: a shared input that
  // only one component actually exercises.
  "Client/scripts/linux-webrtc-toolchain.sh",
  "Client/scripts/check-glibc-floor.sh",
  "Client/scripts/check-nvenc-linked.sh",
  // rust-tests runs `npm ci` in Client/ and the interop spec loads
  // livekit-client's UMD build and E2EE worker from Client/node_modules, so the
  // manifests, the npm config and the patch-package patches decide which SDK
  // the Rust peer is tested against.
  "Client/package.json",
  "Client/package-lock.json",
  "Client/.npmrc",
  // The livekit-server binary the interop test runs against.
  "Client/tests/e2e/scripts/install-livekit.mjs",
  // Imported by the interop spec and its Playwright config.
  "Client/tests/e2e/support/process.ts",
  "Client/scripts/check-quarantine.mjs",
  "Client/tests/e2e/quarantine.json",
]);

/**
 * The vendored crates and the lockfile they resolve through. A step
 * inside rust-tests, not a job: `cargo test --lib` there covers the root
 * package only, so the patched crate's own tests run in their own step, against
 * the root lockfile, when either input moves. The compare of every vendored
 * crate with its package runs on the same selection.
 */
const VENDOR_PREFIX = "Client/src-tauri/vendor/";
const LIVEKIT_VENDOR_PATHS = new Set(["Client/src-tauri/Cargo.lock"]);

/**
 * The native-voice interop suite. Its only runner is the rust-tests job
 * (`npm run test:e2e:native-voice`, after the crate is built), and the generic
 * `Client/` prefix selects client/browser/integration/native but NOT rust — so
 * a change here would merge with the one job that runs it skipped, a fix that
 * looks tested and never ran. A prefix rather than exact paths: a new spec or
 * support file under the directory must select the job too.
 */
const RUST_HARNESS_PREFIXES = [
  "Client/tests/e2e/native-voice/",
  "Client/tests/e2e/config/playwright.config.native-voice.ts",
  "Client/tests/e2e/config/clientRoot.ts",
  // patch-package rewrites livekit-client during `npm ci`; the interop spec
  // loads that patched build.
  "Client/patches/",
];

/**
 * The mocked Playwright suite runs the TS app under a vite server and never
 * loads the crate, but stream-popout.spec.ts applies the app CSP read from this
 * file and asserts what it blocks.
 */
const BROWSER_READS_SRC_TAURI = new Set(["Client/src-tauri/tauri.conf.json"]);

/**
 * What the browser portal suite (`npm run test:e2e:web`) exercises: the
 * client source that becomes the bundle, the two build configs, the suite and
 * its server harness, the embedded-bundle directory and the portal handler. It
 * is narrower than the `Client/` prefix on purpose: the job builds a bundle
 * plus a server and starts LiveKit, so a test-only or Rust-only change does
 * not spend it. The LiveKit installer is listed because the voice case needs
 * the binary it fetches.
 */
const WEBCLIENT_PREFIXES = [
  "Client/src/",
  "Client/public/",
  "Client/index.html",
  "Client/package.json",
  "Client/package-lock.json",
  "Client/vite.config",
  "Client/tsconfig",
  "Client/tests/e2e/config/playwright.config.web.ts",
  "Client/tests/e2e/config/clientRoot.ts",
  "Client/tests/e2e/web/",
  "Client/tests/e2e/support/",
  "Client/tests/e2e/scripts/build-server.mjs",
  "Client/tests/e2e/scripts/install-livekit.mjs",
  "Server/webclient/",
  // The portal is served by the real server: the WebSocket origin check and
  // hub (ws/), the route groups that mount it (api/), the config that enables
  // it (config/) and the session it signs in with (auth/).
  "Server/ws/",
  "Server/api/",
  "Server/config/",
  "Server/auth/",
  "protocol/",
];

/**
 * What goes into the Android APK: the client source and its build configs,
 * and the whole Rust shell including the generated Gradle project under
 * Client/src-tauri/gen/android/. Tests and e2e harnesses are not in the APK,
 * so a test-only change does not spend the 6-10 minute NDK build.
 */
const ANDROID_PREFIXES = [
  "Client/src/",
  "Client/src-tauri/",
  "Client/public/",
  "Client/index.html",
  "Client/package.json",
  "Client/package-lock.json",
  "Client/vite.config",
  "Client/tsconfig",
  "Client/.npmrc",
  // vite.config.ts imports build plugins from scripts/ (third-party-notices.mjs
  // has a branch only the Android build takes), and npm ci applies patches/.
  "Client/scripts/",
  "Client/patches/",
];

/**
 * Dependency manifests and lockfiles, and the two policy files the scanners
 * read. A change to any of these can add, remove or re-pin a dependency, so it
 * is the set that selects the Supply-chain Scan job. Source-only changes under
 * the same components are deliberately absent: they cannot move a version.
 *
 * Kept explicit rather than "any *.lock" because a new lockfile in a new
 * component must not be scanned silently — the scanner's file list is written
 * in ci.yml, and this table is where a fifth one has to be added.
 */
const DEPS_FILES = new Set([
  "Server/go.mod",
  "Server/go.sum",
  "Client/package.json",
  "Client/package-lock.json",
  "Client/src-tauri/Cargo.toml",
  "Client/src-tauri/Cargo.lock",
  "Client/src-tauri/crates/owncord-parse/fuzz/Cargo.toml",
  "Client/src-tauri/crates/owncord-parse/fuzz/Cargo.lock",
  "tools/mcp-introspect/package.json",
  "tools/mcp-introspect/package-lock.json",
  "osv-scanner.toml", // the scan's ignore baseline
  "Client/src-tauri/deny.toml", // cargo-deny's policy
  "Client/src-tauri/.cargo/audit.toml", // cargo audit's ignores, held to osv-scanner.toml's
  "scripts/checks/osv-pr-diff.mjs", // the PR verdict of the osv-scanner step
  "scripts/checks/osv-stale-ignores.mjs", // fails on an osv-scanner.toml ignore that matches nothing
]);

/**
 * The k6 load harness and its offline contract test. Both live under `Server/`,
 * so the prefix branch below already selects `server` — this set pins the
 * dependency explicitly, so narrowing that prefix later cannot silently stop a
 * change to the harness from running the job whose offline test executes it.
 * `docs-consistency` runs the test unconditionally today; this entry is what
 * keeps `server` selected with the change once that stops being true.
 */
const K6_HARNESS_PATHS = new Set([
  "Server/scripts/k6/ws-load.js",
  "Server/scripts/k6/ws-load.test.mjs",
]);
export { K6_HARNESS_PATHS };

/**
 * The permissions mutation hotspot (Client/tests/mutation/stryker.ci.config.mjs mutates only
 * permissions.ts). A path-gated step, not a job: it needs the file, the
 * tests that import it and the inputs of Stryker's dry run.
 */
const PERMISSIONS_MUTATION_PATHS = new Set([
  "Client/src/stores/permissions.ts",
  "Client/tests/unit/permissions.test.ts",
  "Client/tests/unit/channel-permission-bits-3a13.test.ts",
  "Client/tests/unit/channel-categories.test.ts",
  "Client/tests/unit/session-isolation.test.ts",
  "Client/stryker.config.mjs",
  "Client/tests/mutation/stryker.ci.config.mjs",
  "Client/tests/mutation/vitest.permissions.config.mjs",
  "Client/tsconfig.mutation-permissions.json",
  // What the dry run executes and compiles: the Vitest config and setup, the
  // TypeScript checker's project, and the pinned Stryker/Vitest versions.
  "Client/vitest.config.ts",
  "Client/tests/setup.ts",
  "Client/tsconfig.json",
  "Client/package.json",
  "Client/package-lock.json",
]);

/** Root files that change how every component is built or installed. */
const ROOT_BUILD_FILES = new Set([
  "package.json",
  "package-lock.json",
  ".npmrc",
  ".editorconfig",
  ".gitattributes",
]);

/**
 * Directories holding this repository's own tooling and note-keeping: agent
 * configuration, skills, and the planning documents under `.claude/plans/`.
 * Nothing is built or tested from them — the only references from tracked code
 * are three comments and a string in a failure message — so a change confined
 * to them selects no capability. Without this, a plan-only PR (a common shape
 * here) reached the "never been taught about" fallback and selected every job,
 * which is the exact case the selection exists to make cheap.
 */
const TOOLING_PREFIXES = [".claude/", ".codex/", ".agents/", ".remember/"];

/** Everything, for the paths whose blast radius cannot be bounded. */
const EVERYTHING = [...CAPABILITIES];

/**
 * Classify a set of changed paths into the capabilities they require.
 *
 * Pure: no filesystem, no environment. The CLI below is the only I/O.
 *
 * @param {string[]} paths repository-relative, POSIX separators
 * @returns {Record<string, boolean>}
 */
export function classify(paths) {
  const caps = new Set();
  const add = (...names) => names.forEach((n) => caps.add(n));

  if (!Array.isArray(paths) || paths.length === 0) {
    // No paths at all is not "nothing changed": it is a diff we did not get.
    return allCapabilities();
  }

  for (const raw of paths) {
    const path = normalise(raw);
    if (path === null) return allCapabilities(); // unparseable entry: be safe

    // This exact self-test is executed by always-on Hygiene and Docs & Ledger.
    // Its only traced consumers are scripts/run.mjs and ci.yml's hook-test step;
    // it is not an application input. Keep workflow-security auditing selected.
    // Do not generalise to *.test.mjs: other scripts have cross-component readers.
    if (path === "scripts/claude-hook.test.mjs") {
      add("workflows");
      continue;
    }

    // A shared CI input: the workflow files themselves, the scripts every job
    // runs, and the repository-root build files. The blast radius of a change
    // here is not knowable from the path, so it selects every capability.
    if (
      path.startsWith(".github/") ||
      path.startsWith("scripts/") ||
      path.startsWith(".githooks/") ||
      ROOT_BUILD_FILES.has(path)
    ) {
      add(...EVERYTHING);
      continue;
    }

    // Traced dependencies, checked before the generic prefixes below so a
    // specific file can pull in a component its generic prefix would not.
    if (SERVER_READS_OUTSIDE.has(path)) add("server", "integration");
    if (path === CHANGELOG_PATH) add("changelog");
    if (CLIENT_READS_OUTSIDE.has(path)) add("client", "browser");
    if (CLIENT_READS_OUTSIDE_PREFIXES.some((p) => path.startsWith(p))) add("client", "browser");
    if (BROWSER_READS_SRC_TAURI.has(path)) add("browser");
    if (RUST_READS_OUTSIDE.has(path)) add("rust");
    if (RUST_HARNESS_PREFIXES.some((p) => path.startsWith(p))) add("rust");
    if (path.startsWith(VENDOR_PREFIX) || LIVEKIT_VENDOR_PATHS.has(path)) {
      add("rust", "livekitvendor");
    }
    if (K6_HARNESS_PATHS.has(path)) add("server");
    if (PERMISSIONS_MUTATION_PATHS.has(path)) add("permissions");
    if (DEPS_FILES.has(path)) add("deps");
    if (WEBCLIENT_PREFIXES.some((p) => path.startsWith(p))) add("webclient");
    if (ANDROID_PREFIXES.some((p) => path.startsWith(p))) add("android");

    if (path.startsWith("Server/")) {
      // `integration` because the real-server suites drive this server, and
      // `native` because the Windows job builds it (`npm run test:e2e:build-server`)
      // and then tests it through the actual Rust/WebView2 transport — including
      // packaged-update.spec.ts against Server/updater. A server change that
      // breaks only that path would otherwise merge with the required native
      // check reported as skipped.
      add("server", "integration", "native");
      // The admin panel (index.html, admin.css, js/) is run by the client's
      // contract specs, so a Server change to it is also a client-unit-test
      // change.
      if (path.startsWith("Server/admin/static/") || path.startsWith("Server/invitepage/static/"))
        add("client");
      continue;
    }

    if (path.startsWith("Client/src-tauri/")) {
      // The Rust shell: rust-tests compiles it and the native job builds it.
      // It is NOT a browser-suite input — the mocked suite runs the TS app
      // under Chromium against a vite server and never loads the crate — so a
      // Rust-only change must not spend the two browser jobs (tauri.conf.json,
      // whose CSP a mocked spec reads, is selected above). `client` does run:
      // the unit suite reads src-tauri (check-tauri-versions.mjs compares the
      // npm and Cargo pins).
      add("client", "rust", "native");
      continue;
    }

    if (path.startsWith("Client/")) {
      // The native job builds the whole client bundle and then drives the UI
      // through Playwright, so every client change is a native-job input —
      // not only a change to the Rust shell.
      add("client", "browser", "integration", "native");
      continue;
    }

    if (path.startsWith("protocol/")) {
      // Schema changes regenerate both the Go constants and the TS types, and
      // both `make protocol-verify` legs assert the pair has not drifted.
      add("server", "client", "browser", "integration", "native");
      continue;
    }

    if (path.startsWith("tools/")) {
      // tools/mcp-introspect is a Node package with its own lockfile, and the
      // node-policy job installs it.
      add("client");
      continue;
    }

    if (path.startsWith("deploy/")) {
      add("server");
      continue;
    }

    if (path.startsWith("docs/") || path.startsWith(".superpowers/")) {
      // Prose and the findings ledger. Any tracked dependency these have is
      // handled by the traced tables above; everything else here is read by
      // humans and by the always-on documentation jobs.
      continue;
    }

    if (TOOLING_PREFIXES.some((p) => path.startsWith(p))) continue;

    // A dependency or scanner-policy file that matched no component prefix
    // above (osv-scanner.toml, the root manifests). `deps` was already added;
    // there is nothing else to select and it must not reach the fallback, which
    // would run every job for a one-line ignore-list edit.
    if (DEPS_FILES.has(path)) continue;

    // Documentation at the repository root, and any path this classifier has
    // never been taught about.
    if (path.endsWith(".md") && !path.includes("/")) continue;
    return allCapabilities();
  }

  return Object.fromEntries(CAPABILITIES.map((c) => [c, caps.has(c)]));
}

function allCapabilities() {
  return Object.fromEntries(CAPABILITIES.map((c) => [c, true]));
}

/** Fold a git path to the form the tables above are written in. */
function normalise(raw) {
  if (typeof raw !== "string") return null;
  const path = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (path === "" || path.startsWith("/") || path.includes("..")) return null;
  return path;
}

/**
 * Parse `git diff --name-status -M` output into the list of paths touched.
 *
 * Rename and copy rows name TWO paths, and both matter: a rename out of
 * Server/ into Client/ has to select both components, or the component that
 * lost the file is never re-tested.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseNameStatus(text) {
  const paths = [];
  for (const line of text.split("\n")) {
    const fields = line.split("\t").map((f) => f.trim());
    if (fields.length < 2 || !/^[A-Z]\d*$/.test(fields[0])) continue;
    // R/C rows are `status<TAB>old<TAB>new`; everything else is `status<TAB>path`.
    for (const p of fields.slice(1)) if (p !== "") paths.push(p);
  }
  return paths;
}

function main() {
  const argv = process.argv.slice(2);
  const flag = (name) => argv.includes(name);
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };

  // --all is the explicit "run everything" answer. The workflow uses it for the
  // two cases where no path list exists to reason about: an event that is not a
  // pull request into dev (see the job's comment in ci.yml), and a diff that
  // could not be obtained. Naming the state rather than passing an empty file
  // keeps a truncated download from looking like a genuine no-op diff.
  let paths;
  if (flag("--all")) {
    paths = null;
  } else {
    const file = value("--paths-file");
    if (file === null) {
      process.stderr.write(
        "usage: ci-select.mjs --paths-file <file> [--out <file>]\n" +
          "       ci-select.mjs --all [--reason <text>] [--out <file>]\n",
      );
      process.exit(2);
    }
    paths = parseNameStatus(readFileSync(file, "utf8"));
  }

  const selected = paths === null ? allCapabilities() : classify(paths);
  const lines = CAPABILITIES.map((c) => `${c}=${selected[c]}`).join("\n") + "\n";

  const out = value("--out");
  if (out !== null) appendFileSync(out, lines);
  else process.stdout.write(lines);

  // A selection always succeeds: it is the conservative default, not a check.
  // Exiting non-zero would skip every job that needs these outputs, which is
  // the one outcome this script exists to prevent.
  const reason = value("--reason");
  process.stderr.write(
    `ci-select: ${paths === null ? "all capabilities" : `${paths.length} path(s)`}` +
      `${reason ? ` (${reason})` : ""} -> ${JSON.stringify(selected)}\n`,
  );
}

// Only run the CLI when this file is the entry point; the unit suite imports
// classify() and parseNameStatus() and must not trigger a read of argv.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
