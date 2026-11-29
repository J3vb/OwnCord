/**
 * The chat's reading position across a change of look. A reader three screens
 * up the history who switches Compact on in Settings finds the message they
 * were reading where it was: the list re-estimates every row for the new look
 * in one pass and holds the row at the top of the view. Deck and Classic both
 * show the Compact toggle.
 *
 * The Log density (Deck desktop, seeded as `chatDensity: "log"`): the gutter
 * holds the time, the avatar and the name; a thread opened beside a 1280 px
 * window leaves the main chat too narrow for Log, and closing it brings Log
 * back, each keeping the row being read.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  findUnnamedControls,
  focusIndicator,
  keyboardReachable,
  Q1,
  textContrast,
} from "./support/accessibility";
import { undersizedTargets } from "./support/a11yHarness";
import {
  MOCK_CHANNELS,
  ROUTE_HEALTH,
  ROUTE_LOGIN,
  ROUTE_PINS,
  buildTauriMockScript,
  navigateToMainPageReady,
  openSettings,
  switchSettingsTab,
} from "./helpers";

const DESKTOP = { width: 1333, height: 934 } as const;
const HISTORY = 160;

/** A history of mixed lengths, newest first as the server sends it: runs by
 *  one author (grouped rows), and rows of one, two and several lines. */
function history(count = HISTORY, extra: (i: number) => object = () => ({})): unknown[] {
  const users = [
    { id: 1, username: "testuser", avatar: "" },
    { id: 2, username: "otheruser", avatar: "" },
  ];
  const rows = Array.from({ length: count }, (_, i) => ({
    id: 1000 + i,
    channel_id: 1,
    user: users[Math.floor(i / 3) % 2],
    content:
      i % 5 === 0
        ? `Row ${i}: ${"a longer line that wraps across the column ".repeat(6)}`
        : i % 7 === 0
          ? `Row ${i}\nsecond line\nthird line`
          : `Row ${i}`,
    timestamp: new Date(Date.UTC(2026, 2, 15, 9, i)).toISOString(),
    edited_at: null,
    attachments: [],
    reactions: [],
    reply_to: null,
    pinned: false,
    deleted: false,
    ...extra(i),
  }));
  return rows.reverse();
}

async function openLongChannel(
  page: Page,
  messages: unknown[] = history(),
  viewport: { width: number; height: number } = DESKTOP,
  routes: ReadonlyArray<{ pattern: string; status: number; body: unknown }> = [],
  channels: unknown[] = MOCK_CHANNELS,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ROUTE_HEALTH,
        ROUTE_LOGIN,
        ROUTE_PINS,
        ...routes,
        { pattern: "/messages", status: 200, body: { messages, has_more: false } },
      ],
      simulateWsFlow: true,
      readyOverrides: { channels },
    }),
  );
  await page.goto("/");
  await navigateToMainPageReady(page);
  await expect(page.locator(`[data-testid='message-${1000 + messages.length - 1}']`)).toBeVisible({
    timeout: 10_000,
  });
}

/** Two animation frames: a resize pass and the frame it may schedule. */
const settle = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))),
      ),
  );

/** Scroll the chat `screens` viewports up from the bottom. */
async function scrollUp(page: Page, screens: number): Promise<void> {
  await page.locator(".messages-container").evaluate((el, n) => {
    el.scrollTop = el.scrollHeight - el.clientHeight * (n + 1);
  }, screens);
  for (let i = 0; i < 3; i++) await settle(page);
}

/** The row the list holds, and its distance from the top of the view: the
 *  first message row that starts in view the way the list's heights count a
 *  row, from the top of its margin, below the list's own top padding. */
async function anchor(page: Page): Promise<{ id: string; offset: number }> {
  return page.locator(".messages-container").evaluate((root) => {
    const top = root.getBoundingClientRect().top;
    const padding = parseFloat(getComputedStyle(root).paddingTop);
    for (const row of root.querySelectorAll<HTMLElement>(".virtual-content > .message")) {
      const offset = row.getBoundingClientRect().top - top;
      const margin = parseFloat(getComputedStyle(row).marginTop);
      if (offset - margin - padding >= 0) return { id: row.dataset["testid"] ?? "", offset };
    }
    return { id: "", offset: Number.NaN };
  });
}

