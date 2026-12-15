import { defineConfig, devices } from "@playwright/test";
import { clientRoot, fromClientRoot } from "./clientRoot";
import { quarantineGrepInvert } from "../../../scripts/check-quarantine.mjs";

// The nightly in-call heap check sets OWNCORD_CALL_SOAK_MIN and stays in one
// call for that long after its warm-up, so its run gets the call length plus
// ten minutes for setup instead of the regular suite's ceiling. Scheduled runs
// use the workflow file from the release branch, so this lives here rather
// than as a command-line flag.
const callSoakMin = Number(process.env.OWNCORD_CALL_SOAK_MIN ?? 0);
const callWarmupMin = Number(process.env.OWNCORD_CALL_SOAK_WARMUP_MIN ?? 5);
const callSoakGlobalTimeout = (callWarmupMin + callSoakMin + 10) * 60 * 1000;

export default defineConfig({
  outputDir: fromClientRoot("test-results/fullstack"),
  testDir: fromClientRoot("tests/e2e/fullstack"),
  // Known flakes tracked in tests/e2e/quarantine.json are excluded from the
  // required run; `OWNCORD_FLAKES=1` runs them again. Policy and guard:
  // docs/testing-behavior.md, scripts/check-quarantine.mjs.
  grepInvert: quarantineGrepInvert({ rootDir: "tests/e2e/fullstack" }),
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  failOnFlakyTests: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI runs the suite in two shards (ci.yml client-fullstack-shard), each on
  // its own runner with its own server, so the ceiling is per shard: the
  // heavier half measured about 14 minutes, and 20 holds a retried media test
  // on top. ci.yml's job timeout sits above it so the reporters still write. A
  // broken build stops after five failed tests in a shard.
  globalTimeout: callSoakMin > 0 ? callSoakGlobalTimeout : process.env.CI ? 20 * 60 * 1000 : 0,
  maxFailures: process.env.CI ? 5 : 0,
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: fromClientRoot("playwright-report/fullstack") }],
    ["junit", { outputFile: fromClientRoot("test-results/fullstack.xml") }],
  ],
  use: {
    baseURL: "http://localhost:4173",
    // This suite drives the browser LiveKit path (Windows' WebView2). Chromium
    // on a Linux runner would otherwise report Linux and take the native
    // backend (isLinuxDesktop), which only exists in the Tauri app.
    userAgent: devices["Desktop Chrome"].userAgent,
    permissions: ["microphone", "camera"],
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        // V8 drops compiled code it has not run lately, a few hundred KB at a
        // time, and the soak's heap bar reads that as growth or shrinkage.
        // Keeping code resident leaves app data as the only thing it measures.
        "--js-flags=--no-flush-bytecode --no-flush-baseline-code",
      ],
    },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    cwd: clientRoot,
    command: "node node_modules/vite/bin/vite.js preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: false,
  },
});
