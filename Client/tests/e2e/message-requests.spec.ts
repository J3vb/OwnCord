/**
 * B9-5: the Message Requests inbox in the real shell (Q2), and the B9-6
 * decisions on it (keyboard, focus, contrast and reflow; the real-server
 * transitions are fullstack/message-requests.spec.ts).
 *
 * Journey: open a first-contact request, read the sender and the plain text,
 * leave, and reconnect, without accepting it or fetching anything on the
 * stranger's behalf. The fetch spies are the Tauri IPC log (every HTTP call,
 * the external-content broker, notifications) and the browser's own request
 * events (an <img>, a CSS url(), a prefetch).
 */
import type { Page, Request } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  buildTauriMockScript,
  emitWsEvent,
  emitWsMessage,
  openDmRow,
  openHome,
  expectDmMode,
  BASE_SESSION_ROUTES,
  navigateToMainPageReady,
  dmChannel,
} from "./helpers";
import {
  findUnnamedControls,
  focusIndicator,
  Q1,
  setAppearance,
  textContrast,
} from "./support/accessibility";

const HOSTILE = [
  "hey, check this out https://evil.example/cat.gif",
  "![img](https://evil.example/pixel.png) <img src=https://evil.example/x.png>",
  ":party_parrot: @everyone [file](/api/v1/files/42/download)",
  "averyveryverylongunbrokenwordthatmustwrapinsteadofpushingthelayoutsidewaysaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
].join("\n");

const REQUESTS = [
  {
    id: 2,
    channel_id: 202,
    sender: {
      id: 12,
      username: "stranger",
      display_name: "A Stranger",
      avatar: "https://tracker.example/avatar.png",
    },
    preview: { message_id: 902, content: HOSTILE, timestamp: "2026-09-05T12:00:00Z" },
    created_at: "2026-09-05T12:00:00Z",
  },
  {
    // An erased sender with an attachment-only first message.
    id: 1,
    channel_id: 201,
    sender: { id: 11, username: "", display_name: "", avatar: "" },
    preview: null,
    created_at: "2026-09-04T09:30:00Z",
  },
];

const DM_CHANNELS = [dmChannel(100)];

type Route = { pattern: string; status: number; body: unknown; method?: string };

const decided = (id: number, verb: string, state: string): Route => ({
  pattern: `/api/v1/dm-requests/${id}/${verb}`,
  method: "POST",
  status: 200,
  body: { id, state, decided_at: "2026-09-06T08:00:00Z" },
});

function mockScript(decisions: readonly Route[] = []): string {
  return buildTauriMockScript({
    httpRoutes: [
      ...decisions,
      ...BASE_SESSION_ROUTES,
      { pattern: "/api/v1/dm-requests", status: 200, body: { requests: REQUESTS } },
    ],
    simulateWsFlow: true,
    readyOverrides: { dm_channels: DM_CHANNELS },
  });
}

async function signIn(page: Page): Promise<void> {
  await navigateToMainPageReady(page);
  await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("general");
}

interface IpcCall {
  readonly cmd: string;
  readonly args?: { clientConfig?: { url?: string } };
}

async function ipcLog(page: Page): Promise<IpcCall[]> {
  return page.evaluate(() => (window as unknown as { __invokeLog: IpcCall[] }).__invokeLog);
}

const httpUrls = (calls: readonly IpcCall[]): string[] =>
  calls.filter((c) => c.cmd === "plugin:http|fetch").map((c) => c.args?.clientConfig?.url ?? "");

const inboxReads = async (page: Page): Promise<number> =>
  httpUrls(await ipcLog(page)).filter((u) => u.includes("/api/v1/dm-requests")).length;

/** Go to DM mode, where "Message requests" and its count sit at the top. */
async function toDmMode(page: Page): Promise<void> {
  await openDmRow(page);
  // Opening a DM closes Command Deck's Direct panel; the requests row lives in it.
  await openHome(page);
  await expectDmMode(page);
}

const view = (page: Page) => page.getByRole("region", { name: "Message Requests" });
const entry = (page: Page) => page.locator("[data-testid='dm-requests-entry']");

