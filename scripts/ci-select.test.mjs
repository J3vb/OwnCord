import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, K6_HARNESS_PATHS, classify, parseNameStatus } from "./ci-select.mjs";

// A path list is the only input; everything below goes through the same
// `git diff --name-status -M` shape the workflow feeds it, so the parser and
// the classifier are exercised together rather than only in isolation.
const picked = (nameStatus) => classify(parseNameStatus(nameStatus));
const runs = (nameStatus, cap) => picked(nameStatus)[cap];

test("a documentation-only change runs no application job", () => {
  const sel = picked(
    [
      "M\tdocs/plans/b7-plan-2026-09-20.md",
      "A\tdocs/architecture/diagnostics.md",
      "M\tREADME.md",
    ].join("\n"),
  );
  for (const cap of CAPABILITIES) {
    assert.equal(sel[cap], false, `${cap} must not run for a prose-only change`);
  }
});

test("a CHANGELOG.md edit runs the client jobs and the server's changelog gate, not the race legs", () => {
  const sel = picked("M\tCHANGELOG.md");
  assert.equal(sel.changelog, true);
  assert.equal(sel.client, true);
  assert.equal(sel.server, false);
  assert.equal(sel.integration, false);
  assert.equal(sel.rust, false);
});

test("a client change with a changelog line does not select the server legs", () => {
  const sel = picked(["M\tClient/src/lib/ws.ts", "M\tCHANGELOG.md"].join("\n"));
  assert.equal(sel.server, false);
  assert.equal(sel.changelog, true);
});

test("a changelog-only diff is still a server gate under --all", () => {
  // Every event that is not a pull request into dev selects --all, so the new
  // capability must be part of it or the release run would skip the gate.
  assert.equal(CAPABILITIES.includes("changelog"), true);
  assert.equal(classify([]).changelog, true);
});

test("a prose change still leaves the two always-on jobs alone", () => {
  // Hygiene and Docs & Ledger Consistency are not capabilities: they are
  // unconditional jobs in ci.yml. This test records that the classifier
  // deliberately has no say over them, so a future edit does not "helpfully"
  // gate the formatting gate away from the changes that most need it.
  assert.equal(CAPABILITIES.includes("hygiene"), false);
  assert.equal(CAPABILITIES.includes("docs"), false);
});

test("a plan-only change runs no application job", () => {
  // The shape of most planning PRs here: a plan document under .claude/plans/.
  // Before this rule it reached the unrecognised-path fallback and selected
  // every job, which is the opposite of what the selection is for.
  const sel = picked(
    ["A\t.claude/plans/b7-7-something.plan.md", "M\tdocs/plans/README.md"].join("\n"),
  );
  for (const cap of CAPABILITIES) {
    assert.equal(sel[cap], false, `${cap} must not run for a plan-only change`);
  }
});

test("the agent and skill directories are note-keeping, not build inputs", () => {
  for (const path of [
    ".claude/skills/ci-check/SKILL.md",
    ".claude/rules/gendocs.md",
    ".codex/config.toml",
    ".agents/skills/OwnCord/SKILL.md",
  ]) {
    const sel = picked(`M\t${path}`);
    for (const cap of CAPABILITIES) assert.equal(sel[cap], false, `${cap} after ${path}`);
  }
});

test(".github and .githooks are still CI inputs, not note-keeping", () => {
  // The rule above must not swallow the two dot-directories that ARE inputs.
  for (const path of [".github/workflows/ci.yml", ".githooks/pre-push"]) {
    const sel = picked(`M\t${path}`);
    for (const cap of CAPABILITIES) assert.equal(sel[cap], true, `${cap} after ${path}`);
  }
});

test("an added server file runs the server job", () => {
  assert.equal(runs("A\tServer/service/new_thing.go", "server"), true);
});

test("a modified client file runs the client, browser and native jobs", () => {
  const sel = picked("M\tClient/src/pages/MainPage.ts");
  assert.equal(sel.client, true);
  assert.equal(sel.browser, true);
  assert.equal(sel.native, true, "the native job builds this bundle and drives this UI");
  assert.equal(sel.server, false, "a client-only change must not spend the server legs");
});

test("a deleted client file is treated like any other client change", () => {
  assert.equal(runs("D\tClient/src/components/Old.ts", "browser"), true);
});

test("a rename selects both the component that lost the file and the one that gained it", () => {
  const sel = picked("R100\tServer/service/moved.go\tClient/src/lib/moved.ts");
  assert.equal(sel.server, true, "Server/ lost a file and must be re-tested");
  assert.equal(sel.client, true, "Client/ gained a file and must be re-tested");
});

test("a rename that stays inside one component selects that component once", () => {
  const sel = picked("R090\tClient/src/lib/a.ts\tClient/src/lib/b.ts");
  assert.equal(sel.client, true);
  assert.equal(sel.server, false);
});

test("a mixed change is the union of its parts", () => {
  const sel = picked(
    ["A\tClient/src/lib/x.ts", "M\tServer/ws/hub.go", "M\tdocs/protocol.md"].join("\n"),
  );
  assert.equal(sel.server, true);
  assert.equal(sel.client, true);
  assert.equal(sel.rust, false, "nothing Rust-related moved");
});

// ─── The traced cross-boundary dependencies. Each of these is a real read in
// the tree, cited in ci-select.mjs. They are the cases a plain
// "docs/ is prose" or "only Server/ affects Server" rule gets wrong.

test("docs/schema.md runs the server job, because a Go test reads it", () => {
  assert.equal(runs("M\tdocs/schema.md", "server"), true);
});

test("docs/api.md runs both the server job and the client unit suite", () => {
  const sel = picked("M\tdocs/api.md");
  assert.equal(sel.server, true, "make docs-verify compares the generated blocks in it");
  assert.equal(sel.client, true, "tests/contract/api-profile-route.test.ts reads it");
});

test("the two architecture docs the Go gates read are not treated as prose", () => {
  assert.equal(runs("M\tdocs/architecture/server-boundaries.md", "server"), true);
  assert.equal(runs("M\tdocs/architecture/community-services.md", "server"), true);
});

test("Client/src/lib/types.ts runs the server job, though it lives under Client/", () => {
  const sel = picked("M\tClient/src/lib/types.ts");
  assert.equal(sel.server, true, "permissions/schema_doc_test.go reads it");
  assert.equal(sel.client, true);
});

test("the admin panel HTML runs the client unit suite, though it lives under Server/", () => {
  const sel = picked("M\tServer/admin/static/index.html");
  assert.equal(sel.client, true, "five tests/contract specs read it");
  assert.equal(sel.server, true);
});

