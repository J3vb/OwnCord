/**
 * Mocked E2E: the four settings tabs the audit found untested (gap #9) —
 * Text & Images, Accessibility, Advanced, and Notifications.
 *
 * These assert on rendered UI and on the app's outgoing IPC, not on the
 * injected mock's own state:
 *   - Text & Images toggles gate what a later-rendered message draws
 *     (YouTube embed, inline image, generic link card, frozen GIF). The prefs are cached
 *     at module load and invalidated by the `owncord:pref-change` event
 *     `savePref` dispatches, so a message emitted AFTER the toggle proves the
 *     whole toggle -> storage -> render path, not just the switch.
 *   - Accessibility toggles own classes on <html> (reduced-motion,
 *     high-contrast, large-font, OS-motion sync) and the Role colors colour
 *     resolves on a newly rendered author.
 *   - Advanced drives Developer mode into message rendering and the
 *     "Clear all cache & restart" two-step confirm into the outgoing
 *     `plugin:process|restart` IPC.
 *   - Notifications is the mute list: a mute set from the sidebar context
 *     menu must appear here and Unmute must clear it.
 *
 * Native-only bits (Launch on login autostart, Open DevTools) are skipped: the
 * browser mock has no autostart plugin and DevTools is native chrome.
 */

import { expect, type Page } from "@playwright/test";
import { layoutTest as test } from "./fixtures";
import {
  buildTauriMockScript,
  grantExternalConsent,
  MOCK_PINNED_MESSAGES,
  navigateToMainPageReady,
  openSettings,
  switchSettingsTab,
  emitWsMessage,
  BASE_SESSION_ROUTES,
} from "./helpers";
import { Q1, setAppearance, textContrast } from "./support/accessibility";

// ---------------------------------------------------------------------------
// Local harness additions
// ---------------------------------------------------------------------------

/** Wraps the invoke the mock installed; passed as a `wrappers` entry so it runs
 *  in the mock's own init script. Self-contained: it is serialised. */
function stubNativeFs(): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internals = (window as any).__TAURI_INTERNALS__;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const log = (window as any).__invokeLog as Array<{ cmd: string; args?: unknown }>;
  const orig = internals.invoke;
  internals.invoke = async (cmd: string, args: unknown) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = args as any;
    // The stubs below answer before `orig` would record the call, so mirror
    // the mock's own `__invokeLog` here to keep the IPC evidence complete.
    const stubs =
      cmd === "plugin:path|resolve_directory" ||
      cmd === "plugin:path|join" ||
      cmd === "plugin:fs|read_dir" ||
      cmd === "plugin:fs|remove" ||
      cmd === "plugin:fs|exists" ||
      cmd === "plugin:fs|mkdir" ||
      cmd === "plugin:fs|write_text_file";
    if (stubs) log.push({ cmd, args });
    if (cmd === "plugin:path|resolve_directory") return "/mock/appdata";
    if (cmd === "plugin:path|join") return ((a?.paths as string[]) ?? []).join("/");
    // A small set of on-disk log files so the Advanced tab's cache actions
    // have something to delete (the log dir holds at most MAX_LOG_FILES).
    if (cmd === "plugin:fs|read_dir") {
      return [
        { name: "2026-01-01.jsonl", isDirectory: false },
        { name: "2026-01-02.jsonl", isDirectory: false },
      ];
    }
    if (cmd === "plugin:fs|remove") return;
    if (cmd === "plugin:fs|exists") return true;
    if (cmd === "plugin:fs|mkdir") return;
    if (cmd === "plugin:fs|write_text_file") return;
    // The broker hands a .gif URL back as a 1x1 GIF so the GIF-freeze path
    // runs; every other external image still refuses as in the base mock.
    if (cmd === "external_image" && String(a?.url ?? "").endsWith(".gif")) {
      const gif = atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7");
      return Uint8Array.from(gif, (c) => c.charCodeAt(0)).buffer;
    }
    return orig(cmd, args);
  };
}

/**
 * A full mocked session whose ready payload can override members, plus a
 * `wrappers` entry that answers the native path/fs plugin calls the
 * Advanced tab's cache actions make. Without it `appLogDir()`/`readDir()`
 * resolve null from the mock's unhandled-command fallback and "Clear Log
 * Files" lands in its "Failed" branch instead of exercising the real flow.
 */
