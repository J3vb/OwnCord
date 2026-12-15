#!/usr/bin/env node
// Fail when a workflow that consumes a metered credential loses one of its
// guards (L-16).
//
//   node scripts/checks/check-workflow-guards.mjs
//   node --test scripts/checks/check-workflow-guards.test.mjs
//
// Why this exists rather than trusting review: the guards below are three lines
// in a YAML file that nothing else verifies. actionlint checks expression
// syntax and action inputs — it has no concept of authorization or of cost, and
// `if: contains(...)` is valid input to it whatever the expression says. A
// dependency the guards rely on can also be updated by a routine bump, so the
// repository asserts its own invariants here instead of inheriting them.
//
// Deliberately text-level, not YAML-parsed: there is no YAML parser among the
// root devDependencies, and adding one to assert "this file contains a
// timeout-minutes key" would be a dependency bought for a substring search. The
// cost is that these checks are about presence and shape, not semantics — which
// is the honest limit of what a regression test can claim here.
//
// Known limits: text-level. It assumes 2-space job indentation and a job-level
// `if:`, and does not parse YAML edge cases beyond that.
//
// Scope: every workflow that references a metered credential or the agent
// action (see SPENDS below), found by reading the files rather than from a
// list, so a new workflow that spends is checked from its first commit.
// Separately, every workflow is checked for a reference to the updater signing
// key, which only release.yml may hold.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// What makes a workflow or a job metered: a model credential (secrets.X,
// secrets['X'], or an env var of that name) or the agent action itself.
const SPENDS =
  /\b(?:ANTHROPIC_[A-Z0-9_]+|CLAUDE_CODE_OAUTH_TOKEN)\b|anthropics\/claude-code(?:-base)?-action\b/;

// YAML comments are not uses. A `#` inside a quoted string is rare enough in
// these files that the text-level cut is accepted.
const uncommented = (src) =>
  src
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n");

const spends = (text) => SPENDS.test(uncommented(text));

