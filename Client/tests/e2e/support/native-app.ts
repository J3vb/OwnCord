import {
  chromium,
  expect,
  type BrowserContext,
  type ConsoleMessage,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { expectSeededLaunch, readSeededState, seedNativeDocument } from "./nativeLayoutSeed";
import { startProcess, stopProcess, waitForHttp } from "./process";
import type { ScreenLayoutOption } from "./screenLayoutSeed";

/** Whether this worker has launched the app before: its first launch waits longer. */
let launchedInThisWorker = false;

export async function startNativeApp(
  binary = process.env.OWNCORD_E2E_CLIENT_BINARY,
  options: {
    preserveProfile?: boolean;
    identifier?: string;
    /** Seed `owncord-client.log` to this size before launch, so the log
     *  plugin's first write rotates it (CLI-03 rollover coverage). */
    seedActiveLogBytes?: number;
    /** Files to plant in the log folder before launch, by name (a run file
     *  an earlier process left, for the next-start report). */
    seedLogFiles?: Record<string, string>;
    /** Runs after the profile clear and before launch, with the app data dir
     *  (`%APPDATA%/<identifier>`, where Tauri's `app_data_dir` points). */
    seedAppData?: (appDataDir: string) => Promise<void>;
    /** The layout a fresh profile starts on (default Classic). `"fresh"` leaves
     *  the profile empty, as a new install's is. Ignored with `preserveProfile`,
     *  which keeps whatever the profile holds. */
    screenLayout?: ScreenLayoutOption;
  } = {},
) {
  if (process.platform !== "win32") throw new Error("Native WebView2 tests require Windows");
  const exe = resolve(binary ?? "src-tauri/target/release/owncord-client.exe");
  const directory = await mkdtemp(join(tmpdir(), "owncord-native-e2e-"));
  // Native builds use com.owncord.e2e and a fixed CDP port configured via
  // Tauri, because elevated WebView2 ignores environment overrides. The
  // native lane is serial and owns this namespace; production data is separate.
  const port = 9222;
  const profiles = [...new Set([process.env.APPDATA, process.env.LOCALAPPDATA])]
    .filter((root): root is string => !!root)
    .map((root) => join(root, options.identifier ?? "com.owncord.e2e"));
  if (profiles.length === 0) throw new Error("Windows application data paths are missing");
  const clearProfiles = () => clearNativeProfiles(profiles);
  // Timed and named: a profile still locked by a process that outlived the
  // previous test spends rm's retries here, before any launch timing starts.
  const profileCleared = options.preserveProfile ? "kept" : `${await clearProfiles()}ms`;
  // Seed after the clear so the oversized active log is what the plugin opens.
  // The log plugin's LogDir target is `{LOCALAPPDATA}/<identifier>/logs`, so
  // seed there explicitly rather than at profiles[0] (which may be APPDATA).
  if (options.seedActiveLogBytes !== undefined) {
    const logDir = join(
      process.env.LOCALAPPDATA ?? "",
      options.identifier ?? "com.owncord.e2e",
      "logs",
    );
    await mkdir(logDir, { recursive: true });
    await writeFile(
      join(logDir, "owncord-client.log"),
      Buffer.alloc(options.seedActiveLogBytes, 0x61),
    );
  }
  if (options.seedLogFiles) {
    const logDir = join(
      process.env.LOCALAPPDATA ?? "",
      options.identifier ?? "com.owncord.e2e",
      "logs",
    );
    await mkdir(logDir, { recursive: true });
    await Promise.all(
      Object.entries(options.seedLogFiles).map(([name, text]) =>
        writeFile(join(logDir, name), text),
      ),
    );
  }
  if (options.seedAppData) {
    const appData = join(process.env.APPDATA ?? "", options.identifier ?? "com.owncord.e2e");
    await mkdir(appData, { recursive: true });
    await options.seedAppData(appData);
  }
  // One budget for the whole app start. The first launch of a freshly built
  // exe on a cold Windows runner takes up to ~30s more than a warm one, and the
  // WebView2 browser process opens the CDP port well before the renderer
  // attaches its page target, so the page wait must share the same deadline.
  // A cold WebView2 start on a loaded Windows runner has reached ~64 s, past
  // the old 60 s budget, so the page-ready/title wait gets 90 s.
  // The first launch of a Playwright run gets 150 s: twice in two weeks the
  // first app of the second native run in a job had CDP up within 9 s, but its
  // document only loaded 90 and 113 s after start (the app's own log: "frontend
  // ready after 113221 ms", no error), while every later launch in both runs
  // took about 2 s.
  const startupDeadline = Date.now() + (launchedInThisWorker ? 90_000 : 150_000);
  launchedInThisWorker = true;
  const started = Date.now();
  // A test that times out before the ready line still shows, in its stdout,
  // whether it got this far: a stall before here is server, gate or profile.
  console.log(`native app launching: profile cleared ${profileCleared}`);
  const running = startProcess(exe, [], directory);
  const firstOutput = () => {
    const at = running.firstOutputAt();
    return at === undefined ? "none" : `${at - started}ms`;
  };
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  let cdpReady: number | undefined;
  try {
    await waitForHttp(
      `http://127.0.0.1:${port}/json/version`,
      running,
      startupDeadline - Date.now(),
    );
    cdpReady = Date.now() - started;
    // connectOverCDP defaults to a 30 s timeout of its own, which cut into the
    // same startup budget waitForHttp just spent. Take the timeout from what is
    // left of the deadline so a slow cold runner fails at the budget, not at a
    // second, unrelated 30 s.
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
      timeout: Math.max(1, startupDeadline - Date.now()),
    });
    const context = browser.contexts()[0];
    if (!context) throw new Error("WebView2 did not create a context");
    // This context is attached manually, so Playwright's `use` timeouts are
    // not applied by the built-in browser fixture.
    context.setDefaultTimeout(30_000);
    context.setDefaultNavigationTimeout(45_000);
    const page = await waitForFirstPage(context, running, startupDeadline - Date.now());
    // WebView2 exposes a page as soon as it starts loading its own
    // "Loading <url>" interstitial, before the app document has navigated in.
    // Returning that page made any spec that asserts immediately (title,
    // __TAURI_INTERNALS__) race the navigation. index.html's <title> is static
    // markup, so the app document is present as soon as its title is "OwnCord" —
    // wait for that, across the navigation, before handing the page out. The
    // navigation can stall past the 15s expect default on a busy runner, so it
    // shares the startup deadline too.
    await expect(page).toHaveTitle("OwnCord", {
      timeout: Math.max(1, startupDeadline - Date.now()),
    });
    const layout = options.screenLayout ?? "classic";
    if (!options.preserveProfile && layout !== "fresh") {
      // CDP attaches after the app has loaded, so the seed cannot come first.
      // A page-scoped script that runs once at the start of the next document
      // clears storage (after the first load's own writes) and stores the
      // layout; one reload then runs the app from that state.
      await page.addInitScript(seedNativeDocument, layout);
      await page.reload();
      await expect(page).toHaveTitle("OwnCord", {
        timeout: Math.max(1, startupDeadline - Date.now()),
      });
      await expectSeededLaunch(layout, () => page.evaluate(readSeededState));
    }
    console.log(
      `native app ready: profile cleared ${profileCleared}, first output after ${firstOutput()}, CDP after ${cdpReady}ms, page after ${Date.now() - started}ms`,
    );
    return {
      cdpURL: `http://127.0.0.1:${port}`,
      page,
      context,
      process: running.child,
      directory,
      log: running.log,
      async close(closeOptions: NativeCloseOptions = {}) {
        try {
          await browser?.close();
        } finally {
          await stopProcess(running.child);
          await settleNativeProfiles(closeOptions, {
            awaitRelease: () => waitForWebViewRelease(profiles),
            clear: clearProfiles,
          });
          await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
        }
      },
    };
  } catch (error) {
    // Read the app's own log before clearProfiles deletes it.
    const evidence = await launchEvidence(
      running,
      options.identifier ?? "com.owncord.e2e",
      port,
      `profile cleared ${profileCleared}, first output after ${firstOutput()}, CDP ${cdpReady === undefined ? "never ready" : `after ${cdpReady}ms`}, failed after ${Date.now() - started}ms`,
    );
    // Profile removal retries on locked files for up to ~46 s per folder; an
    // unbounded wait here outlived the test timeout and hid this error.
    const cleanup = (async () => {
      await browser?.close().catch(() => {});
      await stopProcess(running.child);
      await clearProfiles();
      await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    })().then(
      () => "",
      (cleanupError) => `\nlaunch cleanup failed: ${String(cleanupError)}`,
    );
    const cleanupNote = await Promise.race([
      cleanup,
      delay(20_000, "\nlaunch cleanup still running after 20s", { ref: false }),
    ]);
    throw new Error(`${String(error)}\n${evidence}${cleanupNote}\n${running.log()}`);
  }
}

