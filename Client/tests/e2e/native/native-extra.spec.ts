/**
 * Native E2E: the desktop-only surface a browser build cannot reach — window
 * geometry restore and its off-screen guard (lib/prefs/windowState.ts), the tray's
 * Status submenu events (main.ts → platform/desktop/trayStatus.ts), the
 * WebView2 browser keys turned off in src-tauri/src/lib.rs, external links
 * (app/globalGuards.ts routes them, backed by tauri-plugin-opener's injected click handler),
 * push-to-talk driven by the real GetAsyncKeyState poller
 * (platform/desktop/pushToTalkService.ts), and a stream pop-out window
 * closing with its page (src-tauri/src/popout.rs).
 *
 * Keys are injected at the OS level (user32 keybd_event through PowerShell),
 * not through CDP: CDP input never reaches GetAsyncKeyState, and it bypasses
 * the WebView2 accelerator path that turns F5 into a reload.
 */

import { test, expect } from "../native-fixture-persistent";
import { startNativeApp, withNativeArtifacts, type NativeApp } from "../support/native-app";
import { ensureLoggedIn, openSettings, waitForMessages } from "./helpers";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Frame, Page } from "@playwright/test";
import type { TestServer } from "../support/server";

const exec = promisify(execFile);

// ---------------------------------------------------------------------------
// OS input
// ---------------------------------------------------------------------------

const VK = {
  SHIFT: 0x10,
  CONTROL: 0x11,
  I: 0x49,
  Q: 0x51,
  R: 0x52,
  F5: 0x74,
  F12: 0x7b,
  // A key nothing else on the runner presses, and one PTT capture allows.
  F16: 0x7f,
  F24: 0x87,
} as const;

/** pwsh first: a cold powershell.exe start took up to 30s on loaded runners
 *  (see packaged-update.spec.ts). Windows PowerShell is the local fallback. */
async function powershell(script: string): Promise<string> {
  const args = ["-NoProfile", "-NonInteractive", "-Command", script];
  try {
    return (await exec("pwsh", args, { timeout: 60_000 })).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return (await exec("powershell", args, { timeout: 60_000 })).stdout;
  }
}

const USER32 = `Add-Type -Namespace OwnCordE2E -Name User32 -MemberDefinition '
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);
[DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr hwnd);
';`;

type KeyStep = readonly [vk: number, edge: "down" | "up"];

function keyEvents(steps: readonly KeyStep[]): string {
  return steps
    .map(
      ([vk, edge]) =>
        `[OwnCordE2E.User32]::keybd_event(${vk}, [OwnCordE2E.User32]::MapVirtualKey(${vk}, 0), ${edge === "up" ? 2 : 0}, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 40`,
    )
    .join("\n");
}

/** Press each chord in order: modifiers down, key down/up, modifiers up. */
function chords(...keys: (readonly number[])[]): KeyStep[] {
  return keys.flatMap((chord) => [
    ...chord.map((vk): KeyStep => [vk, "down"]),
    ...[...chord].reverse().map((vk): KeyStep => [vk, "up"]),
  ]);
}

async function sendKeys(steps: readonly KeyStep[]): Promise<void> {
  await powershell(`${USER32}\n${keyEvents(steps)}`);
}

/** Make the app the foreground window, so injected keys reach its webview.
 *  Windows only lets the process that produced the last input event move the
 *  foreground, so tap a key first. Not the usual Alt: a bare Alt tap that
 *  lands on the app window enters its system-menu loop and freezes WebView2;
 *  nothing in the app or the webview handles F24. */
async function bringToForeground(app: NativeApp, page: Page): Promise<void> {
  await powershell(`${USER32}
$h = (Get-Process -Id ${app.process.pid}).MainWindowHandle
if ($h -eq [System.IntPtr]::Zero) { throw 'OwnCord has no main window' }
# The runner's foreground lock can outlast one input tap, so tap and retry.
$ok = $false
foreach ($i in 1..5) {
${keyEvents(chords([VK.F24]))}
  if ([OwnCordE2E.User32]::SetForegroundWindow($h)) { $ok = $true; break }
  Start-Sleep -Milliseconds 200
}
if (-not $ok) { throw 'SetForegroundWindow refused' }`);
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
}