test("the admin panel's scripts and stylesheet run the client unit suite too", () => {
  for (const file of ["Server/admin/static/js/members.js", "Server/admin/static/admin.css"]) {
    const sel = picked("M\t" + file);
    assert.equal(sel.client, true, file + " is loaded by the tests/contract admin specs");
    assert.equal(sel.server, true);
  }
});

test("the findings ledger runs the server job, because the smoke drill reads it", () => {
  assert.equal(runs("M\t.superpowers/findings-ledger.json", "server"), true);
});

test("all three gendocs targets run the server job, not just two of them", () => {
  // cmd/gendocs declares apiDoc, schemaDoc and configDoc. Missing any one of
  // them meant a hand-edit to it merged without `make docs-verify` ever running
  // — which is precisely the drift that gate exists to catch.
  for (const doc of ["docs/api.md", "docs/schema.md", "docs/server-configuration.md"]) {
    assert.equal(runs(`M\t${doc}`, "server"), true, `${doc} is a gendocs target`);
  }
});

test("tauri.conf.json runs the server job, because a Go test reads it", () => {
  // Server/updater/tauri_key_contract_test.go asserts the Tauri updater key
  // differs from the server's default signature key, by reading this file.
  const sel = picked("M\tClient/src-tauri/tauri.conf.json");
  assert.equal(sel.server, true, "updater/tauri_key_contract_test.go reads it");
  assert.equal(sel.rust, true);
  assert.equal(sel.native, true);
});

test("client files carrying the LiveKit pin run the server job", () => {
  // Server/docker_image_test.go fails when either pin drifts from
  // livekitproc.DefaultVersion, so a client-only bump must run it.
  for (const path of [
    "Client/tests/e2e/scripts/install-livekit.mjs",
    "Client/voice-join-budget.json",
  ]) {
    assert.equal(picked(`M\t${path}`).server, true, path);
  }
});

test("the shared classifier corpus runs the Rust suite as well as the server", () => {
  // Server/safefetch/classify_test.go and Client/src-tauri/src/external_content.rs
  // both read it; a server-only PR that adds a vector must not merge with the
  // Rust side never run against it.
  const sel = picked("M\tServer/safefetch/testdata/classify_vectors.json");
  assert.equal(sel.server, true, "classify_test.go reads it");
  assert.equal(sel.rust, true, "external_content.rs's tests read it");
});

test("the Linux native-voice build scripts run the Rust suite", () => {
  // rust-tests runs `bash ../scripts/linux-webrtc-toolchain.sh` and the
  // glibc-floor selftest. Client/ alone selects client/browser/integration/
  // native but NOT rust, so editing the installer without this entry would let
  // the one job that exercises it skip — while tauri-build, which also runs it,
  // only fires on PRs to main.
  for (const p of [
    "Client/scripts/linux-webrtc-toolchain.sh",
    "Client/scripts/check-glibc-floor.sh",
  ]) {
    const sel = picked(`M\t${p}`);
    assert.equal(sel.rust, true, `${p} must run rust-tests, which executes it`);
  }
});

test("the web portal suite runs for the bundle, the portal and its harness only", () => {
  // client-web builds the browser bundle and drives it against a real server,
  // so it follows the client source, the web build, the suite and the portal
  // handler. A unit-test-only or Rust-only change must not spend it.
  for (const p of [
    "Client/src/pages/MainPage.ts",
    "Client/vite.config.web.ts",
    "Client/tests/e2e/web/portal.spec.ts",
    "Client/tests/e2e/support/server.ts",
    "Client/tests/e2e/scripts/build-server.mjs",
    "Client/tests/e2e/scripts/install-livekit.mjs",
    "Server/webclient/webclient.go",
    "Server/api/portal.go",
  ]) {
    assert.equal(runs(`M\t${p}`, "webclient"), true, `${p} must run the web portal suite`);
  }
  for (const p of [
    "Client/tests/unit/web-build.test.ts",
    "Client/src-tauri/src/lib.rs",
    "Server/db/queries/sqlite/users.sql",
    "docs/architecture/README.md",
  ]) {
    assert.equal(runs(`M\t${p}`, "webclient"), false, `${p} must not run the web portal suite`);
  }
});

test("the shared Playwright path helper runs the web portal suite", () => {
  // Every moved Playwright config resolves its paths through clientRoot.ts, so
  // a change there can break the portal suite without touching its config.
  assert.equal(runs(`M\tClient/tests/e2e/config/clientRoot.ts`, "webclient"), true);
});

test("a native-voice interop spec runs the Rust suite", () => {
  // The only job that runs tests/e2e/native-voice is rust-tests (ci.yml's
  // `npm run test:e2e:native-voice` step). Client/ alone selects client/
  // browser/integration/native but NOT rust, so without this rule a change to
  // the interop spec or its support would merge with the one job that runs it
  // skipped — a fix that looks tested and never ran. Same class as the
  // toolchain installer above.
  for (const p of [
    "Client/tests/e2e/native-voice/interop.spec.ts",
    "Client/tests/e2e/config/playwright.config.native-voice.ts",
    "Client/tests/e2e/config/clientRoot.ts",
  ]) {
    const sel = picked(`M\t${p}`);
    assert.equal(sel.rust, true, `${p} must run rust-tests, which executes it`);
  }
});

test("the k6 load harness runs the server job, where its offline test lives", () => {
  // Both paths live under `Server/`, so the prefix branch already selects
  // `server` today and a behaviour-only assertion here would pass with this
  // entry deleted. Asserting the traced-dependency set itself is what pins the
  // intent: if the `Server/` prefix is ever narrowed, this entry is what keeps
  // the change selecting the job whose offline test executes the harness.
  for (const p of ["Server/scripts/k6/ws-load.js", "Server/scripts/k6/ws-load.test.mjs"]) {
    assert.equal(K6_HARNESS_PATHS.has(p), true, `${p} must stay a traced dependency`);
    assert.equal(runs(`M\t${p}`, "server"), true, `${p} is executed by the offline test`);
  }
});

test("the platform-contracts document runs the client unit suite", () => {
  // Client/tests/unit/platform-contracts-counts.test.ts reads it and asserts
  // its counts against the source tree.
  const sel = picked("M\tdocs/architecture/platform-contracts.md");
  assert.equal(sel.client, true, "platform-contracts-counts.test.ts reads it");
  assert.equal(sel.browser, true);
});

