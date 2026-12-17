/**
 * Mocked E2E: DM System — sidebar mode switching, messaging, and unread counts.
 *
 * Tests the full DM flow with a mocked Tauri environment:
 * opening/closing DMs, sidebar mode transitions, message display,
 * and background unread increments.
 */

import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  buildTauriMockScript,
  MOCK_PINNED_MESSAGES,
  submitLogin,
  waitForWsReady,
  openHome,
  openPeople,
  leaveDmMode,
  expectDirectReachable,
  dmRows,
  pickDmIntoMainChat,
  emitWsMessage,
  BASE_SESSION_ROUTES,
  dmChannel,
  thirdDmChannel,
} from "./helpers";

// ---------------------------------------------------------------------------
// DM mock data
// ---------------------------------------------------------------------------

const MOCK_DM_CHANNELS = [dmChannel(100), thirdDmChannel(101, { unread_count: 2 })];

// ---------------------------------------------------------------------------
// Custom mock session with DM support
// ---------------------------------------------------------------------------

async function mockTauriSessionWithDms(page: import("@playwright/test").Page): Promise<void> {
  const script = buildTauriMockScript({
    httpRoutes: [
      ...BASE_SESSION_ROUTES,
      { pattern: "/pins", status: 200, body: MOCK_PINNED_MESSAGES },
      {
        pattern: "/api/v1/dms",
        method: "POST",
        status: 200,
        body: { ...MOCK_DM_CHANNELS[0], created: false },
      },
      { pattern: "GET /api/v1/dms", status: 200, body: { dm_channels: MOCK_DM_CHANNELS } },
      { pattern: "DELETE /api/v1/dms/", status: 200, body: { success: true } },
    ],
    simulateWsFlow: true,
    echoChatSend: true,
    readyOverrides: {
      dm_channels: MOCK_DM_CHANNELS,
      members: [
        { id: 1, username: "testuser", avatar: "", status: "online", role: "admin" },
        { id: 2, username: "otheruser", avatar: "", status: "online", role: "member" },
        { id: 3, username: "thirduser", avatar: "", status: "idle", role: "member" },
      ],
    },
  });
  await page.addInitScript(script);
}

async function navigateToMainPageWithDms(page: import("@playwright/test").Page): Promise<void> {
  await submitLogin(page);
  const appLayout = page.locator("[data-testid='app-layout']");
  await expect(appLayout).toBeVisible({ timeout: 15_000 });
  await waitForWsReady(page);
  // At desktop width DMs live behind the server rail's Home button.
  await expectDirectReachable(page);
}

// ---------------------------------------------------------------------------
// Tests: DM Sidebar Mode
// ---------------------------------------------------------------------------

/** Open Home, click the first DM row and return it. */
async function openFirstDm(page: Page): Promise<Locator> {
  await openHome(page);
  const dmItem = dmRows(page).first();
  await expect(dmItem).toBeVisible({ timeout: 5_000 });
  await pickDmIntoMainChat(page, dmItem);
  return dmItem;
}

