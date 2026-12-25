import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  auditWorkflow,
  autoConfirmEnablers,
  autoConfirmCargoRefs,
  autoConfirmInBuildConfigs,
  autoConfirmIsDefault,
  cacheSteps,
  gstreamerBuildDepsMissing,
  meteredWorkflows,
  NO_CACHE_WORKFLOWS,
  unboundedPlaywrightInstalls,
  signingKeyHolders,
  signingStepsDoingMore,
  TAURI_CONFIG,
} from "./check-workflow-guards.mjs";
import { readFileSync } from "node:fs";

const good = [
  "name: X",
  "jobs:",
  "  j:",
  "    concurrency:",
  "      group: x-${{ github.event.issue.number }}",
  "      cancel-in-progress: true",
  "    if: |",
  "      contains(fromJSON('[\"someone\"]'), github.actor) && true",
  "    runs-on: ubuntu-latest",
  "    timeout-minutes: 30",
].join("\n");

const missing = (src) => auditWorkflow(src).map((f) => f.name);

test("a fully guarded workflow reports nothing", () => {
  assert.equal(auditWorkflow(good).length, 0);
});

test("a missing timeout-minutes is caught", () => {
  assert.ok(missing(good.replace("    timeout-minutes: 30", "")).includes("timeout-minutes"));
});

test("a missing concurrency group is caught", () => {
  assert.ok(missing(good.replace("concurrency:", "# concurrency:")).includes("concurrency group"));
});

test("concurrency on a different job or at workflow level does not count", () => {
  const body = good.split("\n").slice(3, 6);
  const bare = good.replace(body.join("\n") + "\n", "");
  const other = (extra) => bare.replace("jobs:\n", "jobs:\n" + extra);
  assert.ok(missing(other("  other:\n" + body.join("\n") + "\n")).includes("concurrency group"));
  assert.ok(
    missing("concurrency:\n  group: g\n  cancel-in-progress: true\n" + bare).includes(
      "concurrency group",
    ),
  );
});

test("concurrency keys outside the gated job's own concurrency block do not count", () => {
  const bare = good.replace(/    concurrency:\n.*\n.*\n/, "");
  const other = "\n  other:\n    concurrency:\n      group: g\n      cancel-in-progress: true\n";
  // concurrency only on an unrelated job, which sits after the gated one
  assert.ok(missing(bare + other).includes("concurrency group"));
  assert.ok(missing(bare + other).includes("cancel-in-progress"));
  // keys elsewhere in the gated job, with a concurrency block that lacks them
  const stray = bare.replace(
    "    runs-on",
    "    concurrency:\n      queue: x\n    env:\n      group: g\n      cancel-in-progress: true\n    runs-on",
  );
  assert.ok(missing(stray).includes("concurrency group"));
  assert.ok(missing(stray).includes("cancel-in-progress"));
});

test("every actor-gated job needs its own concurrency block", () => {
  const second = "\n  second:\n    if: github.actor == 'x'\n    runs-on: ubuntu-latest";
  assert.ok(missing(good + second).includes("concurrency group"));
  assert.ok(missing(good + second).includes("cancel-in-progress"));
});

test("a gated job header with a trailing comment or quoted key still splits", () => {
  for (const header of ["  second: # metered job", '  "second":', "  'second': # x"]) {
    const second = `\n${header}\n    if: github.actor == 'x'\n    runs-on: ubuntu-latest`;
    assert.ok(missing(good + second).includes("concurrency group"), header);
  }
});

test("a helper job that mentions github.actor outside its if is not gated", () => {
  const helper = (body) => `\n  helper:\n    runs-on: ubuntu-latest\n${body}`;
  assert.equal(auditWorkflow(good + helper("    env:\n      A: ${{ github.actor }}")).length, 0);
  assert.equal(
    auditWorkflow(good + helper("    steps:\n      - run: echo ${{ github.actor }}")).length,
    0,
  );
});

test("cancel-in-progress: false is caught", () => {
  assert.ok(
    missing(good.replace("  cancel-in-progress: true", "  cancel-in-progress: false")).includes(
      "cancel-in-progress",
    ),
  );
});

test("a condition with no actor term is caught", () => {
  assert.ok(
    missing(good.replace("contains(fromJSON('[\"someone\"]'), github.actor) && ", "")).includes(
      "actor allowlist",
    ),
  );
});