// Under Command Deck (`deck`) the inbox is the Direct panel's Requests tab: the same Inbox
// code, compact, so its Ignore reads "Decline" and it has no intro text.
const panelInbox = (page: Page) => page.getByTestId("deck-direct-requests");
const inbox = (page: Page, deck: boolean) => (deck ? panelInbox(page) : view(page));
const waitingEntry = (page: Page, deck: boolean) =>
  deck ? page.getByTestId("deck-direct-tab-requests") : entry(page);
const waitingName = (deck: boolean, n: number): string =>
  deck ? `Requests, ${n} waiting` : `Message requests, ${n} waiting`;
const ignoreWord = (deck: boolean): string => (deck ? "Decline" : "Ignore");
const ignoredWord = (deck: boolean): string => (deck ? "Declined" : "Ignored");

/** Show the entry that carries the pending count: the Direct panel, or DM mode. */
async function toRequestsEntry(page: Page, deck: boolean): Promise<void> {
  if (deck) await openHome(page);
  else await toDmMode(page);
}

/** Open the inbox: the panel's Requests tab, or the full page. */
async function openInbox(page: Page, deck: boolean): Promise<void> {
  await toRequestsEntry(page, deck);
  await waitingEntry(page, deck).click();
  if (deck) await expect(panelInbox(page)).toBeVisible();
}
const items = (page: Page) => page.locator("[data-testid='request-item']");