export interface NativeCloseOptions {
  /** Keep the profile, for a relaunch on it. */
  readonly preserveProfile?: boolean;
  /** Wait until WebView2 has let go of the profile (the default). A close
   *  that nothing launches after passes `false`. */
  readonly awaitRelease?: boolean;
}

/** What a close does with the profiles once the app has stopped. WebView2's
 *  browser process can outlive the killed app, and a launch on the same user
 *  data folder attaches to it and gets its storage back even after the folder
 *  was deleted, so a clear waits for it to exit first. */
export async function settleNativeProfiles(
  options: NativeCloseOptions,
  steps: { awaitRelease(): Promise<unknown>; clear(): Promise<unknown> },
): Promise<void> {
  if (options.awaitRelease !== false) await steps.awaitRelease();
  if (!options.preserveProfile) await steps.clear();
}

/** Remove the native profiles and return the time it took. A profile that is
 *  still locked once rm's retries run out (~46 s) fails naming itself and the
 *  time spent, instead of a bare EBUSY or, worse, a test timeout that never
 *  says the launch had not started. */
export async function clearNativeProfiles(
  profiles: string[],
  remove = (path: string) =>
    rm(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }),
): Promise<number> {
  const started = Date.now();
  for (const profile of profiles) {
    try {
      await remove(profile);
    } catch (error) {
      throw new Error(
        `native profile ${profile} still locked after ${Date.now() - started}ms: ${String(error)}`,
        { cause: error },
      );
    }
  }
  return Date.now() - started;
}