test("a server change also runs the native job, which builds and drives that server", () => {
  // The native job runs `npm run test:e2e:build-server` and then exercises the
  // result through the real Rust/WebView2 transport.
  const sel = picked("M\tServer/updater/verify.go");
  assert.equal(sel.server, true);
  assert.equal(sel.native, true, "the native journey builds this server and tests it");
});

test("the generated TypeScript protocol file selects the server job", () => {
  // `make protocol-verify` regenerates Server/ws/message_types.go, httperr/codes.go AND this file,
  // then fails on drift — so a change here has to run the server job even though
  // the path lives under Client/.
  const sel = picked("M\tClient/src/lib/protocolTypes.ts");
  assert.equal(sel.server, true, "protocol-verify regenerates and compares this file");
  // ...and the client-side selections it already had are preserved.
  assert.equal(sel.client, true);
  assert.equal(sel.browser, true);
  assert.equal(sel.native, true);
});

test("deleting the generated TypeScript protocol file selects the server job", () => {
  assert.equal(runs("D\tClient/src/lib/protocolTypes.ts", "server"), true);
});

test("renaming the generated TypeScript protocol file away from that path selects the server job", () => {
  // A rename reports BOTH paths, which is the point: the OLD path is the one
  // protocol-verify still expects to regenerate.
  const sel = picked("R100\tClient/src/lib/protocolTypes.ts\tClient/src/lib/protocolTypes.old.ts");
  assert.equal(sel.server, true, "the file left the path protocol-verify writes");
  assert.equal(sel.client, true);
});

test("renaming a file INTO the generated path selects the server job too", () => {
  const sel = picked("R100\tClient/src/lib/other.ts\tClient/src/lib/protocolTypes.ts");
  assert.equal(sel.server, true, "something now occupies the path protocol-verify writes");
});

test("a protocol schema change runs every component that consumes the generated types", () => {
  const sel = picked("M\tprotocol/schema.json");
  assert.equal(sel.server, true, "ws/message_types.go is generated from it");
  assert.equal(sel.client, true, "src/lib/protocolTypes.ts is generated from it");
  assert.equal(sel.browser, true);
  assert.equal(sel.native, true);
});

// ─── Conservative expansion: the paths whose blast radius is unbounded.

test("a workflow file selects every capability", () => {
  const sel = picked("M\t.github/workflows/ci.yml");
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true, `${cap} after a ci.yml edit`);
});

test("a shared script selects every capability", () => {
  const sel = picked("M\tscripts/checks/check-tauri-versions.mjs");
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true);
});

test("the root lockfile selects every capability", () => {
  const sel = picked("M\tpackage-lock.json");
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true, `${cap} after the root lockfile`);
});

test("the client lockfile selects the components that consume the client npm tree, and no others", () => {
  // Deliberately not "everything": the Go server does not resolve through
  // Client/package-lock.json. Rust does run: rust-tests installs this tree and
  // its interop spec loads livekit-client from it.
  const sel = picked("M\tClient/package-lock.json");
  for (const cap of ["client", "browser", "integration", "native", "rust"]) {
    assert.equal(sel[cap], true, `${cap} after the client lockfile`);
  }
  assert.equal(sel.server, false, "the server does not resolve through the client npm tree");
});

// ─── The supply-chain and workflow-lint jobs (2026-09-21).

test("a workflow change runs the workflow linter as well as the hygiene gate", () => {
  const sel = picked("M\t.github/workflows/ci.yml");
  assert.equal(sel.workflows, true, "zizmor audits .github/workflows/");
  assert.equal(sel.server, true, "a workflow file is still a shared CI input");
});

test("any .github file runs the workflow linter, because .github is a shared CI input", () => {
  // `.github/` is already in the unbounded-blast-radius rule below — a
  // Dependabot config or an issue template is a change to how the repository
  // itself is driven, so every capability is selected conservatively. The
  // workflow-lint job therefore runs for a non-workflow .github file too; that
  // is the existing rule, not a new one, and it is recorded here so a future
  // "helpfully" narrowed .github rule has to confront it.
  const sel = picked("M\t.github/dependabot.yml");
  assert.equal(sel.workflows, true);
  assert.equal(sel.server, true, "still the shared-input rule");
});

test("every lockfile and manifest in the repository runs the supply-chain scan", () => {
  // Named one by one: the scan's file list in ci.yml is explicit, and this test
  // is what fails when a new component's lockfile is left out of both.
  for (const path of [
    "Server/go.mod",
    "Server/go.sum",
    "Client/package.json",
    "Client/package-lock.json",
    "Client/src-tauri/Cargo.toml",
    "Client/src-tauri/Cargo.lock",
    "tools/mcp-introspect/package.json",
    "tools/mcp-introspect/package-lock.json",
  ]) {
    assert.equal(runs(`M\t${path}`, "deps"), true, `${path} moves a dependency`);
  }
});

test("the scanner baselines run the supply-chain scan, because editing them changes its verdict", () => {
  assert.equal(runs("M\tosv-scanner.toml", "deps"), true);
  assert.equal(runs("M\tClient/src-tauri/deny.toml", "deps"), true);
});

test("the scanner baselines do not run every job", () => {
  // They are not build inputs and not read by any test: a one-line exception
  // edit must reach the fallback-free `deps`-only path, not select everything.
  const sel = picked("M\tosv-scanner.toml");
  for (const cap of CAPABILITIES) {
    assert.equal(sel[cap], cap === "deps", `${cap} after osv-scanner.toml`);
  }
});

test("an ordinary source change runs no supply-chain scan", () => {
  // Source cannot move a version. Gating here is what keeps the two new jobs
  // off the overwhelming majority of PRs.
  assert.equal(runs("M\tServer/ws/hub.go", "deps"), false);
  assert.equal(runs("M\tClient/src/pages/MainPage.ts", "deps"), false);
  assert.equal(runs("M\tClient/src-tauri/src/lib.rs", "deps"), false);
});

test("a server change runs the server job but not the workflow linter or the scan", () => {
  const sel = picked("M\tServer/service/new_thing.go");
  assert.equal(sel.server, true);
  assert.equal(sel.workflows, false);
  assert.equal(sel.deps, false);
});

test("a path the classifier has never been taught selects everything", () => {
  const sel = picked("A\tsome/new/top-level-thing.bin");
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true);
});

test("an empty diff selects everything rather than nothing", () => {
  // The shape of a failed or truncated diff: the safe answer is the full run.
  const sel = classify([]);
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true);
});