async function mockSession(
  page: Page,
  opts: { members?: unknown[]; seedMutes?: number[] } = {},
): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ...BASE_SESSION_ROUTES,
        { pattern: "/pins", status: 200, body: MOCK_PINNED_MESSAGES },
      ],
      simulateWsFlow: true,
      wrappers: [stubNativeFs],
      ...(opts.members !== undefined ? { readyOverrides: { members: opts.members } } : {}),
    }),
  );

  if (opts.seedMutes !== undefined && opts.seedMutes.length > 0) {
    // Legacy unscoped key on purpose: channel-mutes migrates it to the
    // host-scoped key on first read, and this test does not know the host
    // before login. Seed at document start so the migration sees it.
    await page.addInitScript((ids: number[]) => {
      localStorage.setItem("owncord:settings:mutedChannels", JSON.stringify(ids));
    }, opts.seedMutes);
  }
}

/** A settings toggle whose row carries `label`. */
function toggleFor(page: Page, label: string) {
  return page.locator(".setting-row", { hasText: label }).locator(".toggle");
}

/** The `<html>` classes, as a plain array. */
async function htmlClasses(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.documentElement.classList]);
}

/** Read the mute list from whichever scoped key exists. */
async function readStoredMuteList(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const prefix = "owncord:settings:mutedChannels";
    const key = Object.keys(localStorage).find((k) => k === prefix || k.startsWith(`${prefix}:`));
    return key === undefined ? [] : (JSON.parse(localStorage.getItem(key) ?? "[]") as number[]);
  });
}

/** Emit a chat message from another user into the active channel. */
async function emitChat(
  page: Page,
  id: number,
  content: string,
  author = { id: 2, username: "otheruser" as const },
): Promise<void> {
  await emitWsMessage(page, {
    type: "chat_message",
    payload: {
      id,
      channel_id: 1,
      user: { id: author.id, username: author.username, avatar: "" },
      content,
      timestamp: new Date(2026, 2, 15, 10, (id % 50) + 1).toISOString(),
      edited_at: null,
      attachments: [],
      reactions: [],
      reply_to: null,
      pinned: false,
      deleted: false,
    },
  });
}

/** Close the settings overlay and wait for it to leave the open state. */
async function closeSettings(page: Page): Promise<void> {
  await page.locator(".settings-close-btn").click();
  await expect(page.locator("[data-testid='settings-overlay']")).not.toHaveClass(/open/);
}

// ---------------------------------------------------------------------------
// Text & Images
// ---------------------------------------------------------------------------

test.describe("Settings — Text & Images Tab", () => {
  test.beforeEach(async ({ page }) => {
    await mockSession(page);
    await grantExternalConsent(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
  });

  test("Show embeds off suppresses a YouTube embed, on restores it", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Text & images");

    const toggle = toggleFor(page, "Show embeds");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:showEmbeds"))).toBe(
      "false",
    );

    await closeSettings(page);
    await emitChat(page, 9101, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    // The message itself rendered — so the missing embed is the gate, not a
    // message that never showed up.
    await expect(page.locator("[data-testid='message-9101'] .msg-text")).toContainText("youtube");
    await expect(page.locator("[data-testid='message-9101'] .msg-embed-youtube")).toHaveCount(0);

    // Flip it back on and prove the embed renders again — concealed, because
    // turning the toggle off revoked the external-content consent (B9-8, Q3).
    await openSettings(page);
    await switchSettingsTab(page, "Text & images");
    await toggleFor(page, "Show embeds").click();
    await closeSettings(page);
    await emitChat(page, 9102, "https://www.youtube.com/watch?v=aaaaaaaaaaa");
    await expect(
      page
        .locator("[data-testid='message-9102']")
        .getByRole("button", { name: "Load external content from www.youtube.com" }),
    ).toBeVisible();
  });

  test("Inline attachment preview off suppresses a direct image URL", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Text & images");

    const toggle = toggleFor(page, "Inline attachment preview");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await closeSettings(page);
    await emitChat(page, 9201, "https://example.com/photo.png");
    await expect(page.locator("[data-testid='message-9201'] .msg-text")).toContainText("photo.png");
    await expect(page.locator("[data-testid='message-9201'] .msg-image")).toHaveCount(0);

    await openSettings(page);
    await switchSettingsTab(page, "Text & images");
    await toggleFor(page, "Inline attachment preview").click();
    await closeSettings(page);
    await emitChat(page, 9202, "https://example.com/other.png");
    // Back on, concealed: turning it off revoked the consent (B9-8, Q3).
    await expect(
      page
        .locator("[data-testid='message-9202']")
        .getByRole("button", { name: "Load external content from example.com" }),
    ).toBeVisible();
  });

  test("Link preview off suppresses a generic link card", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Text & images");

    const toggle = toggleFor(page, "Link preview");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await closeSettings(page);
    await emitChat(page, 9301, "https://example.com/some-article-page");
    await expect(page.locator("[data-testid='message-9301'] .msg-text")).toContainText(
      "some-article-page",
    );
    await expect(page.locator("[data-testid='message-9301'] .msg-embed-link")).toHaveCount(0);

    await openSettings(page);
    await switchSettingsTab(page, "Text & images");
    await toggleFor(page, "Link preview").click();
    await closeSettings(page);
    await emitChat(page, 9302, "https://example.com/another-article");
    // Back on, concealed: turning it off revoked the consent (B9-8, Q3).
    await expect(
      page
        .locator("[data-testid='message-9302']")
        .getByRole("button", { name: "Load external content from example.com" }),
    ).toBeVisible();
  });

  test("Animate GIFs off renders a new GIF frozen, on renders it playing", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Text & images");

    const toggle = toggleFor(page, "Animate GIFs");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await closeSettings(page);
    await emitChat(page, 9351, "https://example.com/frozen.gif");
    const frozen = page.locator("[data-testid='message-9351'] .msg-image");
    await expect(frozen).toHaveClass(/gif-paused/);
    await expect(frozen.locator(".gif-play-btn")).not.toHaveClass(/playing/);

    await openSettings(page);
    await switchSettingsTab(page, "Text & images");
    await toggleFor(page, "Animate GIFs").click();
    await closeSettings(page);
    await emitChat(page, 9352, "https://example.com/playing.gif");
    const playing = page.locator("[data-testid='message-9352'] .msg-image");
    await expect(playing.locator(".gif-play-btn")).toHaveClass(/playing/);
    await expect(playing).not.toHaveClass(/gif-paused/);
  });
});