test.describe("DM System — Sidebar Mode", () => {
  test.beforeEach(async ({ page }) => {
    await mockTauriSessionWithDms(page);
    await page.goto("/");
    await navigateToMainPageWithDms(page);
  });

  test("Home in the server rail lists the DMs; the channel sidebar has no DM section", async ({
    page,
  }) => {
    await expect(page.locator(".sidebar-dm-section")).toBeHidden();
    await openHome(page);

    const dmItems = dmRows(page);
    await expect(async () => {
      const count = await dmItems.count();
      expect(count).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("opening a DM from Home marks it active in DM mode", async ({ page, screenLayout }) => {
    test.skip(
      screenLayout === "deck",
      "Classic's DM mode and its back header; covered by deck-direct",
    );
    const dmItem = await openFirstDm(page);
    await expect(dmItem).toHaveClass(/active/);

    // DM back header should appear (proves DM mode is active)
    const backHeader = page.locator("[data-testid='dm-back-header']");
    await expect(backHeader).toBeVisible({ timeout: 5_000 });
  });

  test("DM sidebar shows 'Back to Server' header", async ({ page, screenLayout }) => {
    test.skip(screenLayout === "deck", "Classic's DM mode back header; covered by deck-direct");
    await openFirstDm(page);

    const backHeader = page.locator("[data-testid='dm-back-header']");
    await expect(backHeader).toBeVisible({ timeout: 5_000 });

    // Verify the text contains "Back to"
    const backTitle = page.locator(".dm-back-title");
    await expect(backTitle).toContainText("Back to");
  });

  test("'Back to Server' returns to channel sidebar", async ({ page, screenLayout }) => {
    test.skip(screenLayout === "deck", "Classic's DM mode back header; covered by deck-direct");
    await openFirstDm(page);

    const backHeader = page.locator("[data-testid='dm-back-header']");
    await expect(backHeader).toBeVisible({ timeout: 5_000 });

    // Click "Back to Server"
    await backHeader.click();

    // Channel sidebar should be visible again (channel items appear)
    const channelItem = page.locator(".channel-item").filter({ visible: true }).first();
    await expect(channelItem).toBeVisible({ timeout: 5_000 });

    // Back header should be gone
    await expect(backHeader).not.toBeVisible();
  });
});

test.describe("DM System — People home", () => {
  test.beforeEach(async ({ page }) => {
    await mockTauriSessionWithDms(page);
    await page.goto("/");
    await navigateToMainPageWithDms(page);
  });

  test("Home replaces the channel on screen with People", async ({ page, screenLayout }) => {
    await expect(page.getByTestId("chat-area")).toBeVisible();
    await openPeople(page);

    if (screenLayout === "deck") {
      // Command Deck: People is the Direct panel's tab, and the channel stays on screen.
      await expect(page.getByTestId("deck-direct-people")).toBeVisible({ timeout: 5_000 });
      await expect(page.getByTestId("chat-area")).toBeVisible();
      await expect(page.getByTestId("direct-person-2")).toBeVisible();
      await expect(page.getByTestId("direct-person-3")).toBeVisible();
      await expect(page.getByTestId("direct-person-1")).toHaveCount(0);
      return;
    }
    const view = page.getByTestId("feature-view");
    await expect(view.getByRole("heading", { name: "People" })).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId("chat-area")).toBeHidden();
    await expect(page.getByTestId("people-row-2")).toBeVisible();
    await expect(page.getByTestId("people-row-3")).toBeVisible();
    await expect(page.getByTestId("people-row-1")).toHaveCount(0);
    // Command Deck's Direct panel closed on the way to People; open it again.
    await openHome(page);
    await expect(page.getByTestId("dm-people-entry")).toHaveAttribute("aria-current", "page");
  });

  test("Message on People opens that DM", async ({ page, screenLayout }) => {
    await openHome(page);
    if (screenLayout === "deck") {
      await page.getByTestId("deck-direct-tab-people").click();
      await page.getByTestId("direct-person-message-2").click();
      // The panel steps aside for the DM.
      await expect(page.getByTestId("deck-direct-panel")).toBeHidden({ timeout: 5_000 });
      await expect(page.getByTestId("chat-area")).toBeVisible();
      return;
    }
    await page.getByTestId("people-message-2").click();

    await expect(page.getByTestId("feature-view")).toBeHidden({ timeout: 5_000 });
    await expect(page.getByTestId("chat-area")).toBeVisible();
    await expect(dmRows(page).first()).toHaveClass(/active/);
  });

  test("Back to Server from People shows the channel again", async ({ page, screenLayout }) => {
    await openPeople(page);
    if (screenLayout === "deck") {
      // Command Deck has no People page to leave: closing the panel is the way back.
      await expect(page.getByTestId("deck-direct-people")).toBeVisible({ timeout: 5_000 });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("deck-direct-panel")).toBeHidden();
      await expect(page.getByTestId("chat-area")).toBeVisible();
      await expect(page.locator(".channel-item").filter({ visible: true }).first()).toBeVisible();
      return;
    }
    await expect(page.getByTestId("people-home")).toBeVisible({ timeout: 5_000 });
    await leaveDmMode(page);

    await expect(page.getByTestId("feature-view")).toBeHidden({ timeout: 5_000 });
    await expect(page.getByTestId("chat-area")).toBeVisible();
    await expect(page.locator(".channel-item").filter({ visible: true }).first()).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Tests: DM WS Events
// ---------------------------------------------------------------------------

test.describe("DM System — WS Events", () => {
  test.beforeEach(async ({ page }) => {
    await mockTauriSessionWithDms(page);
    await page.goto("/");
    await navigateToMainPageWithDms(page);
  });

  test("dm_channel_open adds DM to sidebar", async ({ page }) => {
    // Count existing DM items before the event
    await openHome(page);
    const dmItemsBefore = await dmRows(page).count();

    // Emit a dm_channel_open event for a new user
    await emitWsMessage(page, {
      type: "dm_channel_open",
      payload: {
        channel_id: 200,
        recipient: { id: 10, username: "newdmuser", avatar: "", status: "online" },
        last_message_id: null,
        last_message: "",
        last_message_at: "2026-03-15T14:00:00Z",
        unread_count: 0,
      },
    });

    // The DM item count should increase after the event
    await expect(async () => {
      const dmItemsAfter = await dmRows(page).count();
      expect(dmItemsAfter).toBeGreaterThan(dmItemsBefore);
    }).toPass({ timeout: 5_000 });
  });

  test("dm_channel_close removes DM from sidebar", async ({ page }) => {
    // Count existing DM items before the event
    await openHome(page);
    const dmItemsBefore = await dmRows(page).count();

    // Emit a dm_channel_close event
    await emitWsMessage(page, {
      type: "dm_channel_close",
      payload: {
        channel_id: 100,
      },
    });

    // Verify the DM was removed by checking the DOM count decreased
    await expect(async () => {
      const dmItemsAfter = await dmRows(page).count();
      expect(dmItemsAfter).toBeLessThan(dmItemsBefore);
    }).toPass({ timeout: 5_000 });
  });

  test("incoming chat_message in DM updates unread count", async ({ page, screenLayout }) => {
    test.skip(
      screenLayout === "deck",
      "Classic's Home badge on the server rail; Deck's unread DMs are covered by deck-direct",
    );
    const homeBadge = page.getByTestId("server-rail-home-badge");
    const before = (await homeBadge.isVisible()) ? Number(await homeBadge.textContent()) : 0;
    // Send a message to a DM channel that is not active
    await emitWsMessage(page, {
      type: "chat_message",
      payload: {
        id: 999,
        channel_id: 101, // thirduser's DM channel
        user: { id: 3, username: "thirduser", avatar: "" },
        content: "New background message",
        timestamp: new Date().toISOString(),
        edited_at: null,
        attachments: [],
        reactions: [],
        reply_to: null,
        pinned: false,
        deleted: false,
      },
    });

    // The unread DM shows on the rail: a badge on Home and the DM's own icon under it.
    await expect(homeBadge).toHaveText(String(before + 1), { timeout: 5_000 });
    await expect(
      page.locator("[data-testid='server-rail-dm'][data-channel-id='101']"),
    ).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Tests: DM Message Display
// ---------------------------------------------------------------------------

test.describe("DM System — Message Display", () => {
  test.beforeEach(async ({ page }) => {
    await mockTauriSessionWithDms(page);
    await page.goto("/");
    await navigateToMainPageWithDms(page);
  });

  test("sending message in DM echoes back in chat", async ({ page }) => {
    await openFirstDm(page);

    // Wait for the message input to appear after switching to DM
    const input = page.locator("[data-testid='msg-textarea']");
    await expect(input).toBeVisible({ timeout: 5_000 });

    await input.fill("Hello from DM!");
    await input.press("Enter");

    // Wait for the echo (mock echoChatSend is enabled)
    const echoMsg = page.locator(".msg-text", { hasText: "Hello from DM!" });
    await expect(echoMsg).toBeVisible({ timeout: 5_000 });
  });

  test("receiving WS chat_message in active DM shows in chat", async ({ page }) => {
    await openFirstDm(page);

    // Wait for messages container to be ready
    const messagesContainer = page.locator(".messages-container");
    await expect(messagesContainer).toBeVisible({ timeout: 5_000 });

    // Emit a chat_message for this DM channel
    await emitWsMessage(page, {
      type: "chat_message",
      payload: {
        id: 1001,
        channel_id: 100, // otheruser's DM channel
        user: { id: 2, username: "otheruser", avatar: "" },
        content: "Hello from the other side!",
        timestamp: new Date().toISOString(),
        edited_at: null,
        attachments: [],
        reactions: [],
        reply_to: null,
        pinned: false,
        deleted: false,
      },
    });

    // Check the message appears in the messages container
    const messageText = page.locator(".msg-text", { hasText: "Hello from the other side!" });
    await expect(messageText).toBeVisible({ timeout: 5_000 });
  });
});