/** Where the row `id` now sits from the top of the view. */
const offsetOf = (page: Page, id: string): Promise<number> =>
  page.locator(".messages-container").evaluate((root, testId) => {
    const row = root.querySelector(`[data-testid='${testId}']`);
    return row === null
      ? Number.NaN
      : row.getBoundingClientRect().top - root.getBoundingClientRect().top;
  }, id);

async function toggleCompact(page: Page): Promise<void> {
  await openSettings(page);
  await switchSettingsTab(page, "Appearance");
  await page.locator(".setting-row", { hasText: "Compact mode" }).locator(".toggle").click();
  await expect(page.locator("html")).toHaveClass(/compact-mode/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-overlay")).not.toHaveClass(/open/);
  for (let i = 0; i < 3; i++) await settle(page);
}

for (const layout of ["deck", "classic"] as const) {
  test.describe(`chat look change (${layout})`, () => {
    test.use({ screenLayout: layout });

    test("Compact toggled in Settings keeps the row being read in place", async ({ page }) => {
      await openLongChannel(page);
      if (layout === "deck") await expect(page.locator("html")).toHaveClass(/layout-deck/);
      await expect(page.locator("html")).not.toHaveClass(/compact-mode/);
      await scrollUp(page, 3);
      const before = await anchor(page);
      expect(before.id).toMatch(/^message-/);

      await toggleCompact(page);

      expect(Math.abs((await offsetOf(page, before.id)) - before.offset)).toBeLessThanOrEqual(4);
    });
  });
}

/** A thread on every eighth row, so one starts in any screen of the history. */
const THREAD_ID = 9000;
const threaded = (i: number): object =>
  i % 8 === 0
    ? {
        thread: {
          id: THREAD_ID + i,
          parent_id: 1,
          name: `Thread ${i}`,
          owner_id: 1,
          starter_message_id: 1000 + i,
          archived: false,
          locked: false,
          auto_archive_minutes: 4320,
          message_count: 1,
          last_message_at: "2026-03-15T10:05:00Z",
          created_at: "2026-03-15T10:00:00Z",
        },
      }
    : {};

/** The row the Log check looks at: a reply with code, a file and reactions, by
 *  an imported author. */
const busyLast =
  (count: number) =>
  (i: number): object =>
    i === count - 1
      ? {
          content: "see this:\n```\nconst x = 1;\n```",
          reply_to: 1000 + count - 2,
          imported_author: { name: "Someone imported from another app" },
          attachments: [
            {
              id: "f1",
              filename: "notes.pdf",
              size: 2048,
              mime: "application/pdf",
              url: "/f/n.pdf",
            },
          ],
          reactions: [
            { emoji: "👍", count: 2, me: true },
            { emoji: "🎉", count: 1, me: false },
          ],
        }
      : {};

/** The main chat's list: the thread panel's list sits outside the chat area. */
const list = (page: Page) => page.locator("[data-testid='chat-area'] .messages-container");

/** Where row `id` sits from the top of the main list's view; with no id, the
 *  row the list holds (as `anchor` finds it) and where it sits. */
const mainRow = (page: Page, id?: string): Promise<{ id: string; offset: number }> =>
  list(page).evaluate((root, wanted) => {
    const top = root.getBoundingClientRect().top;
    const padding = parseFloat(getComputedStyle(root).paddingTop);
    const rows = [...root.querySelectorAll<HTMLElement>(".virtual-content > .message")];
    const row = rows.find((r) =>
      wanted === undefined
        ? r.getBoundingClientRect().top - parseFloat(getComputedStyle(r).marginTop) - top >= padding
        : r.dataset["testid"] === wanted,
    );
    return {
      id: row?.dataset["testid"] ?? "",
      offset: (row?.getBoundingClientRect().top ?? NaN) - top,
    };
  }, id);
const logFit = (page: Page): Promise<boolean> =>
  list(page).evaluate((root) => root.classList.contains("log-fit"));

test.describe("the Log density (Deck desktop)", () => {
  test.use({ screenLayout: "deck", chatDensity: "log" });

  test("a row's gutter: time, avatar and name share the first line; nothing overlaps", async ({
    page,
  }) => {
    await openLongChannel(page, history(HISTORY, busyLast(HISTORY)));
    await expect(page.locator("html")).toHaveClass(/chat-log/);
    expect(await logFit(page)).toBe(true);
    const row = page.locator(`[data-testid='message-${1000 + HISTORY - 1}']`);
    const parts = await row.evaluate((el) => {
      const rect = (sel: string) => {
        const r = el.querySelector(sel)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      return {
        line: rect(".msg-header"),
        time: rect(".msg-compact-time"),
        avatar: rect(".msg-avatar"),
        name: rect(".msg-author"),
        others: [".msg-reply-ref", ".msg-text", ".msg-reactions"].map(rect),
      };
    });
    expect(Math.abs(parts.time.top - parts.line.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(parts.name.top - parts.line.top)).toBeLessThanOrEqual(1);
    const mid = (r: { top: number; bottom: number }) => (r.top + r.bottom) / 2;
    expect(Math.abs(mid(parts.avatar) - mid(parts.line))).toBeLessThanOrEqual(1);
    expect(parts.name.right - parts.name.left).toBeGreaterThanOrEqual(24);
    expect(parts.name.bottom - parts.name.top).toBeGreaterThanOrEqual(24);
    const boxes = [parts.time, parts.avatar, parts.name, ...parts.others];
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        const overlap =
          a.left < b.right - 0.5 &&
          b.left < a.right - 0.5 &&
          a.top < b.bottom - 0.5 &&
          b.top < a.bottom - 0.5;
        expect(overlap).toBe(false);
      }
    }
  });

  test("a grouped row has no name", async ({ page }) => {
    await openLongChannel(page);
    // Rows 0-2 are one author's run: the last two are grouped under the first.
    const grouped = page.locator(".message.grouped").first();
    await expect(grouped).toBeVisible();
    await expect(grouped.locator(".msg-author")).toBeHidden();
    await expect(grouped.locator(".msg-hover-time")).toBeVisible();
  });

  test("2 000 rows scroll from the bottom to the top with no two rows overlapping", async ({
    page,
  }) => {
    await openLongChannel(page, history(2000));
    const root = list(page);
    for (let step = 0; step < 40; step++) {
      const overlaps = await root.evaluate((el) => {
        const rows = [...el.querySelectorAll<HTMLElement>(".virtual-content > *")];
        let bad = 0;
        for (let i = 1; i < rows.length; i++) {
          if (
            rows[i]!.getBoundingClientRect().top <
            rows[i - 1]!.getBoundingClientRect().bottom - 0.5
          )
            bad++;
        }
        el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 3);
        return bad;
      });
      expect(overlaps).toBe(0);
      await settle(page);
      if (await root.evaluate((el) => el.scrollTop === 0)) break;
    }
    expect(await logFit(page)).toBe(true);
  });

  test("a thread opened while scrolled up leaves Log and closing it brings Log back, keeping the row", async ({
    page,
  }) => {
    await openLongChannel(page, history(HISTORY, threaded), { width: 1280, height: 720 }, [
      {
        pattern: `/channels/${THREAD_ID}`,
        status: 200,
        body: { messages: [], has_more: false },
      },
    ]);
    expect(await logFit(page)).toBe(true);
    await scrollUp(page, 3);
    const chip = page.locator(".messages-container .msg-thread-chip").filter({
      has: page.locator(":scope:visible"),
    });
    const inView = await chip.evaluateAll((els) => {
      const root = document.querySelector(".messages-container")!.getBoundingClientRect();
      return els.findIndex((e) => {
        const r = e.getBoundingClientRect();
        return r.top > root.top + 40 && r.bottom < root.bottom - 40;
      });
    });
    expect(inView).toBeGreaterThanOrEqual(0);
    const before = await mainRow(page);

    await chip.nth(inView).click();
    await expect(page.getByTestId("thread-panel")).toBeVisible();
    for (let i = 0; i < 3; i++) await settle(page);
    expect(await logFit(page)).toBe(false);
    expect(Math.abs((await mainRow(page, before.id)).offset - before.offset)).toBeLessThanOrEqual(
      4,
    );

    const open = await mainRow(page);
    await page.getByTestId("thread-close").click();
    await expect(page.getByTestId("thread-panel")).toBeHidden();
    for (let i = 0; i < 3; i++) await settle(page);
    expect(await logFit(page)).toBe(true);
    expect(Math.abs((await mainRow(page, open.id)).offset - open.offset)).toBeLessThanOrEqual(4);
  });

  test("targets: the name, the hover toolbar and the reaction chips are 24 x 24 or more", async ({
    page,
  }) => {
    await openLongChannel(page, history(HISTORY, busyLast(HISTORY)));
    const row = page.locator(`[data-testid='message-${1000 + HISTORY - 2}']`);
    await row.hover();
    const controls = list(page).locator(
      ".msg-author[role=button], .msg-actions-bar button, .reaction-chip",
    );
    expect(await controls.count()).toBeGreaterThan(3);
    expect(await undersizedTargets(controls, { skipHidden: true })).toEqual([]);
  });

  test("the shared accessibility checks hold on a Log row", async ({ page }) => {
    // A short history, so Tab from the top reaches the list's rows.
    await openLongChannel(page, history(6, busyLast(6)));
    const root = list(page);
    expect(await findUnnamedControls(root)).toEqual([]);
    // Rows 3-5 are one author's run; row 3 heads it and shows the name.
    const row = page.locator("[data-testid='message-1003']");
    expect(await keyboardReachable(page, row.locator(".msg-author"))).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);
    for (const part of [".msg-compact-time", ".msg-author", ".msg-text"]) {
      expect((await textContrast(row.locator(part))).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });

  test("the day and NEW labels: a NEW count, and the shared accessibility checks", async ({
    page,
  }) => {
    // Six rows yesterday evening, six this morning; the last three unread.
    const day = (back: number, hour: number, minute: number): string => {
      const at = new Date();
      at.setDate(at.getDate() - back);
      at.setHours(hour, minute, 0, 0);
      return at.toISOString();
    };
    const rows = history(12, (i) => ({
      timestamp: i < 6 ? day(1, 21, 10 + i * 9) : day(0, 9, 2 + i * 9),
    }));
    await openLongChannel(
      page,
      rows,
      DESKTOP,
      [],
      [{ ...MOCK_CHANNELS[0], unread_count: 3 }, ...MOCK_CHANNELS.slice(1)],
    );
    const root = list(page);
    const days = root.locator(".msg-day-divider .log-day");
    await expect(days).toHaveText([/^Yesterday · \w/, /^Today · \w/]);
    await expect(days.first()).toBeVisible();
    await expect(root.locator(".msg-day-divider .date").first()).toBeHidden();
    const fresh = root.getByTestId("new-messages-divider");
    await expect(fresh.locator(".log-new-count")).toHaveText("· 3");
    await expect(fresh.locator(".log-new-count")).toBeVisible();
    await expect(fresh.locator(".log-new-hint")).toBeVisible();
    // Each label is exactly the 32 px the row estimate gives it.
    for (const label of [root.locator(".msg-day-divider").last(), fresh]) {
      expect(await label.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(32);
    }

    expect(await findUnnamedControls(root)).toEqual([]);
    // The labels hold no control: Tab passes them to the first row after NEW.
    const after = page.locator("[data-testid='message-1009'] .msg-author");
    expect(await keyboardReachable(page, after)).toBe(true);
    expect((await focusIndicator(page)).problems).toEqual([]);
    for (const part of [
      root.locator(".log-day-rel").first(),
      days.first(),
      fresh.locator(".label"),
      fresh.locator(".log-new-count"),
      fresh.locator(".log-new-hint"),
    ]) {
      expect((await textContrast(part)).ratio).toBeGreaterThanOrEqual(Q1.text);
    }
  });
});