// The shapes that must NOT trip it.
test("any positive timeout satisfies the check, not one specific value", () => {
  assert.equal(auditWorkflow(good.replace("timeout-minutes: 30", "timeout-minutes: 5")).length, 0);
});

test("the concurrency key is not prescribed, only its presence", () => {
  assert.equal(auditWorkflow(good.replace("github.event.issue.number", "github.ref")).length, 0);
});

// A commented-out guard is not a guard.
test("a commented-out timeout does not count", () => {
  assert.ok(
    missing(good.replace("    timeout-minutes: 30", "    # timeout-minutes: 30")).includes(
      "timeout-minutes",
    ),
  );
});

// The updater signing key is released to release.yml only.
test("the signing key referenced outside release.yml is caught", () => {
  const ref = "TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}";
  assert.deepEqual(
    signingKeyHolders([
      { name: "release.yml", src: ref },
      { name: "ci.yml", src: ref },
      { name: "nightly.yml", src: "run: npm run tauri build" },
    ]),
    ["ci.yml"],
  );
});

test("the signing key password counts as the key", () => {
  assert.deepEqual(
    signingKeyHolders([
      { name: "ci.yml", src: "p: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}" },
    ]),
    ["ci.yml"],
  );
});

test("the signing key read by bracket or set as an env var from another secret is caught", () => {
  assert.deepEqual(
    signingKeyHolders([
      { name: "a.yml", src: "k: ${{ secrets['TAURI_SIGNING_PRIVATE_KEY'] }}" },
      { name: "b.yml", src: "TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.OTHER_ALIAS }}" },
    ]),
    ["a.yml", "b.yml"],
  );
});

// In release.yml a step holding an updater signing key runs only the signer.
const keyStep = (name, run, secret = "TAURI_SIGNING_PRIVATE_KEY") =>
  [
    `      - name: ${name}`,
    "        env:",
    `          KEY: \${{ secrets.${secret} }}`,
    "        run: |",
    ...run.map((l) => `          ${l}`),
    "",
  ].join("\n");

test("a signing step that only signs passes", () => {
  const src = [
    "jobs:",
    "  a:",
    "    steps:",
    "      - name: Install npm dependencies",
    "        run: npm ci",
    keyStep("Sign", ["# npm ci ran in the step above", 'npx tauri signer sign -p "$P" f']),
    keyStep(
      "Sign server",
      ['npx tauri signer sign -f "$K" f'],
      "SERVER_UPDATE_SIGNING_PRIVATE_KEY",
    ),
  ].join("\n");
  assert.deepEqual(signingStepsDoingMore(src), []);
});

test("a signing step that installs, builds or runs another tool is caught", () => {
  const src = [
    "jobs:",
    "  a:",
    "    steps:",
    keyStep("Build", ["npm run tauri build -- --bundles deb"]),
    keyStep(
      "Install and sign",
      ["npm ci", "npx tauri signer sign f"],
      "SERVER_UPDATE_SIGNING_PRIVATE_KEY",
    ),
    keyStep("Android", ["npx tauri android build --apk"]),
    keyStep("Other tool", ["npx some-tool f"]),
    keyStep("Cargo", ["cargo build --release"]),
    "      - name: Unrelated",
    "        run: npm ci",
  ].join("\n");
  assert.deepEqual(signingStepsDoingMore(src), [
    "Build",
    "Install and sign",
    "Android",
    "Other tool",
    "Cargo",
  ]);
});

test("release.yml keeps the updater signing keys out of installs and builds", () => {
  const src = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.ok((src.match(/secrets\.TAURI_SIGNING_PRIVATE_KEY\b/g) ?? []).length >= 5);
  assert.deepEqual(signingStepsDoingMore(src), []);
});

// e2e-auto-confirm skips the native cert-pin dialog; only ci.yml's E2E build may enable it.
test("e2e-auto-confirm enabled outside ci.yml is caught", () => {
  const on = "run: npm run tauri build -- --features e2e-auto-confirm";
  assert.deepEqual(
    autoConfirmEnablers([
      { name: "ci.yml", src: on },
      { name: "release.yml", src: on },
      { name: "nightly.yml", src: "run: npm run tauri build" },
    ]),
    ["release.yml"],
  );
});