// ─── The command line itself. A wrong flag name or a broken --out write would
// surface as every job silently skipping rather than as a red build, so the
// entry point is exercised rather than trusted. It is also the only place the
// `key=value` shape $GITHUB_OUTPUT requires is asserted.

const CLI = fileURLToPath(new URL("./ci-select.mjs", import.meta.url));

function runCli(args, pathsFile) {
  const dir = mkdtempSync(join(tmpdir(), "ci-select-"));
  const out = join(dir, "out.txt");
  const full = [...args, "--out", out];
  if (pathsFile !== undefined) {
    const file = join(dir, "changed.txt");
    writeFileSync(file, pathsFile);
    full.push("--paths-file", file);
  }
  execFileSync(process.execPath, [CLI, ...full], { stdio: "pipe" });
  return readFileSync(out, "utf8");
}

test("--all writes every capability true, one key=value line each", () => {
  const text = runCli(["--all"]);
  const rows = text.trimEnd().split("\n");
  assert.equal(rows.length, CAPABILITIES.length);
  for (const cap of CAPABILITIES) assert.match(text, new RegExp(`^${cap}=true$`, "m"));
});

test("a --paths-file run selects from the rows and writes the same shape", () => {
  const text = runCli([], "M\tServer/ws/hub.go\n");
  assert.match(text, /^server=true$/m);
  assert.match(text, /^client=false$/m);
  assert.equal(text.trimEnd().split("\n").length, CAPABILITIES.length);
});

test("--all with no --paths-file still succeeds, because a selection is never a check", () => {
  // The workflow relies on this exiting 0: a non-zero exit here would skip
  // every job that consumes the outputs.
  const text = runCli(["--all", "--reason", "not a pull request into dev"]);
  assert.match(text, /^native=true$/m);
});

// ─── Spec and fixture edits reach the parity job, which runs the full suite.

test("editing an e2e spec selects the browser jobs", () => {
  assert.equal(runs("M\tClient/tests/e2e/connect-page.spec.ts", "browser"), true);
});

test("editing a spec fixture selects the browser jobs", () => {
  assert.equal(runs("A\tClient/tests/e2e/support/helpers.ts", "browser"), true);
});

test("a Rust change reaches rust-tests and the native job, not the browser jobs", () => {
  const sel = picked("M\tClient/src-tauri/src/lib.rs");
  assert.equal(sel.rust, true);
  assert.equal(sel.native, true);
  assert.equal(sel.browser, false);
});

test("the vendored crates and the Rust lockfile select its test step", () => {
  for (const path of [
    "Client/src-tauri/vendor/livekit/src/room/mod.rs",
    "Client/src-tauri/vendor/livekit/OWNCORD-PATCH.md",
    "Client/src-tauri/vendor/cpal/src/host/pulseaudio/mod.rs",
    "Client/src-tauri/Cargo.lock",
  ]) {
    const sel = picked(`M\t${path}`);
    assert.equal(sel.livekitvendor, true, path);
    assert.equal(sel.rust, true, `${path} must run rust-tests, which hosts the step`);
  }
});

test("other Rust shell changes leave the vendored livekit step off", () => {
  for (const path of [
    "Client/src-tauri/src/lib.rs",
    "Client/src-tauri/Cargo.toml",
    "Client/src/lib/api.ts",
  ]) {
    assert.equal(runs(`M\t${path}`, "livekitvendor"), false, path);
  }
});

test("client source and the Rust shell build the Android APK; tests do not", () => {
  assert.equal(runs("M\tClient/src/pages/MainPage.ts", "android"), true);
  assert.equal(runs("M\tClient/src-tauri/src/lib.rs", "android"), true);
  assert.equal(
    runs("M\tClient/src-tauri/gen/android/app/build.gradle.kts", "android"),
    true,
    "the Gradle project is the APK's build",
  );
  assert.equal(
    runs(
      "M\tClient/src-tauri/gen/android/app/src/main/java/com/owncord/client/CallService.kt",
      "android",
    ),
    true,
    "the app's Kotlin code is built, unit-tested and linted there",
  );
  assert.equal(runs("M\tClient/vite.config.desktop.ts", "android"), true);
  assert.equal(runs("M\tClient/package-lock.json", "android"), true);
  assert.equal(runs("M\tClient/tests/unit/dispatcher.test.ts", "android"), false);
  assert.equal(runs("M\tServer/api/router.go", "android"), false);
});

// ─── Parser shape.

test("the parser ignores anything that is not a name-status row", () => {
  assert.deepEqual(parseNameStatus(""), []);
  assert.deepEqual(parseNameStatus("not a status row"), []);
  assert.deepEqual(parseNameStatus("M\tone.go"), ["one.go"]);
  assert.deepEqual(parseNameStatus("R100\told.go\tnew.go"), ["old.go", "new.go"]);
});

test("a path that escapes the repository is not silently accepted", () => {
  // normalise() rejects these, and classify() then takes the conservative
  // branch rather than guessing which component "../../etc/passwd" belongs to.
  const sel = classify(["../../etc/passwd"]);
  for (const cap of CAPABILITIES) assert.equal(sel[cap], true);
});

test("every capability is a key of the result, so a missing output cannot skip a job", () => {
  const sel = picked("M\tdocs/protocol.md");
  for (const cap of CAPABILITIES) {
    assert.equal(typeof sel[cap], "boolean", `${cap} must be present and boolean`);
  }
});

test("permissions.ts and the files that kill its mutants select the mutation hotspot", () => {
  for (const path of [
    "Client/src/stores/permissions.ts",
    "Client/tests/unit/permissions.test.ts",
    "Client/tests/unit/session-isolation.test.ts",
    "Client/tests/mutation/stryker.ci.config.mjs",
    "Client/tests/mutation/vitest.permissions.config.mjs",
    "Client/tsconfig.mutation-permissions.json",
    "Client/stryker.config.mjs",
  ]) {
    assert.equal(runs(`M\t${path}`, "permissions"), true, path);
  }
});

test("other client and docs changes leave the mutation hotspot off", () => {
  for (const path of ["Client/src/lib/api.ts", "Client/tests/unit/api.test.ts", "docs/api.md"]) {
    assert.equal(runs(`M\t${path}`, "permissions"), false, path);
  }
});

test("the direct Stryker inputs select the mutation hotspot", () => {
  for (const path of [
    "Client/vitest.config.ts",
    "Client/tests/setup.ts",
    "Client/tsconfig.json",
    "Client/package.json",
    "Client/package-lock.json",
  ]) {
    assert.equal(runs(`M\t${path}`, "permissions"), true, path);
  }
});

