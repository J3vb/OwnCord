import { defineConfig } from "@playwright/test";
import { fromClientRoot } from "./clientRoot";
import { quarantineGrepInvert } from "../../../scripts/check-quarantine.mjs";

/** Built Windows WebView2 app, isolated credentials/profile and local Go server.
 * Five projects share one built binary: `native-core` is the required CI
 * journey and `native-updater` the installer journey, while `native-no-auth`
 * (connect page, auth), `native-authenticated` (layout, channel nav, chat,
 * DMs, settings, appearance, overlays) and `native-extra` (window state, tray
 * status, reload/DevTools keys, external links, push-to-talk, pop-out close) run in the same
 * CI job. Binaries are built in CI only.
 */
export default defineConfig({
  outputDir: fromClientRoot("test-results/native"),
  // Known flakes tracked in tests/e2e/quarantine.json are excluded from the
  // required run; `OWNCORD_FLAKES=1` runs them again. Policy and guard:
  // docs/testing-behavior.md, scripts/check-quarantine.mjs.
  grepInvert: quarantineGrepInvert(),
  // Absorbs a slow cold start: the launch's own budget can spend up to 150 s
  // on the first launch of a run and 90 s after.
  timeout: 180_000,
  expect: {
    timeout: 15_000,
  },
  // Native tests run sequentially — one app instance at a time
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  failOnFlakyTests: !!process.env.CI,
  // Applies per invocation. The combined native-no-auth + native-authenticated
  // run is the large one (about 2 minutes on CI); this stays below the CI
  // step's 25-minute timeout so the reporters finish writing on a hung run.
  globalTimeout: 20 * 60 * 1000,
  reporter: process.env.CI
    ? [
        ["list"],
        ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/native") }],
        ["junit", { outputFile: fromClientRoot("test-results/native-junit.xml") }],
      ]
    : "html",

  use: {
    actionTimeout: 30_000,
    navigationTimeout: 45_000,
    screenshot: "only-on-failure",
    // CDP context lifecycle and traces are owned explicitly by native-app.ts.
    trace: "off",
    video: "off",
  },

  projects: [
    {
      name: "native-updater",
      testDir: fromClientRoot("tests/e2e/native"),
      testMatch: ["packaged-update.spec.ts"],
    },
    {
      name: "native-core",
      testDir: fromClientRoot("tests/e2e/native"),
      testMatch: [
        "reconnection.spec.ts",
        "voice-controls.spec.ts",
        "pending-messages.spec.ts",
        "http-cancellation.spec.ts",
        "long-session.spec.ts",
        "content-consent.spec.ts",
        "cross-feature-journeys.spec.ts",
        "diagnostics-log.spec.ts",
        "exit-info.spec.ts",
        "new-install.spec.ts",
      ],
    },
    {
      name: "native-no-auth",
      testDir: fromClientRoot("tests/e2e/native"),
      testMatch: ["smoke.spec.ts", "auth-flow.spec.ts"],
    },
    {
      name: "native-authenticated",
      testDir: fromClientRoot("tests/e2e/native"),
      testMatch: [
        "app-layout.spec.ts",
        "channel-navigation.spec.ts",
        "chat-operations.spec.ts",
        "dm-system.spec.ts",
        "settings-overlay.spec.ts",
        "theme-persistence.spec.ts",
        "overlays.spec.ts",
      ],
      dependencies: ["native-no-auth"],
    },
    {
      // Own project, so its own worker: the window-state test launches its
      // own app instances before the shared persistent app starts.
      name: "native-extra",
      testDir: fromClientRoot("tests/e2e/native"),
      testMatch: ["native-extra.spec.ts"],
    },
  ],
});