test("e2e-auto-confirm in the default features is caught", () => {
  assert.equal(
    autoConfirmIsDefault('[features]\ndefault = ["devtools", "e2e-auto-confirm"]\n'),
    true,
  );
  assert.equal(autoConfirmIsDefault("[features]\ndefault = []\ne2e-auto-confirm = []\n"), false);
});

// The Linux client links gstreamer-rs (native camera), so every apt install that
// sets up a Tauri build (it carries libwebkit2gtk-4.1-dev) needs the GStreamer
// dev packages too, or gstreamer-sys's pkg-config probe fails the build.
test("a Tauri build install without the GStreamer dev packages is caught", () => {
  const install = (...pkgs) =>
    ["      - run: |", "          sudo apt-get update", "          sudo apt-get install -y \\"]
      .concat(pkgs.map((p, i) => `            ${p}${i < pkgs.length - 1 ? " \\" : ""}`))
      .join("\n");
  assert.deepEqual(
    gstreamerBuildDepsMissing([
      {
        name: "full.yml",
        src: install(
          "libwebkit2gtk-4.1-dev",
          "libgstreamer1.0-dev",
          "libgstreamer-plugins-base1.0-dev",
        ),
      },
      { name: "bare.yml", src: install("libwebkit2gtk-4.1-dev", "libgtk-3-dev") },
      {
        name: "half.yml",
        src: `${install("libwebkit2gtk-4.1-dev", "libgstreamer1.0-dev")}\n${install("k6")}`,
      },
      { name: "driver.yml", src: install("webkit2gtk-driver", "xvfb") },
    ]),
    ["bare.yml", "half.yml"],
  );
});

// `playwright install --with-deps` and the standalone `playwright install-deps`
// both run apt with no bound; a dead runner mirror then holds the step until the
// job times out. The shared script bounds apt.
test("a direct `playwright install --with-deps` or `install-deps` step is caught", () => {
  const step = (cmd) => `      - name: Install Playwright browser\n        run: ${cmd}`;
  assert.deepEqual(
    unboundedPlaywrightInstalls([
      { name: "bad.yml", src: `steps:\n${step("npx playwright install --with-deps chromium")}` },
      { name: "short.yml", src: "      - run: npx playwright install --with-deps chromium" },
      { name: "deps-only.yml", src: "      - run: npx playwright install-deps chromium" },
      { name: "shared.yml", src: step("bash ../scripts/ci/playwright-install.sh") },
      { name: "browser-only.yml", src: step("npx playwright install chromium") },
      { name: "comment.yml", src: "      # was: npx playwright install --with-deps chromium" },
    ]),
    [
      { name: "bad.yml", line: 3 },
      { name: "short.yml", line: 1 },
      { name: "deps-only.yml", line: 1 },
    ],
  );
});

// The metered set is read from the workflow files, not from a list.
test("a workflow that spends is found without being listed", () => {
  const action =
    "      - uses: anthropics/claude-code-action@0123456789abcdef0123456789abcdef01234567 # v1";
  assert.deepEqual(
    meteredWorkflows([
      { name: "claude.yml", src: action },
      { name: "zz.yml", src: "        env:\n          KEY: ${{ secrets.ANTHROPIC_API_KEY }}" },
      { name: "bracket.yml", src: "          k: ${{ secrets['CLAUDE_CODE_OAUTH_TOKEN'] }}" },
      { name: "base.yml", src: "      - uses: anthropics/claude-code-base-action@v1" },
      { name: "ci.yml", src: "  # anthropics/claude-code-action pins a moving branch\n  j:" },
      { name: "plain.yml", src: "      - run: npm test" },
    ]),
    ["claude.yml", "zz.yml", "bracket.yml", "base.yml"],
  );
});

test("the real claude.yml is found as metered and nothing unexpected is", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const workflows = readdirSync(dir)
    .filter((n) => /\.ya?ml$/.test(n))
    .map((name) => ({ name, src: readFileSync(new URL(name, dir), "utf8") }));
  assert.deepEqual(meteredWorkflows(workflows), ["claude.yml"]);
});

const spendingStep =
  "    steps:\n      - uses: anthropics/claude-code-action@v1\n        with:\n          token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n";