/** Wait until no WebView2 process runs on any of these profiles and return the
 *  time it took. The app is stopped by force, and its WebView2 processes hold
 *  the profile's user data folder until they have exited too; a relaunch on a
 *  kept profile inside that window fails with "The requested resource is in
 *  use" (0x800700AA). */
export async function waitForWebViewRelease(
  profiles: string[],
  list = listWebViewCommandLines,
  timeoutMs = 60_000,
  pollMs = 250,
): Promise<number> {
  const started = Date.now();
  // Matched by folder name: a command line may spell the parent path another way.
  const roots = [
    ...new Set(profiles.map((profile) => `\\${win32.basename(profile)}\\`.toLowerCase())),
  ];
  for (;;) {
    // A listing can fail on its own (PowerShell's first start on a cold runner
    // has outlasted the listing's timeout): ask again until the wait runs out.
    const listed = await list().then(
      (lines) => ({ lines }),
      (error: unknown) => ({ error }),
    );
    const holders =
      "lines" in listed
        ? listed.lines.filter((line) => roots.some((root) => line.toLowerCase().includes(root)))
        : [];
    if ("lines" in listed && holders.length === 0) return Date.now() - started;
    if (Date.now() - started >= timeoutMs) {
      const after = `after ${Date.now() - started}ms`;
      throw new Error(
        "lines" in listed
          ? `WebView2 still running on the native profile ${after}:\n${holders.join("\n")}`
          : `could not list WebView2 processes ${after}: ${String(listed.error)}`,
      );
    }
    await delay(pollMs);
  }
}