// The text of each job under `jobs:`, header line included.
const jobsOf = (src) =>
  (src.split(/^jobs:\s*$/m)[1] ?? "")
    .split(/^(?=  (?:[\w-]+|"[^"]+"|'[^']+'):\s*(?:#.*)?$)/m)
    .filter((job) => /^  \S/.test(job));

// The job's own `if:`, with any block-scalar continuation lines.
const jobIf = (job) => job.match(/^ {4}if:.*\n(?: {5,}.*\n?)*/m)?.[0] ?? "";

/** Names of the workflows that spend, so must carry every guard in CHECKS. */
export function meteredWorkflows(workflows) {
  return workflows.filter(({ src }) => spends(src)).map(({ name }) => name);
}

// Each check is (name, test, why). `why` is the failure message: it states the
// invariant a contributor has to restore, not the history behind it.
// The text of each job under `jobs:` that tests github.actor. Concurrency must
// live in that block: a workflow-level group, or one on another job, is joined
// by runs the actor condition skips and can cancel a live run.
const gatedJobs = (src) => jobsOf(src).filter((job) => /github\.actor/.test(jobIf(job)));

// The indented body of a gated job's own `concurrency:` mapping, so a `group` or
// `cancel-in-progress` key elsewhere in the job (an env, a step) cannot satisfy it.
const concurrencyBlocks = (src) =>
  gatedJobs(src).map((job) => job.match(/^ {4}concurrency:\s*\n((?: {5,}\S.*\n?)*)/m)?.[1] ?? "");

// At least one gated job, and every one of them must pass.
const gatedAll = (blocks, test) => blocks.length > 0 && blocks.every(test);

export const CHECKS = [
  {
    name: "timeout-minutes",
    test: (src) => /^\s*timeout-minutes:\s*\d+\s*$/m.test(src),
    why: "a workflow consuming a metered credential must declare timeout-minutes; without one it inherits GitHub's 360-minute default",
  },
  {
    name: "concurrency group",
    test: (src) => gatedAll(concurrencyBlocks(src), (b) => /^\s*group:\s*\S/m.test(b)),
    why: "a workflow consuming a metered credential must declare a concurrency group so repeated triggers collapse instead of running in parallel",
  },
  {
    name: "cancel-in-progress",
    test: (src) =>
      gatedAll(concurrencyBlocks(src), (b) => /^\s*cancel-in-progress:\s*true\s*$/m.test(b)),
    why: "the concurrency group must set cancel-in-progress: true, or superseded runs keep spending",
  },
  {
    name: "actor allowlist",
    // The job condition must test who triggered the run, not only what the
    // trigger text says. A content-only condition is satisfied by anyone.
    test: (src) => /github\.actor/.test(src) && /\bif:/.test(src),
    why: "the job condition must constrain github.actor, not only the trigger text — a content-only condition places no limit on who can start a run",
  },
  {
    name: "actor allowlist on every spending job",
    // A second job that uses the credential is not covered by the first job's
    // condition, and the concurrency checks above only see gated jobs.
    // A workflow-level env hands the credential to every job.
    test: (src) => {
      const workflowWide = spends(src.split(/^jobs:\s*$/m)[0]);
      return jobsOf(src)
        .filter((job) => workflowWide || spends(job))
        .every((job) => /github\.actor/.test(jobIf(job)));
    },
    why: "every job that uses the metered credential or the agent action (all jobs, when a workflow-level env holds it) must carry its own job-level `if:` that constrains github.actor",
  },
];

export function auditWorkflow(src) {
  return CHECKS.filter((c) => !c.test(src)).map((c) => ({ name: c.name, why: c.why }));
}

// The updater signing key (and its password) is handed to release.yml only.
// Any other workflow that references it hands the key every client trusts to
// build steps a pull request controls.
const SIGNING_KEY_HOLDER = "release.yml";

export function signingKeyHolders(workflows) {
  return workflows
    .filter(({ name, src }) => name !== SIGNING_KEY_HOLDER && /TAURI_SIGNING_PRIVATE_KEY/.test(src))
    .map(({ name }) => name);
}

// Inside release.yml, a step that holds an updater signing key (client or
// server) runs the signer and nothing else: no dependency install, no build,
// no other npx tool. Installs and builds run their dependencies' code, so they
// happen in steps without the key.
const UPDATER_KEY_SECRET =
  /secrets\.(TAURI_SIGNING_PRIVATE_KEY|SERVER_UPDATE_SIGNING_PRIVATE_KEY)\b/;
const NOT_A_SIGNER =
  /\bnpm\s+(ci|install|i|run|exec)\b|\btauri\s+(android\s+)?build\b|\bcargo\s|\bnpx\s+(?!tauri\s+signer\s+sign\b)\S/;

export function signingStepsDoingMore(src) {
  return src
    .split(/^ {6}- /m)
    .slice(1)
    .filter((step) => UPDATER_KEY_SECRET.test(step))
    .filter((step) =>
      step
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .some((line) => NOT_A_SIGNER.test(line)),
    )
    .map((step) => step.match(/^(?:name: )?(.*)$/m)?.[1] ?? "<unnamed step>");
}

// e2e-auto-confirm skips the native certificate-pin confirmation dialog. Only
// ci.yml's native E2E build may enable it; shipped builds (release, nightly,
// artifact smoke) must keep the dialog.
const AUTO_CONFIRM_HOLDER = "ci.yml";

export function autoConfirmEnablers(workflows) {
  return workflows
    .filter(({ name, src }) => name !== AUTO_CONFIRM_HOLDER && /e2e-auto-confirm/.test(src))
    .map(({ name }) => name);
}

export function autoConfirmIsDefault(cargoSrc) {
  return /^default\s*=\s*\[[^\]]*e2e-auto-confirm/m.test(cargoSrc);
}

// Any other Cargo.toml line that names the feature: another feature that
// implies it would switch it on whenever that feature is on (default included).
// Only its own definition line may name it.
export function autoConfirmCargoRefs(cargoSrc) {
  return cargoSrc
    .split("\n")
    .map((text, i) => ({ text: text.replace(/#.*$/, ""), line: i + 1 }))
    .filter(({ text }) => /e2e-auto-confirm/.test(text) && !/^\s*e2e-auto-confirm\s*=/.test(text))
    .map(({ line }) => line);
}

// Tauri passes a config file's build.features to every cargo build it runs,
// release builds included, and merges the platform files (tauri.<os>.conf.json)
// into tauri.conf.json; release.yml builds through Client/package.json's
// `tauri` script. None of these may name the feature: the E2E build passes it
// on its own command line.
export const TAURI_CONFIG = /^(?:tauri(?:\.[\w-]+)?\.conf\.json5?|Tauri(?:\.[\w-]+)?\.toml)$/;

export function autoConfirmInBuildConfigs(files) {
  return files.filter(({ src }) => /e2e-auto-confirm/.test(src)).map(({ name }) => name);
}

// The desktop artifact smoke and the Android emulator smoke run inside the
// tag-triggered release and, on the schedule, build dev in the default
// branch's context, so none of their files may restore or save a cache.
// Text-level, per step: a cache action, or a setup action whose built-in cache
// is not switched off.
export const NO_CACHE_WORKFLOWS = [
  "client-artifact-smoke.yml",
  "client-artifact-smoke-target.yml",
  "android-emulator-smoke.yml",
];

export function cacheSteps(src) {
  const lines = src.split("\n");
  const starts = lines.flatMap((text, i) => (/^\s*- /.test(text) ? [i] : []));
  return starts
    .map((start, k) => ({
      line: start + 1,
      text: lines.slice(start, starts[k + 1] ?? lines.length).join("\n"),
    }))
    .filter(({ text }) => {
      const uses = /^\s*-?\s*uses:\s*([^@\s]+)/m.exec(text)?.[1]?.toLowerCase() ?? "";
      if (/^actions\/cache(?:\/|$)/.test(uses) || uses === "swatinem/rust-cache") return true;
      if (uses === "actions/setup-node") {
        return (
          !/^\s*package-manager-cache:\s*false\s*$/m.test(text) ||
          /^\s*cache:\s*(?!false\s*$)\S/m.test(text)
        );
      }
      if (uses === "actions/setup-go") return !/^\s*cache:\s*false\s*$/m.test(text);
      return false;
    })
    .map(({ line }) => line);
}

// The Linux client links gstreamer-rs for native camera capture, whose -sys
// crates probe pkg-config at build time. An apt install that sets up a Tauri
// build (it lists libwebkit2gtk-4.1-dev) without these fails the build.
const GSTREAMER_BUILD_DEPS = ["libgstreamer1.0-dev", "libgstreamer-plugins-base1.0-dev"];

export function gstreamerBuildDepsMissing(workflows) {
  return workflows
    .filter(({ src }) =>
      // One install command: from `apt-get install` through its `\` continuations.
      (src.match(/apt-get install(?:[^\n]*\\\n)*[^\n]*/g) ?? []).some(
        (cmd) =>
          /\blibwebkit2gtk-4\.1-dev\b/.test(cmd) &&
          !GSTREAMER_BUILD_DEPS.every((dep) => cmd.includes(dep)),
      ),
    )
    .map(({ name }) => name);
}

// `playwright install --with-deps` and the standalone `playwright install-deps`
// both run `apt-get update && apt-get install` internally with no bound, so a hung
// runner mirror holds the step until the job's own timeout cancels it and the
// failure is attributed to the job, not the step. Every workflow installs the
// browser through scripts/ci/playwright-install.sh, which splits the apt phase
// from the download and bounds apt itself; that script is the one allowed caller.
export function unboundedPlaywrightInstalls(workflows) {
  return workflows.flatMap(({ name, src }) =>
    src
      .split("\n")
      .map((text, i) => ({ name, line: i + 1, text }))
      .filter(
        ({ text }) =>
          !/^\s*#/.test(text) &&
          /\bplaywright\s+(?:install\b.*--with-deps\b|install-deps\b)/.test(text),
      )
      .map(({ name, line }) => ({ name, line })),
  );
}

function main() {
  const failures = [];

  const workflowsDir = join(ROOT, ".github/workflows");
  const workflows = readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => ({ name, src: readFileSync(join(workflowsDir, name), "utf8") }));

  const metered = meteredWorkflows(workflows);
  for (const { name: file, src } of workflows.filter(({ name }) => metered.includes(name))) {
    for (const { name, why } of auditWorkflow(src)) {
      failures.push(`.github/workflows/${file}: missing ${name} — ${why}`);
    }
  }
  for (const name of signingKeyHolders(workflows)) {
    failures.push(
      `.github/workflows/${name}: references the updater signing key — only ${SIGNING_KEY_HOLDER} may sign; build unsigned elsewhere`,
    );
  }

  const release = workflows.find(({ name }) => name === SIGNING_KEY_HOLDER);
  for (const step of release ? signingStepsDoingMore(release.src) : []) {
    failures.push(
      `.github/workflows/${SIGNING_KEY_HOLDER}: step "${step}" holds an updater signing key and also installs, builds or runs another tool — give that its own step without the key`,
    );
  }

  for (const name of autoConfirmEnablers(workflows)) {
    failures.push(
      `.github/workflows/${name}: enables e2e-auto-confirm — only ${AUTO_CONFIRM_HOLDER} may; shipped builds must keep the native cert-pin dialog`,
    );
  }
  for (const name of gstreamerBuildDepsMissing(workflows)) {
    failures.push(
      `.github/workflows/${name}: installs Tauri's Linux build deps without ${GSTREAMER_BUILD_DEPS.join(" and ")} — the client's gstreamer-sys build needs them`,
    );
  }
  for (const { name, src } of workflows.filter(({ name }) => NO_CACHE_WORKFLOWS.includes(name))) {
    for (const line of cacheSteps(src)) {
      failures.push(
        `.github/workflows/${name}:${line}: restores or saves a cache — this workflow runs in the release and builds dev on the default branch's schedule, so it must use none (set package-manager-cache: false / cache: false)`,
      );
    }
  }
  for (const { name, line } of unboundedPlaywrightInstalls(workflows)) {
    failures.push(
      `.github/workflows/${name}:${line}: runs \`playwright install --with-deps\` or \`playwright install-deps\` directly — use \`bash ../scripts/ci/playwright-install.sh\` so the apt phase is bounded and attributed to its own step`,
    );
  }
  const cargo = "Client/src-tauri/Cargo.toml";
  const cargoSrc = readFileSync(join(ROOT, cargo), "utf8");
  if (autoConfirmIsDefault(cargoSrc)) {
    failures.push(
      `${cargo}: e2e-auto-confirm is in the default features — shipped builds would skip the cert-pin dialog`,
    );
  }
  for (const line of autoConfirmCargoRefs(cargoSrc)) {
    failures.push(
      `${cargo}:${line}: names e2e-auto-confirm outside its own definition — no other feature may imply it`,
    );
  }
  const configs = [
    ...readdirSync(join(ROOT, "Client/src-tauri"))
      .filter((name) => TAURI_CONFIG.test(name))
      .map((name) => `Client/src-tauri/${name}`),
    "Client/package.json",
  ].map((name) => ({ name, src: readFileSync(join(ROOT, name), "utf8") }));
  for (const name of autoConfirmInBuildConfigs(configs)) {
    failures.push(
      `${name}: names e2e-auto-confirm — release builds read this file too; only the E2E build's own command line may enable it`,
    );
  }

  if (failures.length) {
    console.error(`\n${failures.length} workflow guard(s) missing:\n`);
    for (const f of failures) console.error(`  ${f}`);
    console.error(
      "\nThese guards bound who can start a metered run, how long it may last, which workflow may sign updates, and what a Linux client build installs.",
    );
    process.exit(1);
  }
  console.log(
    `${CHECKS.length} guard(s) present in ${metered.length} metered workflow(s): ${metered.join(", ")}`,
  );
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) main();
