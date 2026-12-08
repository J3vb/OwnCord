import { defineConfig } from "@playwright/test";
import { fromClientRoot } from "./clientRoot";
import fullstack from "./playwright.config.fullstack";

// The voice delay measurement (`npm run test:e2e:voice-latency`): the
// fullstack setup, running only tests/e2e/fullstack/voice-latency.measure.ts,
// whose name keeps it out of the regular fullstack run.
export default defineConfig({
  ...fullstack,
  outputDir: fromClientRoot("test-results/voice-latency"),
  testMatch: /voice-latency\.measure\.ts/,
  // A retry would append a second set of rows; a failed run is rerun by hand.
  retries: 0,
  globalTimeout: 30 * 60 * 1000,
  use: { ...fullstack.use, trace: "off" },
  reporter: [["list"]],
});