// ---------------------------------------------------------------------------
// Tauri IPC
// ---------------------------------------------------------------------------

function invoke<T>(page: Page, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return page.evaluate(([c, a]) => (window as any).__TAURI_INTERNALS__.invoke(c, a), [
    cmd,
    args,
  ] as const);
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Monitor {
  position: { x: number; y: number };
  size: { width: number; height: number };
}

/** lib/prefs/windowState.ts's isRectOnScreen contract: 100px of horizontal overlap
 *  and a grabbable title bar, on some monitor. */
function reachable(monitors: readonly Monitor[], r: Rect): boolean {
  return monitors.some(
    (m) =>
      Math.min(r.x + r.width, m.position.x + m.size.width) - Math.max(r.x, m.position.x) >= 100 &&
      r.y >= m.position.y - 8 &&
      r.y <= m.position.y + m.size.height - 40,
  );
}

async function windowRect(page: Page): Promise<Rect> {
  const label = { label: "main" };
  const pos = await invoke<{ x: number; y: number }>(page, "plugin:window|outer_position", label);
  const size = await invoke<{ width: number; height: number }>(
    page,
    "plugin:window|outer_size",
    label,
  );
  return { ...pos, ...size };
}

async function moveWindowAndSaveState(page: Page, x: number, y: number): Promise<Rect> {
  await invoke(page, "plugin:window|set_position", {
    label: "main",
    value: { Physical: { x, y } },
  });
  await expect.poll(async () => (await windowRect(page)).x).toBe(x);
  // What the window-state plugin otherwise writes on a graceful exit; the
  // harness terminates the process, so persist explicitly.
  await invoke(page, "plugin:window-state|save_window_state", {});
  return windowRect(page);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// First in the file: it launches its own app instances, so it must run before
// any test starts this worker's shared app (both would claim CDP port 9222).
// eslint-disable-next-line no-empty-pattern -- no fixtures: this test owns its app instances
test("window geometry is restored on relaunch and an unreachable restore is re-centered", async ({}, testInfo) => {
  let app: NativeApp | undefined = await startNativeApp();
  try {
    const relaunch = async () => {
      await app!.close({ preserveProfile: true });
      app = undefined;
      app = await startNativeApp(undefined, { preserveProfile: true });
    };

    let monitors!: Monitor[];
    let saved!: Rect;
    await withNativeArtifacts(
      app,
      async () => {
        const page = app!.page;
        const monitor = await invoke<Monitor>(page, "plugin:window|current_monitor");
        monitors = await invoke(page, "plugin:window|available_monitors");
        expect(await invoke(page, "plugin:window|is_maximized", { label: "main" })).toBe(false);
        await invoke(page, "plugin:window|set_size", {
          label: "main",
          value: { Logical: { width: 960, height: 560 } },
        });
        saved = await moveWindowAndSaveState(
          page,
          monitor.position.x + 16,
          monitor.position.y + 16,
        );
      },
      testInfo,
    );

    // A reachable position is restored as saved and left alone by the guard.
    await relaunch();
    await withNativeArtifacts(
      app!,
      async () => {
        const page = app!.page;
        await expect.poll(() => windowRect(page)).toEqual(saved);
        // Top-left corner 50px inside the rightmost monitor's right edge: the
        // plugin restores it (a corner is on a monitor), but 50px is too little
        // to grab, so lib/prefs/windowState.ts must re-center it.
        const rightmost = monitors.reduce((a, b) =>
          b.position.x + b.size.width > a.position.x + a.size.width ? b : a,
        );
        saved = await moveWindowAndSaveState(
          page,
          rightmost.position.x + rightmost.size.width - 50,
          rightmost.position.y + 16,
        );
      },
      testInfo,
    );

    await relaunch();
    await withNativeArtifacts(
      app!,
      async () => {
        const page = app!.page;
        // The guard runs once at startup, after the plugin's restore.
        await expect.poll(async () => reachable(monitors, await windowRect(page))).toBe(true);
        const restored = await windowRect(page);
        expect(restored.x).not.toBe(saved.x);
        expect({ width: restored.width, height: restored.height }).toEqual({
          width: saved.width,
          height: saved.height,
        });
      },
      testInfo,
    );
  } finally {
    await app?.close();
  }
});

/** alice's status as the server stored it. */
async function storedStatus(server: TestServer): Promise<string | undefined> {
  const users: { username: string; status: string }[] = await server.api(
    "/admin/api/users",
    undefined,
    server.owner!.token,
  );
  return users.find((u) => u.username === "alice")?.status;
}

/** The tray menu is native OS UI that CDP cannot click; this is the event
 *  src-tauri/src/tray.rs emits for each Status item. The menu id → payload
 *  mapping is unit-tested in tray.rs (`menu_action`); this helper only covers
 *  the renderer half. */
function trayPick(page: Page, status: string): Promise<unknown> {
  return invoke(page, "plugin:event|emit", { event: "status-change", payload: status });
}

test("tray Status picks set the saved and server-side presence", async ({
  nativePage: page,
  nativeServer,
}) => {
  await ensureLoggedIn(page);
  // The user bar renders the saved status (loadUserStatus).
  const shown = page.locator("[data-testid='user-bar'] .ub-status");
  await trayPick(page, "dnd");
  await expect(shown).toHaveText("Do Not Disturb");
  await expect.poll(() => storedStatus(nativeServer)).toBe("dnd");

  // Later picks fall inside the server's one-update-per-10s budget, so only
  // the local UI is checked here; the test below covers server delivery.
  // "offline" is the tray's legacy spelling of invisible.
  await trayPick(page, "offline");
  await expect(shown).toHaveText("Invisible");
  await trayPick(page, "online");
  await expect(shown).toHaveText("Online");
});

// OC-0451: with the rate limit closed, PresenceSender (features/presence/presence.ts) queues
// the later change past the server's receipt-measured 10s window and re-arms
// the retry when the server still answers RATE_LIMITED, so the last requested
// status reaches the server. Reverting that fix must fail this test.
test("back-to-back status changes reach the server", async ({ nativePage: page, nativeServer }) => {
  await ensureLoggedIn(page);
  await trayPick(page, "dnd");
  await expect.poll(() => storedStatus(nativeServer)).toBe("dnd");
  await trayPick(page, "offline");
  await expect.poll(() => storedStatus(nativeServer), { timeout: 25_000 }).toBe("invisible");
});

test("F5 and Ctrl+R never reload the app and a release build opens no DevTools", async ({
  nativeApp,
  nativePage: page,
}) => {
  await ensureLoggedIn(page);
  const textarea = page.getByTestId("msg-textarea");
  await textarea.fill("");
  let navigations = 0;
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) navigations++;
  };
  page.on("framenavigated", onNavigated);
  // Keep the page's own F5/Ctrl+R guard (app/globalGuards.ts, unit-tested) from
  // seeing the keys, so nothing declines them and only the host's setting
  // (browser_accelerator_keys in lib.rs) can stop WebView2 from acting. Records
  // what arrives.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as any).__nativeExtraKeys = seen;
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Control" || e.key === "Shift" || e.code === "F24") return;
        seen.push(e.code);
        if (e.code !== "KeyQ") e.stopImmediatePropagation();
      },
      { capture: true, signal: ((window as any).__nativeExtraStop = new AbortController()).signal },
    );
  });

  await bringToForeground(nativeApp, page);
  await textarea.focus();
  await sendKeys(
    chords(
      [VK.F5],
      [VK.CONTROL, VK.R],
      [VK.CONTROL, VK.SHIFT, VK.R],
      [VK.F12],
      [VK.CONTROL, VK.SHIFT, VK.I],
      // Control: a plain key sent the same way must land in the composer, so
      // the shortcuts above provably reached the webview.
      [VK.Q],
    ),
  );
  // A reload or DevTools window would be started by the browser process after
  // the renderer leaves the key unhandled; give it time to appear before asserting
  // that it did not. A DevTools window also takes focus from the composer, so
  // check for it before the control key below.
  await delay(2_000);
  // Only this app's WebView2 processes: descendants of the app process.
  const devToolsWindows = await powershell(`
$all = Get-CimInstance Win32_Process
$tree = @(${nativeApp.process.pid}); $i = 0
while ($i -lt $tree.Count) {
  $tree += @($all | Where-Object { $_.ParentProcessId -eq $tree[$i] -and $tree -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId })
  $i++
}
Get-Process -Name msedgewebview2 -ErrorAction SilentlyContinue | Where-Object { $tree -contains $_.Id -and $_.MainWindowTitle -like 'DevTools*' } | ForEach-Object { $_.MainWindowTitle }`);
  expect(devToolsWindows.trim()).toBe("");
  page.off("framenavigated", onNavigated);
  expect(navigations).toBe(0);
  // Same document as before the keys, and every one of them reached it.
  await expect
    .poll(() => page.evaluate(() => (window as any).__nativeExtraKeys))
    .toEqual(["F5", "KeyR", "KeyR", "F12", "KeyI", "KeyQ"]);
  await page.evaluate(() => (window as any).__nativeExtraStop.abort());
  await expect(textarea).toHaveValue("q");
  await textarea.fill("");

  // Neither the IPC command nor the Advanced tab's button exists in release.
  await expect(invoke(page, "open_devtools")).rejects.toThrow(/open_devtools/);
  await openSettings(page);
  await page.locator(".settings-sidebar button.settings-nav-item", { hasText: "Advanced" }).click();
  const pane = page.locator(".settings-content .settings-pane.active");
  await expect(pane.getByText("Storage & cache")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Open DevTools" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("a message link opens in the system browser, not the webview", async ({
  nativePage: page,
  nativeContext,
}) => {
  await ensureLoggedIn(page);
  await waitForMessages(page);
  const hits: string[] = [];
  const target = createServer((req, res) => {
    hits.push(`${req.url} ${req.headers["user-agent"]}`);
    res.end("<title>OwnCord external link</title>");
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  const path = `/native-extra-${Date.now()}`;
  const url = `http://127.0.0.1:${(target.address() as AddressInfo).port}${path}`;
  // Processes launched with this test's unique URL on their command line,
  // other than this PowerShell itself.
  const launched = (action: string) =>
    powershell(
      `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${path}*' } | ForEach-Object { ${action} }`,
    );
  try {
    const textarea = page.getByTestId("msg-textarea");
    await textarea.fill(`external ${url}`);
    await textarea.press("Enter");
    const link = page.locator(`a.msg-link[href="${url}"]`);
    await expect(link).toHaveAttribute("target", "_blank");
    const before = page.url();
    await link.click();
    // Loopback is outside the link-preview fetcher's allowed ranges, so a
    // browser user agent on this path is a browser loading the link; with the
    // page URL unchanged and no second page in the webview, that browser is
    // the system one.
    await expect
      .poll(() => hits.filter((hit) => hit.startsWith(path) && hit.includes("Mozilla")), {
        timeout: 30_000,
      })
      .not.toHaveLength(0);
    expect(page.url()).toBe(before);
    expect(nativeContext.pages()).toHaveLength(1);
  } finally {
    target.closeAllConnections();
    target.close();
    // Close only the browser this test opened: the process whose command line
    // carries this test's unique URL. Best effort — it must not mask a failure.
    await launched("taskkill /pid $_.ProcessId /t /f | Out-Null").catch(() => {});
  }
});

test("a stream pop-out the app closes takes its window along", async ({ nativePage: page }) => {
  const label = "owncord-popout-9999";
  const labels = () => invoke<string[]>(page, "plugin:window|get_all_windows");
  await page.evaluate((l) => {
    (window as any).__popout = window.open(`about:blank#${l}`, l, "popup,width=320,height=180");
  }, label);
  await expect.poll(labels).toContain(label);

  // What Bring back and an ended stream run (features/voice/popout.ts). The
  // window must go too, not stay on screen with its page gone.
  await page.evaluate(() => (window as any).__popout.close());
  await expect.poll(labels).not.toContain(label);
});

test("push-to-talk binds a key through capture and gates the mic on its real key state", async ({
  nativePage: page,
}) => {
  await ensureLoggedIn(page);
  const keybind = page.getByRole("button", { name: /^Push to talk: / });
  const openKeybinds = async () => {
    await openSettings(page);
    await page
      .locator(".settings-sidebar button.settings-nav-item", { hasText: "Keybinds" })
      .click();
    await expect(keybind).toBeVisible();
  };
  let held = false;
  try {
    // A key gates the mic only in the Push to talk input mode (Voice & Video).
    await openSettings(page);
    await page
      .locator(".settings-sidebar button.settings-nav-item", { hasText: "Voice & video" })
      .click();
    const pttMode = page.getByRole("radio", { name: "Push to talk" });
    await pttMode.click();
    await expect(pttMode).toHaveAttribute("aria-checked", "true");
    await page
      .locator(".settings-sidebar button.settings-nav-item", { hasText: "Keybinds" })
      .click();
    await expect(keybind).toBeVisible();
    await expect(keybind).toHaveText("Not set");
    await keybind.click();
    await expect(keybind).toHaveText("Press a supported key...");
    // Capture polls the global key state; it returns once the key is released.
    await sendKeys(chords([VK.F16]));
    await expect(keybind).toHaveText("F16");
    await expect(keybind).toHaveAccessibleName("Push to talk: F16");
    await page.keyboard.press("Escape");

    await page.locator(".channel-item.voice", { hasText: "voice-one" }).click();
    const widget = page.locator(".voice-widget.visible");
    // Same budget as voice-controls.spec.ts: three connect attempts.
    await expect(widget).toContainText("Voice Connected", { timeout: 60_000 });
    const mute = page.locator(".user-bar").getByRole("button", { name: "Mute", exact: true });

    // Each edge is a separate PowerShell start (about a second), which also
    // keeps these mute changes inside the server's two-per-second budget.
    const hold = async () => {
      held = true;
      await sendKeys([[VK.F16, "down"]]);
    };
    const release = async () => {
      await sendKeys([[VK.F16, "up"]]);
      held = false;
    };
    // A released key gates the mic without reading as the user's own mute:
    // the button keeps aria-pressed="false" and carries the ptt-gated state.
    await hold();
    await release();
    await expect(mute).toHaveClass(/\bptt-gated\b/);
    await expect(mute).toHaveAttribute("aria-pressed", "false");
    await hold();
    await expect(mute).not.toHaveClass(/\bptt-gated\b/);
    await release();
    await expect(mute).toHaveClass(/\bptt-gated\b/);

    // Clearing the binding lifts the gate that PTT itself applied.
    await openKeybinds();
    await page
      .locator(".settings-content .settings-pane.active")
      .getByRole("button", { name: "Clear", exact: true })
      .click();
    await expect(keybind).toHaveText("Not set");
    await page.keyboard.press("Escape");
    await expect(mute).not.toHaveClass(/\bptt-gated\b/);
    await expect(mute).toHaveAttribute("aria-pressed", "false");
    await widget.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(widget).toBeHidden();
  } finally {
    if (held) await sendKeys([[VK.F16, "up"]]);
  }
});