test("the hook self-test needs workflow security but no application capability", () => {
  const sel = picked("M\tscripts/claude-hook.test.mjs");
  for (const cap of CAPABILITIES) assert.equal(sel[cap], cap === "workflows", cap);
});

test("the exact tooling-test exception unions with product changes", () => {
  const sel = picked("M\tscripts/claude-hook.test.mjs\nM\tClient/src/lib/ws.ts");
  assert.equal(sel.workflows, true);
  assert.equal(sel.client, true);
  assert.equal(sel.browser, true);
  assert.equal(sel.native, true);
  assert.equal(sel.server, false);
});

test("unknown scripts, hook implementation and renames out retain the conservative fallback", () => {
  for (const path of [
    "scripts/claude-hook.mjs",
    "scripts/ci-select.mjs",
    "scripts/run.mjs",
    "scripts/unknown.test.mjs",
  ]) {
    for (const cap of CAPABILITIES)
      assert.equal(picked(`M\t${path}`)[cap], true, `${path}: ${cap}`);
  }
  const renamed = picked("R100\tscripts/claude-hook.test.mjs\tscripts/other.test.mjs");
  for (const cap of CAPABILITIES) assert.equal(renamed[cap], true, cap);
});

// ─── Inputs of the native-voice interop run inside rust-tests.

test("the client npm tree and the interop harness run the Rust suite", () => {
  // rust-tests runs `npm ci` in Client/ and the interop spec loads
  // livekit-client's UMD build and E2EE worker from Client/node_modules, so a
  // livekit-client bump or a patch to it has to run the one job that pairs the
  // browser SDK with the Rust peer.
  for (const p of [
    "Client/package.json",
    "Client/package-lock.json",
    "Client/.npmrc",
    "Client/patches/livekit-client+2.26.3.patch",
    "Client/tests/e2e/support/process.ts",
    "Client/scripts/check-quarantine.mjs",
    "Client/tests/e2e/quarantine.json",
    "Client/tests/e2e/scripts/install-livekit.mjs",
  ]) {
    assert.equal(runs(`M\t${p}`, "rust"), true, `${p} is an input of rust-tests' interop run`);
  }
  // The rest of the e2e support and the client scripts are not.
  assert.equal(runs("M\tClient/tests/e2e/support/server.ts", "rust"), false);
  assert.equal(runs("M\tClient/scripts/bundle-budget.mjs", "rust"), false);
});

// ─── Server files the client contract tests compare against.

test("server files read by client contract tests run the client unit suite", () => {
  for (const p of [
    "Server/ws/ready_capabilities.go",
    "Server/api/batch_handler.go",
    "Server/api/router_health.go",
    "Server/admin/support_event_codes.go",
    "Server/admin/support_event_codes_new_family.go",
    "Server/admin/support_redaction.go",
    "docs/architecture/client-diagnostics.md",
  ]) {
    assert.equal(runs(`M\t${p}`, "client"), true, `${p} is read by a client test`);
  }
  // Other server files still leave the client suite off.
  assert.equal(runs("M\tServer/ws/hub.go", "client"), false);
  assert.equal(runs("M\tServer/admin/handlers_backup.go", "client"), false);
});

test("tauri.conf.json runs the mocked Playwright suite, whose popout spec applies its CSP", () => {
  assert.equal(runs("M\tClient/src-tauri/tauri.conf.json", "browser"), true);
  // The rest of the Rust shell still does not.
  assert.equal(runs("M\tClient/src-tauri/capabilities/default.json", "browser"), false);
});

test("server code the web portal goes through runs the web portal suite", () => {
  for (const p of [
    "Server/ws/origin.go",
    "Server/api/route_groups.go",
    "Server/api/portal.go",
    "Server/config/sections.go",
    "Server/auth/session.go",
  ]) {
    assert.equal(runs(`M\t${p}`, "webclient"), true, `${p} must run the web portal suite`);
  }
  assert.equal(runs("M\tServer/db/queries/sqlite/users.sql", "webclient"), false);
  assert.equal(runs("M\tServer/updater/verify.go", "webclient"), false);
});

test("the build plugins, patches and npm config of the client build the Android APK", () => {
  for (const p of [
    "Client/scripts/third-party-notices.mjs",
    "Client/scripts/bundled-release-notes.mjs",
    "Client/patches/@tauri-apps+plugin-http+2.10.0.patch",
    "Client/.npmrc",
  ]) {
    assert.equal(runs(`M\t${p}`, "android"), true, `${p} is an input of the Android build`);
  }
});

// ─── Cross-component reads in the test trees. The tables in ci-select.mjs are
// written by hand; this scan finds every literal repository path a test reads
// and fails when changing that path would not run the job that owns the test.

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** Which job runs the tests in a file, and the directory relative reads start from. */
const READERS = [
  { job: "server", cwd: "Server", match: (f) => f.startsWith("Server/") && f.endsWith("_test.go") },
  {
    job: "client",
    cwd: "Client",
    match: (f) =>
      (f.startsWith("Client/src/") && f.endsWith(".test.ts")) ||
      (f.startsWith("Client/tests/") && !f.startsWith("Client/tests/e2e/") && /\.m?ts$/.test(f)) ||
      /^Client\/scripts\/[^/]+\.test\.mjs$/.test(f),
  },
  { job: "browser", cwd: "Client", match: (f) => /^Client\/tests\/e2e\/[^/]+\.spec\.ts$/.test(f) },
  {
    job: "integration",
    cwd: "Client",
    match: (f) => /^Client\/tests\/e2e\/(?:fullstack|admin)\/.+\.ts$/.test(f),
  },
  { job: "webclient", cwd: "Client", match: (f) => /^Client\/tests\/e2e\/web\/.+\.ts$/.test(f) },
  { job: "native", cwd: "Client", match: (f) => /^Client\/tests\/e2e\/native\/.+\.ts$/.test(f) },
  {
    job: "rust",
    cwd: "Client/src-tauri",
    match: (f) =>
      (f.startsWith("Client/src-tauri/src/") && f.endsWith(".rs")) ||
      /^Client\/tests\/e2e\/native-voice\/.+\.ts$/.test(f),
  },
];

/**
 * Reads the scan finds but cannot map to one path, keyed `reader|path`. Each
 * needs a reason; an entry the scan no longer finds fails, so the list cannot
 * outlive the read it excuses.
 */