// ---------------------------------------------------------------------------
// Accessibility
// ---------------------------------------------------------------------------

test.describe("Settings — Accessibility Tab", () => {
  test.beforeEach(async ({ page }) => {
    // otheruser is seeded as admin so Role colors has a server colour
    // (#ff0000, MOCK_ROLES) to switch away from.
    await mockSession(page, {
      members: [
        { id: 1, username: "testuser", avatar: "", status: "online", role: "admin" },
        { id: 2, username: "otheruser", avatar: "", status: "online", role: "admin" },
      ],
    });
    await page.goto("/");
    await navigateToMainPageReady(page);
  });

  test("High contrast toggles the html high-contrast class", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Accessibility");

    const toggle = toggleFor(page, "High contrast");
    await toggle.click();
    expect(await htmlClasses(page)).toContain("high-contrast");
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    await toggle.click();
    expect(await htmlClasses(page)).not.toContain("high-contrast");
  });

  test("Large font toggles the html large-font class", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Accessibility");

    const fontSize = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--font-size").trim(),
      );
    expect(await fontSize()).toBe("16px");

    const toggle = toggleFor(page, "Large font");
    await toggle.click();
    expect(await htmlClasses(page)).toContain("large-font");
    expect(await fontSize()).toBe("18px");

    await toggle.click();
    expect(await htmlClasses(page)).not.toContain("large-font");
    expect(await fontSize()).toBe("16px");
  });

  test("Reduce motion toggles the html reduced-motion class", async ({ page }) => {
    // Sync with OS is on by default (B9-2, Q1), so the OS must not be asking
    // for reduced motion or the class would stay on regardless of the toggle.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openSettings(page);
    await switchSettingsTab(page, "Accessibility");

    const toggle = toggleFor(page, "Reduce motion");
    await toggle.click();
    expect(await htmlClasses(page)).toContain("reduced-motion");
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:reducedMotion"))).toBe(
      "true",
    );

    await toggle.click();
    expect(await htmlClasses(page)).not.toContain("reduced-motion");
  });

  test("Sync with OS hands the reduced-motion class to the OS media query", async ({ page }) => {
    // The Playwright context runs with reducedMotion: "reduce", so the OS
    // query matches. Sync with OS is on by default (B9-2, Q1), so the class
    // follows the OS from startup; turning sync off falls back to the manual
    // pref (false here), and turning it back on hands it to the OS again.
    await openSettings(page);
    await switchSettingsTab(page, "Accessibility");

    const toggle = toggleFor(page, "Sync with OS");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await htmlClasses(page)).toContain("reduced-motion");

    // With sync on the class follows the OS query live, in both directions.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect.poll(() => htmlClasses(page)).not.toContain("reduced-motion");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => htmlClasses(page)).toContain("reduced-motion");

    await toggle.click();
    expect(await htmlClasses(page)).not.toContain("reduced-motion");

    await toggle.click();
    expect(await htmlClasses(page)).toContain("reduced-motion");
  });

  test("Role colors off recolours a newly rendered author to the member colour", async ({
    page,
  }) => {
    await emitChat(page, 9401, "colored when roles on");
    const onAuthor = page.locator("[data-testid='message-9401'] .msg-author");
    await expect(onAuthor).toHaveAttribute("data-role-color", "#ff0000");
    // #ff0000 reads 3.92:1 on neon-glow, so the role clamp lightens it to a
    // red that reads, rather than dropping the colour.
    const onColor = await onAuthor.evaluate((el) => getComputedStyle(el).color);
    expect(onColor).toBe("rgb(255, 92, 92)");

    await openSettings(page);
    await switchSettingsTab(page, "Accessibility");
    await toggleFor(page, "Role colors").click();
    await closeSettings(page);
    await emitChat(page, 9402, "member color when roles off");
    const offAuthor = page.locator("[data-testid='message-9402'] .msg-author");
    await expect(offAuthor).toHaveAttribute("data-role-color", "var(--role-member)");
    const offColor = await offAuthor.evaluate((el) => getComputedStyle(el).color);
    expect(offColor).toBe("rgb(148, 155, 164)");
  });
});

