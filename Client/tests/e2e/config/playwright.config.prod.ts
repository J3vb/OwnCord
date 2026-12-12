import { defineConfig } from "@playwright/test";
import { clientRoot, fromClientRoot } from "./clientRoot";
import { DEV_GRAPH_TAG } from "../support/devGraphTag";
import type { SkipBudgetOptions } from "../support/skipBudget";
import base from "../../../playwright.config";

// The skips this run expects, besides the dev-graph cases the smoke run
// executes: three Android-only Back cases on the iPhone profile, three
// Command Deck forum cases under Classic, one rail case under Command Deck,
// and the opt-in share benchmark. A new skip needs its reason here.
const SKIP_BUDGET: [string, SkipBudgetOptions] = [
  fromClientRoot("tests/e2e/support/skipBudget.ts"),
  { max: 8, exemptTag: DEV_GRAPH_TAG },
];

/**
 * Playwright config for testing against the PRODUCTION build.
 * Uses `vite preview` to serve the built dist/ folder — the same
 * HTML/CSS/JS that Tauri bundles into the exe.
 *
 * Usage:  npm run test:e2e:prod
 *
 * Inherits testDir/testIgnore/timeouts/workers/projects from the base config;
 * only the output location, the report paths, the preview port and the server
 * command differ.
 */
export default defineConfig({
  ...base,
  // The base config's testDir is relative to Client/; pinned so it still is.
  testDir: fromClientRoot("tests/e2e"),
  outputDir: fromClientRoot("test-results/prod"),
  // Cleared, not merely absent: the base config's CI fail-fast, its
  // self-terminate timeout and its globalTeardown all belong to the dev-server
  // run. The teardown in particular kills the listener the base config started,
  // which is not the `vite preview` server spawned below.
  maxFailures: undefined,
  globalTimeout: undefined,
  globalTeardown: undefined,
  reporter: process.env.CI
    ? [
        ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/prod") }],
        ["junit", { outputFile: fromClientRoot("test-results/prod-junit.xml") }],
        SKIP_BUDGET,
      ]
    : [
        ["list"],
        ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/prod") }],
        SKIP_BUDGET,
      ],

  use: {
    ...base.use,
    baseURL: "http://localhost:4173",
  },

  webServer: {
    cwd: clientRoot,
    // Spawn Vite directly rather than through npm — see the note in
    // playwright.config.ts: an `npm run` wrapper leaves vite alive as an
    // orphaned grandchild on teardown and the runner never exits.
    command: "node node_modules/vite/bin/vite.js preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