/** The command line of every running msedgewebview2.exe; each names its user data folder. */
async function listWebViewCommandLines(): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | ForEach-Object { $_.CommandLine }",
    ],
    { timeout: 30_000, windowsHide: true },
  );
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** What the machine looked like when a launch failed, for a cause beyond "timed out". */
async function launchEvidence(
  running: ReturnType<typeof startProcess>,
  identifier: string,
  port: number,
  timing: string,
): Promise<string> {
  const run = (file: string, args: string[]) =>
    promisify(execFile)(file, args, { timeout: 10_000, windowsHide: true }).then(
      ({ stdout }) => stdout.trim(),
      (error: unknown) => `unavailable: ${String(error)}`,
    );
  const logFile = join(process.env.LOCALAPPDATA ?? "", identifier, "logs", "owncord-client.log");
  const [appLog, client, webview, netstat, defender] = await Promise.all([
    readFile(logFile, "utf8").then(
      (text) => text.slice(-4000),
      (error: NodeJS.ErrnoException) => `unreadable: ${error.code ?? String(error)}`,
    ),
    run("tasklist", ["/fo", "csv", "/nh", "/fi", "imagename eq owncord-client.exe"]),
    run("tasklist", ["/fo", "csv", "/nh", "/fi", "imagename eq msedgewebview2.exe"]),
    run("netstat", ["-ano", "-p", "tcp"]),
    run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-MpComputerStatus | Format-List AMRunningMode,RealTimeProtectionEnabled,OnAccessProtectionEnabled",
    ]),
  ]);
  const listeners = netstat
    .split(/\r?\n/)
    .filter((line) => line.includes(`:${port} `) && line.includes("LISTENING"));
  const exit = running.child.exitCode ?? running.child.signalCode;
  return [
    "native launch evidence:",
    `timing: ${timing}`,
    `app process ${running.child.pid}: ${exit === null ? "still running" : `exited (${exit})`}`,
    `owncord-client.exe: ${client}`,
    `msedgewebview2.exe: ${webview}`,
    `port ${port} listeners: ${listeners.join(" | ") || "none"}`,
    `defender: ${defender.replace(/\s*\r?\n\s*/g, "; ")}`,
    `app log tail (${logFile}):`,
    appLog,
  ].join("\n");
}

export type NativeApp = Awaited<ReturnType<typeof startNativeApp>>;

/** The WebView2 page target, or a prompt failure when the app dies first. */
async function waitForFirstPage(
  context: BrowserContext,
  running: ReturnType<typeof startProcess>,
  timeout: number,
): Promise<Page> {
  const existing = context.pages()[0];
  if (existing) return existing;
  const aborter = new AbortController();
  try {
    return await Promise.race([
      context.waitForEvent("page", { timeout }),
      once(running.child, "exit", { signal: aborter.signal }).then(() => {
        throw new Error(`Process exited before WebView2 created a page\n${running.log()}`);
      }),
    ]);
  } finally {
    aborter.abort();
  }
}

/** Finish recording before the worker disconnects CDP or terminates WebView2. */
export async function withNativeArtifacts(
  app: NativeApp,
  use: () => Promise<void>,
  info: TestInfo,
) {
  const errors: string[] = [];
  const webview: string[] = [];
  const onError = (error: Error) => errors.push(error.message);
  // The HTTP SDK patch observes detached cleanup failures instead of leaving
  // rejected promises unhandled. Preserve the same strict native failure gate.
  const onConsole = (message: ConsoleMessage) => {
    webview.push(`[${message.type()}] ${message.text()}`);
    if (
      message.type() === "error" &&
      message.text().startsWith("Failed to release Tauri HTTP resource")
    )
      errors.push(message.text());
  };
  app.page.on("pageerror", onError);
  app.page.on("console", onConsole);
  await app.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  // `info.status` is still the expected status while the test body's own
  // rejection is propagating, so track the throw directly.
  let threw = false;
  try {
    await use();
  } catch (error) {
    threw = true;
    throw error;
  } finally {
    app.page.off("pageerror", onError);
    app.page.off("console", onConsole);
    const failed = threw || info.status !== info.expectedStatus || errors.length > 0;
    if (failed) {
      // Attach by path: reporters drop inline text bodies, and the list
      // reporter truncates them, so a body attachment never reaches CI.
      const attachText = async (name: string, content: string) => {
        const path = info.outputPath(`${name}.log`);
        await writeFile(path, content);
        await info.attach(name, { path, contentType: "text/plain" });
      };
      // Logs first: `tracing.stop` can fail after the app exited mid-test,
      // and a capture error must never replace the test's own failure.
      await attachText("native-process", app.log());
      await attachText("native-webview", webview.join("\n"));
      try {
        if (!app.page.isClosed())
          await info.attach("native-screenshot", {
            body: await app.page.screenshot(),
            contentType: "image/png",
          });
        const trace = info.outputPath("native-trace.zip");
        await app.context.tracing.stop({ path: trace });
        await info.attach("native-trace", { path: trace, contentType: "application/zip" });
      } catch (error) {
        await attachText("native-capture-error", String(error));
      }
    } else {
      await app.context.tracing.stop();
    }
    expect(errors, "WebView2 runtime or HTTP cleanup errors").toEqual([]);
  }
}