// ---------------------------------------------------------------------------
// Advanced
// ---------------------------------------------------------------------------

test.describe("Settings — Advanced Tab", () => {
  test.beforeEach(async ({ page }) => {
    await mockSession(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
  });

  test("Developer mode reveals the per-message Copy ID action", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Advanced");

    const toggle = toggleFor(page, "Developer mode");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:developerMode"))).toBe(
      "true",
    );

    await closeSettings(page);
    await emitChat(page, 9501, "dev mode on");
    // Copy Message ID lives in the "..." menu now (WP 3A-7).
    await page.locator("[data-testid='message-9501']").hover();
    await page.locator("[data-testid='msg-more-9501']").click();
    await expect(page.locator("[data-testid='msg-menu-copy-id']")).toBeVisible();
    await page.keyboard.press("Escape");

    await openSettings(page);
    await switchSettingsTab(page, "Advanced");
    await toggleFor(page, "Developer mode").click();
    await closeSettings(page);
    await emitChat(page, 9502, "dev mode off");
    await page.locator("[data-testid='message-9502']").hover();
    await page.locator("[data-testid='msg-more-9502']").click();
    await expect(page.locator(".message-context-menu")).toBeVisible();
    await expect(page.locator("[data-testid='msg-menu-copy-id']")).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("Clear image cache deletes the IndexedDB image cache", async ({ page }) => {
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          // Opens at whatever version the app uses, so a schema bump never refuses it.
          const req = indexedDB.open("owncord-image-cache");
          req.onupgradeneeded = () => undefined;
          req.onsuccess = () => {
            req.result.close();
            resolve();
          };
          req.onerror = () => reject(req.error);
        }),
    );

    await openSettings(page);
    await switchSettingsTab(page, "Advanced");

    const btn = page
      .locator(".setting-row", { hasText: "Clear image cache" })
      .locator("button.ac-btn");
    await btn.click();
    await expect(btn).toHaveText("Cleared!");

    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const dbs = await indexedDB.databases();
          return dbs.some((d) => d.name === "owncord-image-cache");
        }),
      )
      .toBe(false);
  });

  test("Clear log files removes the persisted JSONL files", async ({ page }) => {
    await openSettings(page);
    await switchSettingsTab(page, "Advanced");

    const btn = page
      .locator(".setting-row", { hasText: "Clear log files" })
      .locator("button.ac-btn");
    await btn.click();
    await expect(btn).toHaveText("Cleared!");

    // The action's only observable effect is outgoing IPC: one fs remove per
    // JSONL file the read_dir returned.
    const removed = await page.evaluate(() =>
      (
        window as unknown as { __invokeLog: Array<{ cmd: string; args?: { path?: string } }> }
      ).__invokeLog
        .filter((e) => e.cmd === "plugin:fs|remove")
        .map((e) => e.args?.path ?? ""),
    );
    expect(removed.filter((p) => p.endsWith("2026-01-01.jsonl"))).toHaveLength(1);
    expect(removed.filter((p) => p.endsWith("2026-01-02.jsonl"))).toHaveLength(1);
  });

  test("Clear all cache & restart is a two-step confirm that relaunches", async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("owncord:profiles", JSON.stringify([{ name: "X" }]));
      localStorage.setItem("owncord:settings:fontSize", "20");
    });

    await openSettings(page);
    await switchSettingsTab(page, "Advanced");

    const btn = page
      .locator(".setting-row", { hasText: "Clear all cache & restart" })
      .locator("button.ac-btn");
    await btn.click();
    await expect(btn).toHaveText("Are you sure? Click again");
    await expect(btn).toHaveClass(/ac-btn-danger/);

    await btn.click();
    await page.waitForFunction(() =>
      (window as unknown as { __invokeLog: Array<{ cmd: string }> }).__invokeLog.some(
        (e) => e.cmd === "plugin:process|restart",
      ),
    );

    // User-critical storage survives; ordinary prefs are cleared.
    const preserved = await page.evaluate(() => localStorage.getItem("owncord:profiles"));
    expect(preserved).not.toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("owncord:settings:fontSize"))).toBeNull();
  });
});

