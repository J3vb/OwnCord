// Every Playwright spec under tests/e2e/ must be selected by at least one
// project of one Playwright config. A config that lists its specs by name (the
// smoke, Deck, native and artifact configs) runs only what it names, so a new
// or renamed spec can fall out of every run while each job stays green.
//
//   node scripts/check-e2e-specs.mjs
//   node --test scripts/check-e2e-specs.test.mjs
//
// It asks Playwright itself (`--list`) what each config selects, so the
// answer follows Playwright's own testDir, testMatch and testIgnore rules.
// Nothing runs and no browser is needed.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Client/ — the paths below are relative to it. */
const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const E2E_DIR = "tests/e2e";

/** A file Playwright would treat as a test file in some config. */
const SPEC_FILE = /\.(?:spec|measure)\.ts$/;

/**
 * Specs that are in no config on purpose, each with the reason. Keep it empty
 * unless a spec really must not run anywhere; a spec waiting on a fix belongs
 * in tests/e2e/quarantine.json instead.
 */
export const ALLOWED_UNSELECTED = {};

/** Every Playwright config: the base one and each under tests/e2e/config/. */
export function listConfigs(root = CLIENT) {
  const dir = join(root, E2E_DIR, "config");
  const named = readdirSync(dir)
    .filter((f) => /^playwright\.config\..+\.ts$/.test(f))
    .sort()
    .map((f) => `${E2E_DIR}/config/${f}`);
  return ["playwright.config.ts", ...named];
}

/** Every spec file under tests/e2e/, as a Client-relative path with `/`. */
export function listSpecFiles(root = CLIENT) {
  const found = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(child);
      } else if (SPEC_FILE.test(entry.name)) {
        found.push(child);
      }
    }
  };
  walk(E2E_DIR);
  return found.sort();
}

/**
 * The files a `--list --reporter=json` report names, as Client-relative paths.
 * Suite files are relative to the report's rootDir.
 */
export function filesInReport(report, root = CLIENT) {
  const files = new Set();
  const rootDir = report.config.rootDir;
  const walk = (suite) => {
    if ((suite.specs ?? []).length > 0 && suite.file)
      files.add(relative(root, resolve(rootDir, suite.file)).split(sep).join("/"));
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return files;
}

/** Failure strings (empty = pass). */
export function auditSpecs({ specs, selected, allowed = ALLOWED_UNSELECTED }) {
  const failures = [];
  for (const spec of specs) {
    if (selected.has(spec) || spec in allowed) continue;
    failures.push(
      `${spec} is selected by no Playwright project, so it runs nowhere: add it to the ` +
        "testMatch of the config that should run it",
    );
  }
  for (const [spec, reason] of Object.entries(allowed)) {
    if (typeof reason !== "string" || reason.trim() === "")
      failures.push(`ALLOWED_UNSELECTED["${spec}"] needs a reason`);
    if (!specs.includes(spec))
      failures.push(`ALLOWED_UNSELECTED names ${spec}, which does not exist: remove the entry`);
    else if (selected.has(spec))
      failures.push(`ALLOWED_UNSELECTED names ${spec}, which a config now runs: remove the entry`);
  }
  return failures;
}

/** Asks Playwright what one config selects. Throws when it cannot say. */
function listConfig(config) {
  // Quarantined tests are still selected; they must not hide a file here. The
  // report goes to stdout, not to a file an outer run may have named.
  const env = { ...process.env, OWNCORD_FLAKES: "1" };
  delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  const cli = join(CLIENT, "node_modules/@playwright/test/cli.js");
  const run = spawnSync(
    process.execPath,
    [cli, "test", "--config", config, "--list", "--reporter=json"],
    {
      cwd: CLIENT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env,
    },
  );
  try {
    return filesInReport(JSON.parse(run.stdout));
  } catch {
    throw new Error(
      `could not list ${config} (exit ${run.status}):\n${(run.stderr || run.stdout).slice(0, 2000)}`,
    );
  }
}

function main() {
  if (!existsSync(join(CLIENT, "node_modules/@playwright/test/cli.js"))) {
    console.error("check-e2e-specs: run npm ci in Client/ first");
    process.exit(1);
  }
  const selected = new Set();
  const configs = listConfigs();
  for (const config of configs) for (const file of listConfig(config)) selected.add(file);
  const specs = listSpecFiles();
  const failures = auditSpecs({ specs, selected });
  if (failures.length) {
    console.error(`\n${failures.length} e2e spec problem(s):\n`);
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(`e2e specs: all ${specs.length} selected by one of ${configs.length} configs`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