test("a second, ungated job that spends is caught", () => {
  assert.equal(auditWorkflow(good + "\n" + spendingStep).length, 0, "the gated job may spend");
  const second = "\n  second:\n    runs-on: ubuntu-latest\n" + spendingStep;
  assert.ok(missing(good + second).includes("actor allowlist on every spending job"));
});

test("a spending job whose actor term is outside its if is caught", () => {
  const second =
    "\n  second:\n    if: contains(github.event.comment.body, '@claude')\n    env:\n      WHO: ${{ github.actor }}\n" +
    spendingStep;
  assert.ok(missing(good + second).includes("actor allowlist on every spending job"));
});

test("a workflow-level credential needs every job gated", () => {
  const wide = "env:\n  KEY: ${{ secrets.ANTHROPIC_API_KEY }}\n" + good;
  assert.equal(auditWorkflow(wide).length, 0);
  const helper = "\n  helper:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n";
  assert.ok(missing(wide + helper).includes("actor allowlist on every spending job"));
});

// Tauri passes a config's build.features to release builds too, and release
// builds run through Client/package.json's scripts.
test("e2e-auto-confirm in a Tauri config file or the client package.json is caught", () => {
  const on = JSON.stringify({ build: { features: ["e2e-auto-confirm"] } });
  assert.deepEqual(
    autoConfirmInBuildConfigs([
      { name: "tauri.conf.json", src: on },
      { name: "tauri.windows.conf.json", src: on },
      { name: "tauri.android.conf.json", src: "{}" },
      { name: "Tauri.toml", src: 'features = ["e2e-auto-confirm"]' },
      { name: "package.json", src: '{"scripts":{"tauri":"tauri --features e2e-auto-confirm"}}' },
      { name: "package.json", src: '{"scripts":{"tauri":"tauri"}}' },
    ]),
    ["tauri.conf.json", "tauri.windows.conf.json", "Tauri.toml", "package.json"],
  );
});

test("every Tauri config file name is in scope", () => {
  for (const n of [
    "tauri.conf.json",
    "tauri.windows.conf.json",
    "tauri.linux.conf.json5",
    "Tauri.toml",
    "Tauri.macos.toml",
  ]) {
    assert.ok(TAURI_CONFIG.test(n), n);
  }
  for (const n of ["deny.toml", "Cargo.toml", "tauri.conf.json.bak"]) {
    assert.ok(!TAURI_CONFIG.test(n), n);
  }
});

test("a feature that implies e2e-auto-confirm is caught; its own definition is not", () => {
  const cargo = [
    "[features]",
    'default = ["devtools"]',
    'devtools = ["tauri/devtools", "e2e-auto-confirm"]',
    "# e2e-auto-confirm: test only",
    "e2e-auto-confirm = []",
  ].join("\n");
  assert.deepEqual(autoConfirmCargoRefs(cargo), [3]);
  assert.deepEqual(autoConfirmCargoRefs("[features]\ne2e-auto-confirm = []\n"), []);
});

// The artifact smoke builds a dev revision in the default branch's context and
// runs inside the release: no step may restore or save a cache.
test("a cache step in a no-cache workflow is caught", () => {
  const src = [
    "    steps:",
    "      - uses: actions/checkout@abc # v7",
    "      - uses: actions/setup-node@abc # v7",
    "        with:",
    "          node-version: 26",
    "          package-manager-cache: false",
    "      - uses: actions/setup-node@abc # v7",
    "        with:",
    "          node-version: 26",
    "      - uses: actions/setup-node@abc # v7",
    "        with:",
    "          cache: npm",
    "          package-manager-cache: false",
    "      - uses: actions/setup-go@abc # v7",
    "        with:",
    "          cache: false",
    "      - uses: actions/setup-go@abc # v7",
    "      - uses: actions/cache/restore@abc # v6",
    "      - name: Rust cache",
    "        uses: Swatinem/rust-cache@abc # v2",
    "      - run: echo cache: npm",
  ].join("\n");
  assert.deepEqual(cacheSteps(src), [7, 10, 17, 18, 19]);
});

test("the release-path smoke workflows restore and save no cache", async () => {
  const { readFileSync } = await import("node:fs");
  for (const name of NO_CACHE_WORKFLOWS) {
    const src = readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8");
    assert.deepEqual(cacheSteps(src), [], name);
  }
});