test.describe("Message Requests inbox", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(mockScript());
    await page.goto("/");
    await signIn(page);
  });

  test("open a request, read it as plain text, leave — nothing fetched, nothing accepted", async ({
    page,
    screenLayout,
  }) => {
    test.skip(
      screenLayout === "deck",
      "focus after leaving is Classic's channelBeforeDm path; Deck's Direct folder is covered by deck-direct",
    );
    // At desktop width the DM header lives behind Home; DM mode lists the
    // requests with their count (the header badge is covered at narrow width below).
    await toDmMode(page);
    await expect(entry(page)).toHaveAccessibleName("Message requests, 2 waiting");

    // Everything the stranger's content could make the app load, from here on.
    const before = (await ipcLog(page)).length;
    const browserLoads: string[] = [];
    const onRequest = (r: Request): void => {
      browserLoads.push(r.url());
    };
    page.on("request", onRequest);

    // Keyboard open: the heading takes focus inside the named region.
    await entry(page).focus();
    await page.keyboard.press("Enter");
    await expect(view(page)).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Message Requests" })).toBeFocused();
    await expect(entry(page)).toHaveAttribute("aria-current", "page");

    // Sender and text, as text.
    await expect(items(page)).toHaveCount(2);
    const first = items(page).nth(0);
    await expect(first.getByRole("heading", { level: 3 })).toHaveText("A Stranger");
    await expect(first.locator(".requests-username")).toHaveText("@stranger");
    await expect(first.locator(".requests-preview")).toHaveText(HOSTILE);
    const erased = items(page).nth(1);
    await expect(erased.getByRole("heading", { level: 3 })).toHaveText("Unknown user");
    await expect(erased.locator(".requests-preview")).toHaveText(
      "This message has no text to preview.",
    );
    await expect(
      view(page).locator("img, a, iframe, video, audio, picture, object, embed"),
    ).toHaveCount(0);
    expect(await findUnnamedControls(view(page))).toEqual([]);

    // Tab order: heading, Close, then the list, which scrolls by keyboard.
    // Both rings meet Q1.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Close Message Requests" })).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);
    await page.keyboard.press("Tab");
    await expect(page.locator("[data-testid='requests-list']")).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);
    await page.keyboard.press("End");

    // Leave: Escape takes the channelBeforeDm path back to #general.
    await page.keyboard.press("Escape");
    await expect(view(page)).toBeHidden();
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("general");
    await expect(page.locator("[data-testid='chat-area'] textarea")).toBeFocused();

    page.off("request", onRequest);
    const after = (await ipcLog(page)).slice(before);
    expect(after.filter((c) => c.cmd.startsWith("external_"))).toEqual([]);
    expect(after.filter((c) => c.cmd.startsWith("plugin:notification"))).toEqual([]);
    // Returning to #general reloads the shell's own data. Nothing goes out
    // for a request: no decision, no history of its channel, no file, no
    // sender profile, no stranger URL.
    const urls = httpUrls(after);
    expect(urls.length).toBeGreaterThan(0);
    expect(
      urls.filter((u) =>
        /dm-requests|\/channels\/20\d|\/files\/|\/users\/1\d\b|evil\.example|tracker\.example/.test(
          u,
        ),
      ),
    ).toEqual([]);
    expect(browserLoads.filter((u) => /evil\.example|tracker\.example|\/files\//.test(u))).toEqual(
      [],
    );
    // Still pending: leaving is not accepting.
    await openHome(page);
    await expect(entry(page)).toHaveAccessibleName("Message requests, 2 waiting");
  });

  test("live frames update the count, and a reconnect restores the server's inbox", async ({
    page,
    screenLayout,
  }) => {
    const deck = screenLayout === "deck";
    await toRequestsEntry(page, deck);
    await expect(waitingEntry(page, deck)).toHaveAccessibleName(waitingName(deck, 2));
    const pending = {
      id: 9,
      state: "pending",
      channel_id: 209,
      sender: { id: 19, username: "newcomer", display_name: "", avatar: "" },
      preview: { message_id: 909, content: "hello?", timestamp: "2026-09-06T08:00:00Z" },
      created_at: "2026-09-06T08:00:00Z",
      decided_at: null,
    };
    await emitWsMessage(page, { type: "dm_request", payload: pending });
    await expect(waitingEntry(page, deck)).toHaveAccessibleName(waitingName(deck, 3));

    await waitingEntry(page, deck).click();
    await expect(items(page)).toHaveCount(3);
    await expect(items(page).first().getByRole("heading", { level: 3 })).toHaveText("newcomer");

    // Decided on another device: it leaves the open inbox.
    await emitWsMessage(page, {
      type: "dm_request",
      payload: { ...pending, state: "ignored", preview: null, decided_at: "2026-09-06T08:01:00Z" },
    });
    await expect(items(page)).toHaveCount(2);

    // Re-add it, then drop the connection: the view says it may be stale, and
    // the reconnect's snapshot (which never had #9) is the truth again.
    await emitWsMessage(page, { type: "dm_request", payload: pending });
    await expect(items(page)).toHaveCount(3);
    const reads = await inboxReads(page);
    await emitWsEvent(page, "ws-state", "closed");
    await expect(page.locator("[data-testid='requests-status']")).toHaveText(
      "Reconnecting. This list may be out of date.",
    );
    await expect.poll(() => inboxReads(page), { timeout: 15_000 }).toBeGreaterThan(reads);
    await expect(items(page)).toHaveCount(2);
    await expect(page.locator("[data-testid='requests-status']")).toHaveText("");
    // The reconnect keeps the view open, with its return channel.
    await expect(inbox(page, deck)).toBeVisible();
    if (deck) {
      // The panel closes with Escape and the channel is still there.
      await page.keyboard.press("Escape");
      await expect(panelInbox(page)).toBeHidden();
    } else {
      await page.locator("[data-testid='feature-view-close']").click();
    }
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("general");
  });

  test("text contrast meets Q1 in every built-in theme and High contrast", async ({
    page,
    screenLayout,
  }) => {
    const deck = screenLayout === "deck";
    const themes = ["neon-glow", "dark", "midnight", "gunmetal", "light"] as const;
    for (const theme of themes) {
      for (const highContrast of [false, true]) {
        await setAppearance(page, { theme, highContrast });
        await signIn(page);
        await openInbox(page, deck);
        await expect(items(page)).toHaveCount(2);
        for (const sel of [
          ...(deck ? [] : [".requests-intro"]),
          ".requests-sender",
          ".requests-username",
          ".requests-time",
          ".requests-preview",
          ".requests-preview-empty",
        ]) {
          const { ratio, fg, bg } = await textContrast(inbox(page, deck).locator(sel).first());
          expect(
            ratio,
            `${theme}${highContrast ? "+HC" : ""} ${sel}: ${fg} on ${bg}`,
          ).toBeGreaterThanOrEqual(Q1.text);
        }
      }
    }
  });
});

test.describe("DM header badge at narrow width", () => {
  // The embedded DM header shows where the server rail does not: at 800px or
  // less (a desktop window at 200 % zoom), inside the sidebar drawer.
  test.use({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 1 });

  test("the DM header badge counts requests apart from unread (Q2)", async ({
    page,
    screenLayout,
  }) => {
    test.skip(
      screenLayout === "deck",
      "Classic's embedded DM header in the drawer; Deck's requests entry is covered by deck-direct",
    );
    await page.addInitScript(mockScript());
    await page.goto("/");
    await signIn(page);
    await expect(page.locator("[data-testid='sidebar-drawer-backdrop']")).toBeAttached();
    await page.locator("[data-testid='sidebar-toggle']").click();

    const badge = page.locator("[data-testid='dm-requests-badge']");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText("22 pending message requests");
    await expect(page.locator(".dm-header-unread-badge")).toBeHidden();
  });
});