const SCAN_ALLOW = new Map([
  [
    "Client/src/lib/diagnostics/eventCodes.test.ts|Server/admin",
    "reads only support_event_codes*.go and support_redaction.go from the directory; both are asserted above",
  ],
  [
    "Client/tests/unit/repoRootPaths.test.ts|Server/admin",
    "a sample line inside a string that the test feeds to its own pattern; nothing is read",
  ],
  [
    "Server/admin/backup_archive_scheduled_test.go|docs/hosting/backups.md",
    "text the test expects in a response body; the file is not read",
  ],
  [
    "Server/db/message_edit_delete_race_test.go|docs/architecture/README.md",
    "sample input to a path-trimming helper; the file is not read",
  ],
  [
    "Server/db/message_edit_delete_race_test.go|docs/architecture",
    "sample input to a path-trimming helper; the directory is not read",
  ],
  [
    "Server/admin/changelog_bundle_test.go|CHANGELOG.md",
    "selected through the `changelog` capability, which runs this one test on the server leg",
  ],
]);

const STRING_LITERAL = /"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`([^`$\\]*)`/g;
const PATH_LIKE = /^(?:\.{1,2}\/)*[\w@.+-]+(?:\/[\w@.+-]+)*\/?$/;
const JOIN_CALL = /\b(?:join|Join|resolve|fromClientRoot)\s*\(([^()]*)\)/g;

/** Every literal in `text` that could name a repository path, unresolved. */
export function pathCandidates(source) {
  // Comments cite paths in prose and in Markdown code spans; only code reads.
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  const out = new Set();
  const literals = (s) =>
    [...s.matchAll(STRING_LITERAL)].map((m) => m[1] ?? m[2] ?? m[3]).filter((v) => v !== "");
  for (const value of literals(text)) {
    if (!PATH_LIKE.test(value) || value === "." || /^\d/.test(value)) continue;
    // A bare word is a path only when it has an extension or is a parent step.
    if (value.includes("/") || /\.[a-z]+$/i.test(value) || value === "..") out.add(value);
  }
  // join(repoRoot, "Server", "admin") names a path no single literal spells.
  for (const call of text.matchAll(JOIN_CALL)) {
    const parts = literals(call[1]);
    if (parts.length >= 2 && parts.every((p) => PATH_LIKE.test(p))) out.add(parts.join("/"));
  }
  return [...out];
}

function trackedTree() {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const dirs = new Set([""]);
  for (const f of files) {
    for (let i = f.indexOf("/"); i !== -1; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i));
  }
  return { files, fileSet: new Set(files), dirs };
}

/** The tracked repository paths a candidate can name from `file`. */
function resolveCandidate(candidate, file, cwd, tree) {
  // A bare file name ("README.md") is a fixture name far more often than a
  // read at the repository root; a root read is spelled with "../" steps.
  const fromRoot = !/^\.{1,2}\//.test(candidate) && candidate.includes("/");
  const bases = fromRoot ? [posix.dirname(file), cwd, ""] : [posix.dirname(file), cwd];
  const hits = [];
  for (const base of bases) {
    const p = posix.normalize(posix.join(base, candidate)).replace(/\/$/, "");
    if (p === "." || p.startsWith("..") || p.includes("node_modules")) continue;
    if (tree.fileSet.has(p)) hits.push({ path: p, probe: p });
    else if (tree.dirs.has(p)) hits.push({ path: p, probe: `${p}/any-file` });
  }
  return hits;
}

function scanCrossReads() {
  const tree = trackedTree();
  const reads = [];
  for (const file of tree.files) {
    const reader = READERS.find((r) => r.match(file));
    if (!reader) continue;
    const text = readFileSync(join(REPO, file), "utf8");
    for (const candidate of pathCandidates(text)) {
      for (const hit of resolveCandidate(candidate, file, reader.cwd, tree)) {
        reads.push({ file, job: reader.job, ...hit });
      }
    }
  }
  return reads;
}

test("the path scan finds reads spelled each way the test trees spell them", () => {
  const found = (text) => pathCandidates(text);
  assert.deepEqual(found('readFileSync(path.join(repoRoot, "Server/ws/x.go"), "utf8")'), [
    "Server/ws/x.go",
  ]);
  assert.ok(found('const dir = join(repoRoot, "Server", "admin");').includes("Server/admin"));
  assert.ok(found('os.ReadFile("../../docs/schema.md")').includes("../../docs/schema.md"));
  assert.ok(
    found('filepath.Join("..", "..", "CHANGELOG.md")').includes("../../CHANGELOG.md"),
    "a Go filepath.Join of literals",
  );
  assert.ok(found('new URL("../../src-tauri/tauri.conf.json", import.meta.url)').length === 1);
  assert.deepEqual(found('t.Fatalf("read %s: %v", name, err)'), []);
  assert.deepEqual(found('// see `docs/api.md` and "Server/x.go"\n/* docs/a.md */ x'), []);
});

test("every cross-component read in the test trees selects the job that runs the test", () => {
  const reads = scanCrossReads();
  // Vacuity guard: the scan must keep seeing the reads it was written for.
  const seen = new Set(reads.map((r) => `${r.job}|${r.path}`));
  for (const known of [
    "client|Server/ws/ready_capabilities.go",
    "client|Server/api/batch_handler.go",
    "client|Server/api/router_health.go",
    "client|docs/api.md",
    "server|docs/schema.md",
    "server|Client/src/lib/types.ts",
    "server|Client/src-tauri/tauri.conf.json",
    "browser|Client/src-tauri/tauri.conf.json",
    "rust|Server/safefetch/testdata/classify_vectors.json",
  ]) {
    assert.ok(seen.has(known), `the scan no longer sees ${known}`);
  }

  const used = new Set();
  const missing = [];
  for (const r of reads) {
    const key = `${r.file}|${r.path}`;
    if (SCAN_ALLOW.has(key)) {
      used.add(key);
      continue;
    }
    if (!classify([r.probe])[r.job]) missing.push(`${r.path} is read by ${r.file} (${r.job})`);
  }
  assert.deepEqual(
    [...new Set(missing)],
    [],
    "add each path to the matching table in scripts/ci-select.mjs, or to SCAN_ALLOW with a reason",
  );
  const stale = [...SCAN_ALLOW.keys()].filter((k) => !used.has(k));
  assert.deepEqual(stale, [], "SCAN_ALLOW entries whose read is gone");
});

