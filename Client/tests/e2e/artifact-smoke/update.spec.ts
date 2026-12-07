/**
 * B7-17, release time only: the owner's update and rollback on the SHIPPED
 * artifacts. Install the previous published release, let it update itself to
 * the release being built (its real updater artifact and release signature,
 * served for the exact target the binary asks about), then roll back by
 * reinstalling the previous release over it.
 *
 * Needs signed artifacts, so the nightly never runs this project.
 */
import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import {
  appVersion,
  artifactLogin,
  EPOCH_REFUSED,
  findAsset,
  installArtifact,
  killInstalled,
  launchArtifact,
  serverPin,
  updaterTarget,
  waitFor,
  waitForUpdaterRestart,
  type ArtifactDriver,
} from "../support/artifact-app";
import { startNativeUpdateServer } from "../support/native-update-server";
import { startTestServer, TEST_PASSWORD } from "../support/server";

const CURRENT = process.env.OWNCORD_ARTIFACT_DIR ?? "";
const PREVIOUS = process.env.OWNCORD_PREVIOUS_ARTIFACT_DIR ?? "";
const updater = process.platform === "win32" ? ".nsis.zip" : ".AppImage.tar.gz";
// The wire epoch the previous release speaks (its protocol/schema.json, read
// by the workflow). Below this build's, the server refuses that client at the
// handshake: it cannot sign in, and is sent to this update instead.
const PREVIOUS_EPOCH = Number(process.env.OWNCORD_PREVIOUS_EPOCH ?? "");

// The previous release is the baseline this test updates FROM, not the build
// under test. Its bundled WebKit has lost the page within seconds of launch on
// the Linux runners (x64 and ARM64), before any of this release's code ran:
// WebDriver answers "invalid session id" (page crash or hang) or "unknown
// error". Only the baseline's launch and first interaction retry on that.
const BASELINE_SESSION_LOST = /WebDriver [\s\S]*"error":"(invalid session id|unknown error)"/;

interface StoredAppearance {
  layout: string | null;
  theme: string | null;
  deck: boolean;
}

const storedAppearance = (app: ArtifactDriver) =>
  app.evaluate<StoredAppearance>(`() => ({
    layout: localStorage.getItem("owncord:settings:screenLayout"),
    theme: localStorage.getItem("owncord:theme:active"),
    deck: document.documentElement.classList.contains("layout-deck"),
  })`);

const digest = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

// eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form
test("the previous release updates to this one, then rolls back", async ({}, info) => {
  test.setTimeout(480_000);
  if (!CURRENT || !PREVIOUS)
    throw new Error("OWNCORD_ARTIFACT_DIR and OWNCORD_PREVIOUS_ARTIFACT_DIR are both required");
  // A target's first release has nothing to update from (Windows ARM64
  // shipped first in the release after v1.2.0-alpha.4). Declared, not hidden.
  test.skip(
    (await readdir(PREVIOUS)).length === 0,
    `the previous release published no ${updaterTarget()} artifact to update from`,
  );
  const version = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8")).version;
  const epoch = JSON.parse(await readFile("../protocol/schema.json", "utf8")).protocol_epoch;
  if (!Number.isInteger(PREVIOUS_EPOCH) || PREVIOUS_EPOCH < 1 || PREVIOUS_EPOCH > epoch)
    throw new Error(`OWNCORD_PREVIOUS_EPOCH must be an epoch from 1 to ${epoch}`);
  // Across an epoch bump the previous release never reaches the app on this
  // server: it signs in, is refused, and offers the update from that notice.
  // The update must still keep its sign-in, and rolling back lands on the
  // same refusal rather than a crash or a lost profile.
  const boundary = PREVIOUS_EPOCH < epoch;
  const server = await startTestServer({ tls: true });
  const gateway = await startNativeUpdateServer(server, "", {
    archive: await findAsset(CURRENT, updater),
    signature: await findAsset(CURRENT, `${updater}.sig`),
    version,
    target: updaterTarget(),
  });
  const host = gateway.origin.replace("https://", "");
  const { installation, binary } = await installArtifact(PREVIOUS);
  let app: ArtifactDriver | undefined;
  // Runs `step` (which launches the baseline), relaunching at most twice when
  // the baseline's WebDriver session dies. Each lost attempt's error and
  // driver log (the app's stderr) is attached to the report. Any other error
  // fails at once.
  const baseline = async (label: string, step: () => Promise<void>) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await step();
      } catch (error) {
        if (attempt > 2 || !BASELINE_SESSION_LOST.test(String(error))) throw error;
        // Reporters drop inline text bodies, so a `body:` attachment never
        // reaches CI. Write by path, the rule journey.spec.ts already follows.
        const path = info.outputPath(`baseline-${label}-lost-${attempt}.log`);
        await writeFile(path, `${String(error)}\n\n${app?.log() ?? ""}`);
        await info.attach(`baseline-${label}-lost-${attempt}`, { path, contentType: "text/plain" });
      }
    }
  };
  const relaunch = async () => {
    await app?.close().catch(() => {});
    // The digest poll sees the new binary as soon as the installer starts
    // writing it, and Windows refuses to start a file still open for writing
    // (EBUSY). Retry until the installer has let go of it.
    const deadline = Date.now() + 60_000;
    for (;;) {
      await killInstalled(binary);
      try {
        app = await launchArtifact(binary, { preserveProfile: true });
        return app;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  };
  try {
    let previous = "";
    await baseline("launch", async () => {
      await app?.close().catch(() => {});
      await killInstalled(binary);
      app = await launchArtifact(binary, {
        pins: { [host]: await serverPin(server.directory) },
        screenLayout: "fresh",
      });
      await waitFor(app, "#host", "", 60_000);
      previous = await appVersion(app);
      expect(previous).not.toBe(version);
      // Auto-connect, so the relaunched version proves the profile and the
      // stored credential survived the update. This is the previous release,
      // which may start it unticked, so click only when it is not ticked.
      const ticked = await app.evaluate<boolean>(
        `() => document.querySelector("#auto-connect")?.checked === true`,
      );
      if (!ticked) await app.click("#auto-connect");
    });
    if (!app) throw new Error("the baseline never launched");
    await artifactLogin(app, host, "alice", TEST_PASSWORD, boundary ? "refused" : "in");
    const text = `artifact-update-${crypto.randomUUID()}`;
    const send = async (driver: ArtifactDriver) => {
      await driver.fill("[data-testid='message-input'] textarea", text);
      await driver.press("Enter");
      await waitFor(driver, ".msg-text", text);
    };
    if (!boundary) await send(app);

    // What the previous release stored, before the update decides anything:
    // a release from before the new-install defaults stores no layout.
    const before = await storedAppearance(app);

    // Update: the binary asks for its own target and gets this release.
    const original = await digest(binary);
    await app.click(".update-banner-install", "Update Now");
    await expect
      .poll(() => digest(binary).catch(() => original), { timeout: 180_000, intervals: [2_000] })
      .not.toBe(original);
    expect(gateway.targets()).toContain(updaterTarget());
    expect(new Set(gateway.targets())).toEqual(new Set([updaterTarget()]));
    expect(gateway.downloads()).toBe(1);
    // Kill the installer's own restart of the new version, not race it.
    await waitForUpdaterRestart();
    await relaunch();
    await waitFor(app!, "[data-testid='app-layout']", "", 60_000);
    expect(await appVersion(app!)).toBe(version);
    if (boundary) await send(app!);
    else await waitFor(app!, ".msg-text", text);
    // The update moves an install on Classic (or with no layout stored) to
    // Command Deck once, keeps one already there, and changes no theme.
    const after = await storedAppearance(app!);
    expect(after.layout).toBe(JSON.stringify("deck"));
    expect(after.deck).toBe(true);
    expect(after.theme).toBe(before.theme);

    // Roll back: reinstall the previous release over the updated one.
    await app!.close().catch(() => {});
    await killInstalled(binary);
    await installArtifact(PREVIOUS, installation);
    // The previous version auto-connects from the profile the update kept
    // (its connect form sits disabled meanwhile): rollback keeps the account.
    // Across an epoch bump that sign-in is refused again, on the same notice.
    await baseline("rollback", async () => {
      await relaunch();
      expect(await appVersion(app!)).toBe(previous);
      await waitFor(app!, boundary ? EPOCH_REFUSED : "[data-testid='app-layout']", "", 60_000);
    });
    if (!boundary) await waitFor(app!, ".msg-text", text);
  } catch (error) {
    if (app)
      await info.attach("artifact-screenshot", {
        body: await app.screenshot().catch(() => Buffer.from("")),
        contentType: "image/png",
      });
    throw error;
  } finally {
    if (app) {
      const log = info.outputPath("artifact-driver.log");
      await writeFile(log, app.log());
      await info.attach("artifact-driver", { path: log, contentType: "text/plain" });
    }
    await app?.close().catch(() => {});
    await killInstalled(binary);
    await gateway.close();
    await server.close();
  }
});