test.describe("inbox at the minimum window with 20px Large font", () => {
  test.use({ viewport: { width: 940, height: 500 } });

  test("keeps every request reachable, wrapped and still", async ({
    page,
    screenLayout,
  }, testInfo) => {
    const deck = screenLayout === "deck";
    await page.addInitScript(() => {
      localStorage.setItem("owncord:settings:fontSize", "20");
      localStorage.setItem("owncord:settings:largeFont", "true");
      localStorage.setItem("owncord:settings:reducedMotion", "true");
    });
    await page.addInitScript(mockScript());
    await page.goto("/");
    await signIn(page);
    await openInbox(page, deck);
    await expect(items(page)).toHaveCount(2);

    const list = page.locator("[data-testid='requests-list']");
    for (const i of [0, 1]) {
      const row = items(page).nth(i);
      await row.scrollIntoViewIfNeeded();
      await expect(row.locator(".requests-preview")).toBeInViewport();
      expect(await row.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
    }
    expect(await list.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
    // B9-6: every decision stays reachable and at least 24x24 (Q1, 2.5.8).
    for (const i of [0, 1]) {
      for (const button of await items(page).nth(i).getByRole("button").all()) {
        await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport({ ratio: 1 });
        const box = (await button.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
      }
    }
    if (!deck) await expect(page.locator("[data-testid='feature-view-close']")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    // Nothing in the inbox animates.
    expect(await inbox(page, deck).evaluate((n) => n.getAnimations({ subtree: true }).length)).toBe(
      0,
    );
    await testInfo.attach("message-requests-940x500-20px.png", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    // The Block confirm fits too, with its buttons whole, and does not animate.
    await items(page).nth(0).getByRole("button", { name: "Block…" }).click();
    const dialog = page.getByRole("dialog", { name: "Block A Stranger?" });
    for (const button of await dialog.getByRole("button").all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await testInfo.attach("message-requests-block-dialog-940x500-20px.png", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });
});

test.describe("Message Request decisions", () => {
  const outcome = (page: Page) => page.locator("[data-testid='requests-outcome']");

  test("decide by keyboard: named, ringed controls; the confirm holds focus and Escape cancels only it", async ({
    page,
    screenLayout,
  }) => {
    const deck = screenLayout === "deck";
    await page.addInitScript(
      mockScript([decided(1, "delete", "deleted"), decided(2, "ignore", "ignored")]),
    );
    await page.goto("/");
    await signIn(page);
    await openInbox(page, deck);
    await expect(items(page)).toHaveCount(2);
    expect(await findUnnamedControls(inbox(page, deck))).toEqual([]);
    const before = (await ipcLog(page)).length;

    // From the list, Tab walks the first request's four decisions in order.
    await page.locator("[data-testid='requests-list']").focus();
    const first = items(page).nth(0);
    await expect(first.getByRole("group", { name: "Request from A Stranger" })).toBeVisible();
    for (const name of ["Accept", ignoreWord(deck), "Delete…", "Block…"]) {
      await page.keyboard.press("Tab");
      await expect(first.getByRole("button", { name })).toBeFocused();
      expect((await focusIndicator(page)).problems).toEqual([]);
    }

    // Delete the erased sender's request: Cancel first, focus stays inside,
    // Escape closes the dialog (not the inbox) and returns to its opener.
    const del = items(page).nth(1).getByRole("button", { name: "Delete…" });
    await del.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Delete this request?" });
    await expect(dialog).toContainText("Unknown user is not told.");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Delete request" })).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(inbox(page, deck)).toBeVisible();
    await expect(del).toBeFocused();

    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(items(page)).toHaveCount(1);
    await expect(outcome(page)).toHaveText("Deleted Unknown user's request.");
    // Removal moves focus to the next request's row: here, the one before it.
    await expect(first).toBeFocused();
    expect((await focusIndicator(page)).problems).toEqual([]);

    // Ignore (Decline) the last one with Space.
    await first.getByRole("button", { name: ignoreWord(deck) }).focus();
    await page.keyboard.press(" ");
    await expect(items(page)).toHaveCount(0);
    // Focus falls back to the heading; the panel has none, so its pane keeps it.
    await expect(
      deck ? panelInbox(page) : page.getByRole("heading", { level: 2, name: "Message Requests" }),
    ).toBeFocused();
    await expect(page.locator("[data-testid='requests-status']")).toHaveText(
      "No pending message requests.",
    );
    await expect(outcome(page)).toHaveText(`${ignoredWord(deck)} A Stranger's request.`);

    // Exactly the two decisions went out, and nothing on the strangers' behalf.
    const urls = httpUrls((await ipcLog(page)).slice(before));
    expect(urls.filter((u) => u.includes("/dm-requests/"))).toEqual([
      expect.stringMatching(/\/dm-requests\/1\/delete$/),
      expect.stringMatching(/\/dm-requests\/2\/ignore$/),
    ]);
    expect(urls.filter((u) => /\/channels\/20\d|evil\.example|tracker\.example/.test(u))).toEqual(
      [],
    );
  });

  test("decision controls, the confirm and a failure meet Q1 contrast in every theme and custom accent", async ({
    page,
    screenLayout,
  }) => {
    const deck = screenLayout === "deck";
    // Ten sign-in and theme cycles: ~22s on an idle machine, past 30s on a loaded CI worker.
    test.setTimeout(90_000);
    const failing: Route = {
      pattern: "/api/v1/dm-requests/2/block",
      method: "POST",
      status: 500,
      body: { error: "INTERNAL", message: "boom" },
    };
    await page.addInitScript(mockScript([failing]));
    await page.goto("/");
    await signIn(page);
    for (const theme of ["neon-glow", "dark", "midnight", "gunmetal", "light"] as const) {
      for (const highContrast of [false, true]) {
        const label = `${theme}${highContrast ? "+HC" : ""}`;
        await setAppearance(page, { theme, highContrast });
        await signIn(page);
        await openInbox(page, deck);
        await expect(items(page)).toHaveCount(2);
        const first = items(page).nth(0);
        await first.getByRole("button", { name: "Block…" }).click();
        const dialog = page.getByRole("dialog", { name: "Block A Stranger?" });
        for (const target of [
          dialog.locator("h3"),
          dialog.locator(".modal-danger-text"),
          dialog.getByRole("button", { name: "Cancel" }),
          dialog.getByRole("button", { name: "Block" }),
        ]) {
          const { ratio, fg, bg } = await textContrast(target);
          expect(ratio, `${label} dialog: ${fg} on ${bg}`).toBeGreaterThanOrEqual(Q1.text);
        }
        await dialog.getByRole("button", { name: "Block" }).click();
        const error = first.locator("[data-testid='request-error']");
        await expect(error).toBeVisible();
        await expect(outcome(page)).toHaveText(await error.innerText());
        // A failed decision leaves the request in place, retryable.
        await expect(first.getByRole("button", { name: "Block…" })).toHaveAttribute(
          "aria-disabled",
          "false",
        );
        for (const target of [
          error,
          outcome(page),
          ...(deck ? [] : [page.locator(".requests-intro").nth(1)]),
          ...["Accept", ignoreWord(deck), "Delete…", "Block…"].map((name) =>
            first.getByRole("button", { name }),
          ),
        ]) {
          const { ratio, fg, bg } = await textContrast(target);
          expect(ratio, `${label}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(Q1.text);
        }
      }
    }

    // Q8: a low-contrast custom accent keeps Accept's text and focus ring readable.
    for (const accent of ["#ffe600", "#1a1a40"]) {
      await setAppearance(page, { theme: "dark", highContrast: false, accent });
      await signIn(page);
      await openInbox(page, deck);
      const accept = items(page).nth(0).getByRole("button", { name: "Accept" });
      const { ratio, fg, bg } = await textContrast(accept);
      expect(ratio, `accent ${accent}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(Q1.text);
      await page.locator("[data-testid='requests-list']").focus();
      await page.keyboard.press("Tab");
      await expect(accept).toBeFocused();
      expect((await focusIndicator(page)).problems, `accent ${accent}`).toEqual([]);
    }
  });
});