// ─── The workflow side of the selection. ci.yml turns each capability into a
// job condition; these pin the shape that keeps a failed or missing selection
// from skipping anything. Text-level, like check-workflow-guards.mjs: there is
// no YAML parser among the root devDependencies.

const CI_YML = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");

/** Each top-level job: its key, `needs` list and job-level `if:` text. */
export function workflowJobs(src) {
  const body = src.slice(src.indexOf("\njobs:\n") + 1);
  const jobs = [];
  for (const block of body.split(/^(?= {2}[\w-]+:\s*$)/m).slice(1)) {
    const key = block.match(/^ {2}([\w-]+):/)[1];
    let needs = [];
    const inline = block.match(/^ {4}needs:[ \t]*(\S.*)$/m);
    if (inline) {
      needs = inline[1]
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      const list = block.match(/^ {4}needs:\s*\n((?: {6}- .*\n)+)/m);
      if (list) needs = [...list[1].matchAll(/^ {6}- ([\w-]+)/gm)].map((m) => m[1]);
    }
    const cond = block.match(/^ {4}if:[ \t]*(.*)\n((?: {6,}\S.*\n)*)/m);
    const jobIf = cond
      ? [cond[1], ...cond[2].split("\n")]
          .map((s) => s.trim())
          .filter((s) => s && s !== ">-")
          .join(" ")
      : null;
    jobs.push({ key, needs, jobIf });
  }
  return jobs;
}

/** Every `if:` line, job- or step-level, that reads a selection output. */
function selectionConditions(src) {
  return src
    .split("\n")
    .map((line, i) => ({ line: i + 1, text: line.trim() }))
    .filter(({ text }) => /^(?:- )?if:/.test(text) && text.includes("needs.changes.outputs."));
}

const GATED_IF =
  /^(?:- )?if: \$\{\{ !cancelled\(\) && (?:github\.event\.pull_request\.draft != true && )?\(needs\.changes\.result != 'success'(?: \|\| needs\.changes\.outputs\.[a-z]+ == 'true')+\) \}\}$/;

// ─── Draft pull requests. A draft runs only the QUICK jobs; every other job
// carries the draft condition and starts when the PR is marked ready. Every
// job in ci.yml is in exactly one of these two lists. Quick means a first
// signal within minutes: medians over 30 green dev pushes (2026-12) were under
// 10 minutes for each, while the full-only jobs are the long server, Rust,
// Android and browser lanes and the main-only builds. full-gate is full-only
// because it must not report from a draft run; retry-failed is quick so a
// failed quick job is still re-run once.
export const DRAFT_QUICK_JOBS = [
  "changes",
  "server-fast-checks",
  "client-check",
  "docs-consistency",
  "hygiene",
  "workflow-lint",
  "secret-scan",
  "supply-chain",
  "client-tests",
  "client-tests-tz",
  "node-policy",
  "dev-status",
  "retry-failed",
];
export const FULL_ONLY_JOBS = [
  "server-build-test",
  "server-deadlock-tags",
  "server-race-shard",
  "server-race-windows",
  "server-race",
  "server-coverage-floor",
  "rust-tests",
  "client-e2e",
  "admin-e2e",
  "client-e2e-parity-shard",
  "client-e2e-parity",
  "client-e2e-deck",
  "protocol-n1",
  "server-docker-build",
  "tauri-build",
  "client-fullstack-shard",
  "client-fullstack",
  "client-web",
  "client-native-app",
  "client-native-installer",
  "client-native-rust",
  "client-native",
  "android-build",
  "full-gate",
];

const DRAFT = "github.event.pull_request.draft != true";

/**
 * Whether a job-level `if:` skips the job on a draft whatever else it says:
 * `${{ [!cancelled() && ]<DRAFT>[ && (<rest>)] }}`, where the parentheses
 * around the rest are one balanced pair, so an `||` in it cannot reach past
 * the draft condition.
 */
export function skipsDrafts(jobIf) {
  const m = (jobIf ?? "").match(
    /^\$\{\{ (?:!cancelled\(\) && )?github\.event\.pull_request\.draft != true(?: && (\(.*\)))? \}\}$/,
  );
  if (!m) return false;
  if (m[1] === undefined) return true;
  let depth = 0;
  for (let i = 0; i < m[1].length; i++) {
    if (m[1][i] === "(") depth++;
    if (m[1][i] === ")") depth--;
    if (depth === 0 && i < m[1].length - 1) return false;
  }
  return depth === 0;
}

test("the workflow parser reads job keys, both needs spellings and a folded if", () => {
  const src = [
    "jobs:",
    "  a:",
    "    needs: changes",
    "    if: ${{ !cancelled() }}",
    "  b:",
    "    needs: [changes, a]",
    "  c:",
    "    needs:",
    "      - a",
    "      - b",
    "    if: >-",
    "      ${{ always()",
    "      && x }}",
    "    steps:",
    "",
  ].join("\n");
  assert.deepEqual(workflowJobs(src), [
    { key: "a", needs: ["changes"], jobIf: "${{ !cancelled() }}" },
    { key: "b", needs: ["changes", "a"], jobIf: null },
    { key: "c", needs: ["a", "b"], jobIf: "${{ always() && x }}" },
  ]);
});

test("retry-failed needs every other job in ci.yml", () => {
  const jobs = workflowJobs(CI_YML);
  assert.ok(jobs.length > 20, `parsed only ${jobs.length} jobs`);
  const retry = jobs.find((j) => j.key === "retry-failed");
  assert.ok(retry, "ci.yml has no retry-failed job");
  const others = jobs.map((j) => j.key).filter((k) => k !== "retry-failed");
  assert.deepEqual(
    [...new Set(retry.needs)].sort(),
    others.sort(),
    "a job left out of retry-failed's needs is never re-run",
  );
  assert.equal(retry.needs.length, new Set(retry.needs).size, "duplicate needs entry");
});

test("every ci.yml job is classed as quick or full-only for a draft, once", () => {
  const keys = workflowJobs(CI_YML).map((j) => j.key);
  const classed = [...DRAFT_QUICK_JOBS, ...FULL_ONLY_JOBS];
  assert.deepEqual(
    keys.filter((k) => !classed.includes(k)),
    [],
    "add the new job to DRAFT_QUICK_JOBS or FULL_ONLY_JOBS in scripts/ci-select.test.mjs",
  );
  assert.deepEqual(
    classed.filter((k) => !keys.includes(k)),
    [],
    "a classed job that ci.yml no longer has",
  );
  assert.deepEqual(
    classed.filter((k, i) => classed.indexOf(k) !== i),
    [],
    "a job in both lists",
  );
});

