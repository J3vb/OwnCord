import { defineConfig } from "@playwright/test";
import { clientRoot, fromClientRoot } from "./clientRoot";
import { DEV_GRAPH_TAG } from "../support/devGraphTag";
import type { SkipBudgetOptions } from "../support/skipBudget";
import base from "../../../playwright.config";

/**
 * Playwright config for the DEVELOPMENT-server smoke run.
 *
 * Usage:  npm run test:e2e:smoke
 *
 * Why this exists. Two jobs ran the same mocked tests — one against the
 * Vite dev server, one against the production bundle — for 10.8 and 8.8 minutes.
 * The run duplicated everything: `playwright.config.prod.ts` inherits `testDir`
 * and `testIgnore` from the base config, so the two jobs differ only in which
 * server serves the app. The production run is the authoritative one (it is the
 * bundle Tauri ships) and stays complete; this one is fast feedback, so it runs
 * the journeys that would catch a broken build early.
 *
 * This is a `testMatch` list rather than a tag, because a tag has to be added to
 * every spec it covers and this file is the one place the selection is
 * reviewable. Adding a spec here is a one-line change; the full development run
 * is still available as `npm run test:e2e`, but CI runs only this smoke set
 * against the dev server. The full suite runs in `client-e2e-parity` against the
 * production bundle.
 *
 * The three `*.parity.spec.ts` files are included deliberately: they are the
 * specs written for dev-versus-production differences, which is exactly what a
 * dev-server run can catch that the production run cannot.
 *
 * The `dev-graph` project adds, from every other mocked spec, the cases tagged
 * `@dev-graph`: they reach the app's source modules through the dev server, so
 * the production run skips them and this is the only run that executes them.
 * `requireDevGraph` (tests/e2e/support/devGraph.ts) fails such a case on the
 * dev server instead of skipping it, and fails an untagged one in the
 * production run, so a case cannot drop out of both runs unnoticed.
 */
if (base.webServer === undefined || Array.isArray(base.webServer)) {
  throw new Error("playwright.config.ts must declare exactly one webServer");
}
const [chromium] = base.projects ?? [];
if (chromium === undefined || base.projects?.length !== 1) {
  throw new Error("playwright.config.ts must declare exactly one project");
}
const baseIgnore = base.testIgnore === undefined ? [] : [base.testIgnore].flat();

// Every case this run selects is meant to run here: nothing skips today.
const SKIP_BUDGET: [string, SkipBudgetOptions] = [
  fromClientRoot("tests/e2e/support/skipBudget.ts"),
  { max: 0 },
];

const SMOKE_SPECS = [
  // Boot and identity: nothing else can pass if these break.
  "connect-page.spec.ts",
  "register-flow.spec.ts",
  "recovery-flow.spec.ts",
  "logout-flow.spec.ts",
  // The shell and the main surfaces.
  "main-layout.spec.ts",
  "channel-switch-messages.spec.ts",
  "message-list.spec.ts",
  "message-send-flow.spec.ts",
  "dm-system.spec.ts",
  // The two cross-cutting behaviours a dev server most often breaks.
  "reconnection.spec.ts",
  "theme-persistence.spec.ts",
  "a11y-smoke.spec.ts",
  // The B9 accessibility specs that reach the dev server's module graph (the
  // catalog text seam, the voice grid, the logger) and therefore always skip
  // in the production run. They only ever execute here, so leaving them off
  // this list made "16 skipped" a permanent blind spot for silent a11y rot.
  "text-expansion.spec.ts",
  "voice-polish.spec.ts",
  "zoom-reflow.spec.ts",
  // The same holds for these media specs (they reach the voice and stream
  // modules), so they too run only here.
  "reconnect-media-notice.spec.ts",
  "stream-mini-player.spec.ts",
  "stream-popout.spec.ts",
  "deck-call-stage.spec.ts",
  // Dev-versus-production differences, by construction.
  "emoji-voicemod.parity.spec.ts",
  "gating-badges.parity.spec.ts",
  "social.parity.spec.ts",
];

export default defineConfig({
  ...base,
  // The base config's relative paths resolve against Client/; from this folder
  // they would not, so the ones this run inherits are pinned to Client/.
  testDir: fromClientRoot("tests/e2e"),
  globalTeardown: fromClientRoot("tests/e2e/global-teardown.ts"),
  webServer: { ...base.webServer, cwd: clientRoot },
  outputDir: fromClientRoot("test-results/smoke"),
  reporter: process.env.CI
    ? [
        ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/smoke") }],
        ["junit", { outputFile: fromClientRoot("test-results/smoke-junit.xml") }],
        SKIP_BUDGET,
      ]
    : [
        ["list"],
        ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/smoke") }],
        SKIP_BUDGET,
      ],
  projects: [
    { ...chromium, testMatch: SMOKE_SPECS },
    {
      ...chromium,
      name: "dev-graph",
      grep: new RegExp(DEV_GRAPH_TAG),
      // The listed specs already run whole in the project above.
      testIgnore: [...baseIgnore, ...SMOKE_SPECS],
    },
  ],
});
