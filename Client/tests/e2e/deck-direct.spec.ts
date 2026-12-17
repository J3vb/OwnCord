/**
 * Command Deck's DMs: in a wide window they live in the Direct panel the status
 * bar's Direct button opens, and the tree has no Direct folder; folded into the
 * drawer, the folder sits at the bottom of the tree. Opening a DM keeps the
 * channel list, and a click on a channel that is not a DM ends DM mode, so the
 * member column comes back and the joined call opens.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { emitWsMessage, joinVoiceChannelByName } from "./helpers";
import { sentFrames } from "./support/invokeLog";
import {
  CREW,
  MIRA,
  TESS,
  dmPopup,
  mainTextarea,
  openInMainChat,
  openPopupFromPanel,
  popupTextarea,
  startDirectScene,
} from "./support/deckDirectScene";

const head = (page: Page) => page.locator(".server-tree-direct-head");
const dm = (page: Page, id: number) =>
  page.locator(`[data-testid=dm-entry][data-channel-id="${id}"]`);
const memberList = (page: Page) => page.getByTestId("member-list");
const dockButton = (page: Page) => page.getByTestId("deck-direct-dock");
const panel = (page: Page) => page.getByTestId("deck-direct-panel");

test.describe("Command Deck Direct dock and folder", () => {
  test("at 1280 px the tree has no Direct folder and the status bar's Direct button opens every DM", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    await expect(page.getByTestId("server-tabs")).toBeVisible();
    await expect(dockButton(page)).toBeVisible();
    await expect(head(page)).toHaveCount(0);
    await expect(page.locator(".sidebar-dm-section")).toHaveCount(0);
    // The top bar's Direct button is for the folded drawer only.
    await expect(page.getByTestId("deck-direct")).toHaveCount(0);
    await expect(dockButton(page).locator(".deck-direct-badge")).toHaveText("6");
    await expect(dockButton(page)).toHaveAccessibleName(
      "Direct messages, 5 unread, 1 message request waiting",
    );
    await dockButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(dockButton(page)).toHaveAttribute("aria-expanded", "true");
    // A pointer open leaves the focus alone (no on-screen keyboard on a touch screen).
    await expect(page.getByTestId("dm-folder-search")).not.toBeFocused();
    // People and Message requests are tabs in the panel, not rows.
    await expect(page.getByTestId("dm-people-entry")).toHaveCount(0);
    await expect(page.getByTestId("dm-requests-entry")).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveText(["Chats", "People", "Requests1"]);
    await expect(page.getByTestId("deck-direct-tab-requests")).toHaveAccessibleName(
      "Requests, 1 waiting",
    );
    await expect(page.locator("[data-testid=dm-entry]")).toHaveCount(10);
    // The panel sits above the status bar, at its right end, inside the window.
    const box = (await panel(page).boundingBox())!;
    const bar = (await page.getByTestId("deck-status-bar").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
  });

  test("Chats rows carry the conversation's picture with the presence dot on it", async ({
    page,
  }) => {
    await startDirectScene(page);
    await dockButton(page).click();
    const rows = page.locator("[data-testid=dm-entry]");
    await expect(rows).toHaveCount(10);
    for (const row of await rows.all()) {
      await expect(row.locator(".dm-avatar")).toHaveCount(1);
      const box = (await row.locator(".dm-avatar").boundingBox())!;
      expect(box.width).toBe(32);
      expect(box.height).toBe(32);
    }
    await expect(dm(page, MIRA).locator(".dm-avatar .dm-status")).toHaveCount(1);
    await expect(dm(page, MIRA).locator(".dm-section-status")).toHaveCount(0);
    // A group keeps its stack of faces, without a dot.
    await expect(dm(page, CREW).locator(".dm-avatar-stack")).toHaveCount(1);
    await expect(dm(page, CREW).locator(".dm-status")).toHaveCount(0);
  });

  test("People tab lists who is online and its Message button opens the DM", async ({ page }) => {
    await startDirectScene(page);
    await dockButton(page).click();
    await page.getByTestId("deck-direct-tab-people").click();
    await expect(page.getByTestId("deck-direct-people")).toBeVisible();
    await expect(page.getByTestId("direct-people-chip-online")).toHaveText("Online2");
    await expect(page.getByTestId("direct-people-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("direct-person-2").locator(".mi-status")).toHaveCount(1);
    await page.getByTestId("direct-people-search").fill("mar");
    await expect(page.getByTestId("direct-people-list").locator("li")).toHaveCount(1);
    // Rin has a DM already (the scene's 209): Message opens it and the panel steps aside.
    await page.getByTestId("direct-people-search").fill("rin");
    await page.getByTestId("direct-person-message-2").click();
    await expect(panel(page)).toBeHidden();
  });

  test("Requests tab shows the pending request and Accept decides it", async ({ page }) => {
    await startDirectScene(page, {
      routes: [
        {
          pattern: "/api/v1/dm-requests/2/accept",
          method: "POST",
          status: 200,
          body: { id: 2, state: "accepted", decided_at: "2026-09-06T08:00:00Z" },
        },
      ],
    });
    await dockButton(page).click();
    await page.getByTestId("deck-direct-tab-requests").click();
    const item = page.getByTestId("request-item");
    await expect(item).toHaveCount(1);
    await expect(item.getByRole("heading", { level: 3 })).toHaveText("A Stranger");
    await expect(item.getByTestId("request-avatar")).toHaveText("A");
    await expect(item.getByRole("button")).toHaveText(["Accept", "Decline", "Delete…", "Block…"]);
    await item.getByTestId("request-accept").click();
    await expect(item).toHaveCount(0);
    await expect(page.getByTestId("deck-direct-tab-requests-badge")).toBeHidden();
    await expect(dockButton(page).locator(".deck-direct-badge")).toHaveText("5");
  });

  test("the panel remembers its tab, and Direct opens the shown tab's search from the keyboard", async ({
    page,
  }) => {
    await startDirectScene(page, { developerMode: false });
    await dockButton(page).click();
    await page.getByTestId("deck-direct-tab-people").click();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect(dockButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("deck-direct-tab-people")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("direct-people-search")).toBeFocused();
    // Arrow keys move along the tabs.
    await page.getByTestId("deck-direct-tab-people").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("deck-direct-tab-chats")).toBeFocused();
    await expect(page.getByTestId("dm-folder-search")).toBeVisible();
  });

  test("opening a DM closes the panel and keeps the channel list, and a channel click brings the member column back", async ({
    page,
  }) => {
    await startDirectScene(page, { developerMode: false });
    await expect(memberList(page)).toBeVisible();
    // A pick opens the popup chat; from there the DM moves to the main chat.
    await openInMainChat(page, MIRA);
    await expect(panel(page)).toBeHidden();
    // No channel is active, and the tree still shows them.
    await expect(page.getByTestId("channel-3")).toBeVisible();
    await expect(
      page.locator(".channel-item[aria-current=page]:not([data-testid=dm-entry])"),
    ).toHaveCount(0);
    await expect(memberList(page)).toBeHidden();
    await dockButton(page).click();
    await expect(dm(page, MIRA)).toHaveClass(/active/);
    await page.keyboard.press("Escape");

    await page.getByTestId("channel-3").click();
    await expect(memberList(page)).toBeVisible();
    await expect(page.getByTestId("channel-3")).toHaveAttribute("aria-current", "page");
  });

  test("Escape closes the panel with the focus back on its button, and a click away closes it", async ({
    page,
  }) => {
    await startDirectScene(page, { developerMode: false });
    await dockButton(page).click();
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect(dockButton(page)).toBeFocused();
    // From the keyboard the focus lands in the search box, and never drops to the page.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("dm-folder-search")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(panel(page)).toBeHidden();
    // The opened DM's popup chat takes the focus into its message box.
    await expect(popupTextarea(page)).toBeFocused();
    await dockButton(page).click();
    await expect(panel(page)).toBeVisible();
    await page.getByTestId("channel-3").click();
    await expect(panel(page)).toBeHidden();
  });

  test("a row's menu opens over the panel and leaves it open", async ({ page }) => {
    await startDirectScene(page);
    await dockButton(page).click();
    await dm(page, MIRA).click({ button: "right" });
    await expect(page.locator(".context-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".context-menu")).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
  });

  test("the joined voice channel opens its call while a DM is open", async ({ page }) => {
    await startDirectScene(page, { developerMode: false });
    await openInMainChat(page, MIRA);
    await expect(memberList(page)).toBeHidden();
    // A first click joins without leaving the DM.
    await joinVoiceChannelByName(page, "Lounge");
    await expect(memberList(page)).toBeHidden();
    await page.evaluate(() =>
      (
        window as unknown as { __owncord: { setVoiceStatus(s: string): void } }
      ).__owncord.setVoiceStatus("connected"),
    );
    // A click on the joined channel opens the call, which is a non-DM channel.
    await page.locator(".channel-item.voice", { hasText: "Lounge" }).click();
    await expect(page.getByTestId("video-grid")).toBeVisible();
  });

  test("narrowing the window puts the Direct folder back in the tree, and widening takes it out", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    await dockButton(page).click();
    await expect(panel(page)).toBeVisible();
    await page.setViewportSize({ width: 780, height: 600 });
    await expect(dockButton(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId("deck-direct")).toBeVisible();
    await expect(head(page)).toHaveCount(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(dockButton(page)).toBeVisible();
    await expect(head(page)).toHaveCount(0);
  });

  test("a picked DM gets a chat tab left of the Direct button and opens in the popup chat above it, and x closes the tab", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    const tabs = page.getByTestId("deck-dm-tabs");
    const tab = page.getByTestId("deck-dm-tab");
    await expect(tab).toHaveCount(0);
    await openPopupFromPanel(page, MIRA);
    await expect(tab).toHaveCount(1);
    await expect(tab.first()).toContainText("Mira");
    await expect(tab.first()).toHaveAttribute("aria-expanded", "true");
    // The main chat stays where it was.
    await expect(tab.first()).not.toHaveAttribute("aria-current", "page");
    // The tab sits in the status bar, left of the Direct button, on one line.
    const tabBox = (await tab.first().boundingBox())!;
    const buttonBox = (await dockButton(page).boundingBox())!;
    expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(buttonBox.x);
    expect(Math.round(tabBox.width)).toBeLessThanOrEqual(200);
    // The popup is 380 x 470, above the status bar, inside the window.
    const box = (await dmPopup(page).boundingBox())!;
    const bar = (await page.getByTestId("deck-status-bar").boundingBox())!;
    expect(Math.round(box.width)).toBe(380);
    expect(Math.round(box.height)).toBe(470);
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    // A profile picture keeps the avatar's size in the tab and the popup header
    // (here a 128px picture put in place of the letter, as the avatar swap does).
    await page.evaluate(() => {
      for (const circle of document.querySelectorAll<HTMLElement>(
        ".deck-dm-tab .dm-avatar, .deck-dm-popup-avatar .dm-avatar",
      )) {
        const img = document.createElement("img");
        img.width = 128;
        img.height = 128;
        img.style.width = "100%";
        img.style.height = "100%";
        circle.prepend(img);
      }
    });
    const tabAvatar = (await tab.first().locator(".dm-avatar").boundingBox())!;
    const headAvatar = (await dmPopup(page)
      .locator(".deck-dm-popup-avatar .dm-avatar")
      .boundingBox())!;
    expect(Math.round(tabAvatar.width)).toBe(26);
    expect(Math.round(tabAvatar.height)).toBe(26);
    expect(Math.round(headAvatar.width)).toBe(24);
    expect(Math.round(headAvatar.height)).toBe(24);
    // The panel marks a conversation that has a tab.
    await dockButton(page).click();
    await expect(dm(page, MIRA)).toHaveClass(/has-tab/);
    await dm(page, TESS).click();
    await expect(tab).toHaveCount(2);
    await expect(tab.first()).toContainText("Tess");
    // One popup at a time: Tess's chat took Mira's place.
    await expect(dmPopup(page)).toHaveCount(1);
    await expect(dmPopup(page)).toHaveAttribute("data-channel-id", String(TESS));
    await tab.nth(1).click();
    await expect(dmPopup(page)).toHaveAttribute("data-channel-id", String(MIRA));
    await expect(tab.nth(1)).toHaveAttribute("aria-expanded", "true");
    await tabs.getByRole("button", { name: "Close the Tess tab" }).click();
    await expect(tab).toHaveCount(1);
    await expect(tab.first()).toContainText("Mira");
  });

  test("the popup chat keeps a typed draft through a click away, Escape and the tab", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    const tab = page.getByTestId("deck-dm-tab");
    await openPopupFromPanel(page, MIRA);
    await expect(popupTextarea(page)).toBeFocused();
    await popupTextarea(page).fill("see you at eight");
    // A click on the page minimises it; the tab stays.
    await page.getByTestId("channel-3").click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(tab.first()).toHaveAttribute("aria-expanded", "false");
    await tab.first().click();
    await expect(dmPopup(page)).toBeVisible();
    await expect(popupTextarea(page)).toHaveValue("see you at eight");
    // Escape minimises it with the focus on its tab, and the tab of the open chat folds it too.
    await popupTextarea(page).press("Escape");
    await expect(dmPopup(page)).toBeHidden();
    await expect(tab.first()).toBeFocused();
    await tab.first().click();
    await expect(dmPopup(page)).toBeVisible();
    await page.getByTestId("deck-dm-popup-minimise").click();
    await expect(dmPopup(page)).toBeHidden();
    await tab.first().click();
    await expect(popupTextarea(page)).toHaveValue("see you at eight");
    // x closes the chat and its tab.
    await page.getByTestId("deck-dm-popup-close").click();
    await expect(tab).toHaveCount(0);
    await expect(dmPopup(page)).toHaveCount(0);
  });

  test("a live message read in the expanded popup chat sends one mark_read, and none once minimised", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    await openPopupFromPanel(page, MIRA);
    const marks = async (): Promise<unknown[]> =>
      (await sentFrames(page))
        .filter((f) => f.type === "mark_read" && f.payload?.channel_id === MIRA)
        .map((f) => f.payload?.message_id);
    const before = await marks();
    const arrive = (id: number, content: string) =>
      emitWsMessage(page, {
        type: "chat_message",
        payload: {
          id,
          channel_id: MIRA,
          user: { id: 11, username: "Mira", avatar: "" },
          content,
          timestamp: new Date().toISOString(),
          attachments: [],
          reply_to: null,
        },
      });
    await arrive(601, "are you there?");
    await expect(dmPopup(page).getByText("are you there?")).toBeVisible();
    await expect.poll(marks, { timeout: 5_000 }).toEqual([...before, 601]);
    // Trailing, not one per arrival: still one a second later.
    await page.waitForTimeout(1_500);
    expect(await marks()).toEqual([...before, 601]);
    // Minimised, it shows nothing, so a new message stays unread.
    await page.getByTestId("deck-dm-popup-minimise").click();
    await arrive(602, "hello?");
    await expect(page.getByTestId("deck-dm-tab").first()).toContainText("1");
    await page.waitForTimeout(1_500);
    expect(await marks()).toEqual([...before, 601]);
  });

  test("open in main chat hands the draft to the main chat, and its tab then focuses the main chat", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 1280, height: 800 } });
    const tab = page.getByTestId("deck-dm-tab");
    await openPopupFromPanel(page, MIRA);
    await popupTextarea(page).fill("moved over");
    await page.getByTestId("deck-dm-popup-main").click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(tab.first()).toHaveAttribute("aria-current", "page");
    await expect(mainTextarea(page)).toHaveValue("moved over");
    await expect(memberList(page)).toBeHidden();
    // The tab of the chat the main view shows opens no popup: it focuses the main chat.
    await page.getByTestId("deck-dm-popup-close").focus();
    await tab.first().click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(mainTextarea(page)).toBeFocused();
    // Away from it, the tab opens the popup again, where the main chat left the draft.
    await page.getByTestId("channel-3").click();
    await tab.first().click();
    await expect(dmPopup(page)).toBeVisible();
    await expect(popupTextarea(page)).toHaveValue("moved over");
  });

  test("at 780 px the Direct button counts unread DMs plus the request", async ({ page }) => {
    await startDirectScene(page, { viewport: { width: 780, height: 600 } });
    const button = page.getByTestId("deck-direct");
    await expect(button).toBeVisible();
    // The scene's unread DMs (3 in the group, 2 from Tess) plus its one request.
    await expect(button.locator(".deck-direct-badge")).toHaveText("6");
    await expect(button).toHaveAccessibleName(
      "Direct messages, 5 unread, 1 message request waiting",
    );
  });

  test("at 780 px, collapsed with no DM open, the folder lists the unread DMs under Message requests", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 780, height: 600 } });
    await expect(page.locator("#unified-sidebar")).toHaveAttribute("inert", "");
    await page.getByTestId("deck-direct").click();
    await expect(head(page)).toBeFocused();
    await head(page).click();
    await expect(head(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("[data-testid=dm-entry]")).toHaveCount(2);
    await expect(dm(page, CREW)).toBeVisible();
    await expect(dm(page, TESS)).toBeVisible();
    await expect(page.getByTestId("dm-people-entry")).toBeVisible();
    const requests = await page.getByTestId("dm-requests-entry").boundingBox();
    const crew = await dm(page, CREW).boundingBox();
    const tess = await dm(page, TESS).boundingBox();
    expect(requests).not.toBeNull();
    expect(crew!.y).toBeGreaterThan(requests!.y);
    expect(tess!.y).toBeGreaterThan(crew!.y);
    await head(page).click();
    await expect(page.locator("[data-testid=dm-entry]")).toHaveCount(10);
  });

  test("at 780 px the Direct button opens the drawer, focuses the header, and Escape returns", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 780, height: 600 } });
    const sidebar = page.locator("#unified-sidebar");
    // The drawer's controller loads a moment after the page: wait until it has
    // made the closed sidebar inert.
    await expect(sidebar).toHaveAttribute("inert", "");
    const button = page.getByTestId("deck-direct");
    await button.click();
    await expect(sidebar).toHaveClass(/drawer-open/);
    await expect(head(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sidebar).not.toHaveClass(/drawer-open/);
    await expect(button).toBeFocused();
  });

  test("at 780 px Enter on the focused Direct button opens the drawer and focuses the header", async ({
    page,
  }) => {
    await startDirectScene(page, { viewport: { width: 780, height: 600 } });
    const sidebar = page.locator("#unified-sidebar");
    await expect(sidebar).toHaveAttribute("inert", "");
    const button = page.getByTestId("deck-direct");
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(sidebar).toHaveClass(/drawer-open/);
    await expect(head(page)).toBeFocused();
  });
});