test("full-only jobs skip a draft and quick jobs do not read the draft flag", () => {
  const jobs = workflowJobs(CI_YML);
  const full = jobs.filter((j) => FULL_ONLY_JOBS.includes(j.key));
  assert.deepEqual(
    full.filter((j) => !skipsDrafts(j.jobIf)).map((j) => `${j.key}: ${j.jobIf}`),
    [],
    `use \${{ !cancelled() && ${DRAFT} && (<the rest>) }}`,
  );
  const quick = jobs.filter((j) => DRAFT_QUICK_JOBS.includes(j.key));
  assert.deepEqual(
    quick.filter((j) => (j.jobIf ?? "").includes("pull_request.draft")).map((j) => j.key),
    [],
    "a quick job must run on a draft",
  );
});

test("the draft condition must be ANDed with the rest of the if", () => {
  assert.equal(skipsDrafts(`\${{ !cancelled() && ${DRAFT} }}`), true);
  assert.equal(skipsDrafts(`\${{ ${DRAFT} && (a || b) }}`), true);
  assert.equal(skipsDrafts(`\${{ !cancelled() && ${DRAFT} && ((a) || (b)) }}`), true);
  assert.equal(skipsDrafts(`\${{ !cancelled() && ${DRAFT} && (a) || (b) }}`), false);
  assert.equal(skipsDrafts(`\${{ !cancelled() && ${DRAFT} || a }}`), false);
  assert.equal(skipsDrafts(`\${{ !cancelled() && (a || ${DRAFT}) }}`), false);
  assert.equal(skipsDrafts("${{ !cancelled() }}"), false);
  assert.equal(skipsDrafts(null), false);
});

test("full-gate needs every other job but retry-failed, and runs unless cancelled or a draft", () => {
  const jobs = workflowJobs(CI_YML);
  const gate = jobs.find((j) => j.key === "full-gate");
  assert.ok(gate, "ci.yml has no full-gate job");
  const others = jobs.map((j) => j.key).filter((k) => k !== "full-gate" && k !== "retry-failed");
  assert.deepEqual(
    [...new Set(gate.needs)].sort(),
    others.sort(),
    "a job left out of full-gate's needs can be red or missing while the gate is green",
  );
  assert.equal(gate.needs.length, new Set(gate.needs).size, "duplicate needs entry");
  // !cancelled() runs it when a needed job failed, so it fails too; always()
  // would also run it in a cancelled run, and a bare condition would skip it
  // (pending, not red) whenever anything it needs failed.
  assert.equal(gate.jobIf, `\${{ !cancelled() && ${DRAFT} }}`);
  assert.match(
    CI_YML,
    /^ {2}full-gate:\n(?: {4}.*\n| {6}.*\n)*? {4}uses: \.\/\.github\/workflows\/ci-full-gate\.yml\n {4}with:\n {6}results: \$\{\{ toJSON\(needs\) \}\}\n/m,
    "full-gate calls ci-full-gate.yml with toJSON(needs)",
  );
});

test("ci-full-gate.yml passes only when every needed job succeeded or was skipped", () => {
  const gateYml = readFileSync(join(REPO, ".github/workflows/ci-full-gate.yml"), "utf8");
  const block = gateYml.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m);
  assert.ok(block, "no run block in ci-full-gate.yml");
  const script = block[1].replace(/^ {10}/gm, "");
  const gate = (results) => {
    try {
      execFileSync("bash", ["-c", script], {
        env: { ...process.env, RESULTS: results },
        stdio: "pipe",
      });
      return "pass";
    } catch {
      return "fail";
    }
  };
  const needs = (...results) =>
    JSON.stringify(
      Object.fromEntries(results.map((r, i) => [`job${i}`, { result: r, outputs: {} }])),
    );
  assert.equal(gate(needs("success", "skipped", "success")), "pass");
  assert.equal(gate(needs("success", "failure")), "fail");
  assert.equal(gate(needs("success", "cancelled")), "fail");
  assert.equal(gate(needs("skipped", "")), "fail");
  assert.equal(gate("{}"), "fail");
  assert.equal(gate(""), "fail");
  assert.equal(gate("[]"), "fail");
});

test("every condition on a selection output runs when the selection did not succeed", () => {
  // `needs.changes.result != 'success' ||` is what makes a failed selection run
  // the job; `!cancelled()` keeps it from being skipped with its failed need.
  const conds = selectionConditions(CI_YML);
  assert.ok(conds.length >= 18, `found only ${conds.length} gated conditions`);
  const bad = conds.filter(({ text }) => !GATED_IF.test(text)).map((c) => `ci.yml:${c.line}`);
  assert.deepEqual(
    bad,
    [],
    "use: ${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.<cap> == 'true') }}",
  );
});

test("every selection output ci.yml reads is a capability, and every capability is read", () => {
  const read = new Set([...CI_YML.matchAll(/needs\.changes\.outputs\.([a-z]+)/g)].map((m) => m[1]));
  const declared = new Set(
    [...CI_YML.matchAll(/^ {6}([a-z]+): \$\{\{ steps\.select\.outputs\.\1 \}\}$/gm)].map(
      (m) => m[1],
    ),
  );
  assert.deepEqual(
    [...read].filter((c) => !CAPABILITIES.includes(c)),
    [],
    "an output ci-select never writes reads as empty",
  );
  assert.deepEqual(
    CAPABILITIES.filter((c) => !read.has(c)),
    [],
    "a capability no job reads",
  );
  assert.deepEqual([...declared].sort(), [...CAPABILITIES].sort(), "the changes job's outputs");
});

test("the changes job and the server legs carry no gating of their own", () => {
  const jobs = workflowJobs(CI_YML);
  const changes = jobs.find((j) => j.key === "changes");
  assert.equal(changes?.jobIf, null, "changes must run on every event");
  // A job-level if is evaluated before matrix expansion; a skipped leg would
  // report one unexpanded name and the two required contexts would never exist.
  // The draft condition is the one exception: a draft cannot be merged, and
  // the ready run expands the matrix.
  const server = jobs.find((j) => j.key === "server-build-test");
  assert.equal(server?.jobIf, `\${{ !cancelled() && ${DRAFT} }}`);
  // Every job that waits on changes must survive a failed changes job.
  for (const j of jobs.filter((x) => x.needs.includes("changes") && x.key !== "retry-failed")) {
    assert.match(j.jobIf ?? "", /!cancelled\(\)|always\(\)/, `${j.key} needs a status function`);
  }
});