test.describe("Settings — Advanced Tab button contrast", () => {
  // The cache actions are secondary buttons and Clear & restart is destructive
  // (danger text at rest, danger fill once armed); each must read at 4.5:1 on
  // its composited background in every theme, with and without High contrast.
  for (const theme of ["dark", "neon-glow", "midnight", "gunmetal", "light"] as const) {
    test(`${theme}: secondary and destructive buttons read at 4.5:1`, async ({ page }) => {
      await mockSession(page);
      await page.goto("/");
      const failures: string[] = [];
      for (const highContrast of [false, true]) {
        await setAppearance(page, { theme, highContrast, accent: null });
        await navigateToMainPageReady(page);
        await openSettings(page);
        await switchSettingsTab(page, "Advanced");
        const button = (label: string) =>
          page.locator(".setting-row", { hasText: label }).locator("button.ac-btn");
        const check = async (name: string): Promise<void> => {
          const { ratio } = await textContrast(button(name));
          if (ratio < Q1.text) failures.push(`hc=${highContrast} ${name}: ${ratio.toFixed(2)}`);
        };
        await check("Clear image cache");
        await check("Clear all cache & restart");
        await button("Clear all cache & restart").click();
        await expect(button("Clear all cache & restart")).toHaveClass(/ac-btn-danger/);
        await page.mouse.move(0, 0);
        await check("Clear all cache & restart");
      }
      expect(failures).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// Notifications — mute list / unmute
// ---------------------------------------------------------------------------

test.describe("Settings — Notifications Tab", () => {
  test.beforeEach(async ({ page }) => {
    await mockSession(page);
    await page.goto("/");
    await navigateToMainPageReady(page);
  });

  test("mute from the sidebar appears in the list and Unmute clears it", async ({ page }) => {
    const channelOne = page.locator("[data-testid='channel-1']");
    await channelOne.click({ button: "right" });
    await page.locator("[data-testid='ctx-mute-channel']").click();
    await expect(page.locator("[data-testid='channel-1']")).toHaveClass(/muted/);

    await openSettings(page);
    await switchSettingsTab(page, "Notifications");

    const row = page.locator("[data-testid='muted-channel-list'] .settings-muted-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator(".settings-muted-name")).toHaveText("#general");

    await page.locator("[data-testid='unmute-1']").click();
    await expect(page.locator("[data-testid='muted-empty']")).toHaveText("Nothing is muted.");
    expect(await readStoredMuteList(page)).not.toContain(1);

    // Cross-surface proof it stuck: the context menu offers Mute again.
    await closeSettings(page);
    await page.locator("[data-testid='channel-1']").click({ button: "right" });
    await expect(page.locator("[data-testid='ctx-mute-channel']")).toHaveText("Mute Channel");
  });

  test("a mute that outlives its channel is listed and can be cleared", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem("owncord:settings:screenLayout", JSON.stringify("classic"));
      localStorage.setItem("owncord:settings:deckSwitchDone", "true");
      localStorage.setItem("owncord:settings:newAppNoticeSeen", "true");
    });
    await mockSession(page, { seedMutes: [999] });
    await page.reload();
    await navigateToMainPageReady(page);

    await openSettings(page);
    await switchSettingsTab(page, "Notifications");

    const row = page.locator("[data-testid='muted-channel-list'] .settings-muted-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator(".settings-muted-name")).toHaveText("Channel 999");

    await page.locator("[data-testid='unmute-999']").click();
    await expect(page.locator("[data-testid='muted-empty']")).toBeVisible();
    expect(await readStoredMuteList(page)).not.toContain(999);
  });
});
