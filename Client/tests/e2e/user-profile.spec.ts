/**
 * Mocked E2E: user profile surfaces (audit batch N11, gap #14).
 *
 *   - The member profile popup (`features/profiles/userProfilePopup.ts`, opened by
 *     clicking a row in the member list) — identity (nickname heading +
 *     @handle), role badge, status, the Message action that starts a DM, and
 *     the close paths (Escape / outside click).
 *   - The DM profile sidebar (`features/direct-messages/DmProfileSidebar.ts`, opened by
 *     clicking the DM chat header) — identity/status, the Note (kept on the
 *     server, per user), live status while open, and its close paths.
 *
 * Assertions are on the rendered UI or on the outgoing IPC traffic the app
 * actually issued (`window.__invokeLog`, populated by the Tauri mock), so a
 * stubbed handler or a broken render turns the test red.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  buildTauriMockScript,
  MOCK_PINNED_MESSAGES,
  emitWsMessage,
  navigateToMainPage,
  waitForWsReady,
  voiceJoinWithTokenHandlers,
  parkLiveKitSocket,
  connectVoiceSession,
  openDmRow,
  BASE_SESSION_ROUTES,
  dmChannel,
  thirdDmChannel,
} from "./helpers";
import { decodeBody, fetchCalls, sentFrames, sentTo, waitForFetch } from "./support/invokeLog";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SELF_ID = 1;
const OTHER_ID = 2;
const THIRD_ID = 3;
/** A member with no DM yet, so the popup's Message button has a fresh target. */
const NEW_ID = 4;

const OTHER_DM = 100;
const THIRD_DM = 101;
const NEW_DM = 200;

const READY_MEMBERS = [
  { id: SELF_ID, username: "testuser", avatar: "", status: "online", role: "admin" },
  // display_name exercises the popup's nickname heading + @handle (the DM
  // header renders through the same nickname, so the two must agree).
  {
    id: OTHER_ID,
    username: "otheruser",
    display_name: "Otto",
    avatar: "",
    status: "online",
    role: "member",
  },
  { id: THIRD_ID, username: "thirduser", avatar: "", status: "idle", role: "member" },
  { id: NEW_ID, username: "newuser", avatar: "", status: "online", role: "member" },
];

const DM_CHANNELS = [
  dmChannel(OTHER_DM, { id: OTHER_ID, username: "otheruser", display_name: "Otto" }),
  thirdDmChannel(THIRD_DM),
];

const CREATE_DM_RESPONSE = {
  channel_id: NEW_DM,
  recipient: { id: NEW_ID, username: "newuser", avatar: "", status: "online" },
  created: true,
};

/** The caller's private notes, kept on the server: none yet for either partner. */
const NOTE_ROUTES = [OTHER_ID, THIRD_ID].flatMap((id) => [
  {
    pattern: `/api/v1/users/me/notes/${id}`,
    method: "GET",
    status: 200,
    body: { user_id: id, note: "" },
  },
  {
    pattern: `/api/v1/users/me/notes/${id}`,
    method: "PUT",
    status: 200,
    body: { user_id: id, note: "Ping me about the deploy" },
  },
]);

async function mockSession(page: Page): Promise<void> {
  await page.addInitScript(
    buildTauriMockScript({
      httpRoutes: [
        ...BASE_SESSION_ROUTES,
        { pattern: "/pins", status: 200, body: MOCK_PINNED_MESSAGES },
        { pattern: "/api/v1/dms", method: "GET", status: 200, body: { dm_channels: DM_CHANNELS } },
        { pattern: "/api/v1/dms", method: "POST", status: 200, body: CREATE_DM_RESPONSE },
        ...NOTE_ROUTES,
      ],
      simulateWsFlow: true,
      // The profile popup's Call action joins the DM's voice channel and rings
      // (BUG-05); voiceJoinWithTokenHandlers answers voice_join with the self voice_state
      // so the widget and call panel come up, exactly as dm-calls.spec.ts does.
      wsHandlers: voiceJoinWithTokenHandlers(),
      readyOverrides: {
        members: READY_MEMBERS,
        dm_channels: DM_CHANNELS,
      },
    }),
  );
  await parkLiveKitSocket(page);
}

async function boot(page: Page): Promise<void> {
  await mockSession(page);
  await page.goto("/");
  await navigateToMainPage(page);
  await waitForWsReady(page);
}

const popup = (page: Page) => page.locator("[data-testid='user-profile-popup']");
const profileSidebar = (page: Page) => page.locator("[data-testid='dm-profile-sidebar']");

/** Open a DM from the channels-mode embedded DM list. */
async function openDm(page: Page, index = 0): Promise<void> {
  await openDmRow(page, index);
  await expect(page.locator("[data-testid='call-btn']")).toBeVisible({ timeout: 5_000 });
}

/** A 1:1 DM opens with its profile sidebar until the user closes it. */
async function expectDmProfileOpen(page: Page): Promise<void> {
  await expect(profileSidebar(page)).toBeVisible({ timeout: 5_000 });
}

/** Reopen the DM profile sidebar from the chat header after it was closed. */
async function openDmProfile(page: Page): Promise<void> {
  await expect(profileSidebar(page)).toHaveCount(0);
  await page.locator("[data-testid='ch-name-group']").click();
  await expectDmProfileOpen(page);
}

// ---------------------------------------------------------------------------
// User profile popup (member list)
// ---------------------------------------------------------------------------

test.describe("User profile popup — member list", () => {
  test.beforeEach(async ({ page }) => {
    await boot(page);
  });

  test("opens on a member click with the nickname, @handle, role, status and Message action", async ({
    page,
  }) => {
    await page.locator("[data-testid='member-2']").click();

    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toHaveAttribute("role", "dialog");
    // The nickname is the heading; the username stays as the @handle you type.
    await expect(popup(page).locator(".upp-username")).toHaveText("Otto");
    await expect(popup(page).locator(".upp-username-handle")).toHaveText("@otheruser");
    await expect(popup(page).locator(".upp-chip")).toHaveText(["member"]);
    await expect(popup(page).locator(".upp-status-line")).toContainText("Online");
    await expect(page.locator("[data-testid='upp-message-btn']")).toBeVisible();
  });

  test("Message starts a DM with that member and switches the chat to it", async ({ page }) => {
    await page.locator("[data-testid='member-4']").click();
    await expect(popup(page)).toBeVisible();

    await page.locator("[data-testid='upp-message-btn']").click();

    // The client asked the server for a DM with exactly this member...
    const create = await waitForFetch(
      page,
      (c) => c.method === "POST" && c.url.includes("/api/v1/dms"),
    );
    expect(JSON.parse(decodeBody(create) ?? "{}")).toEqual({ recipient_id: NEW_ID });

    // ...closed the popup, and switched the chat to the new conversation.
    await expect(popup(page)).toHaveCount(0);
    await expect(page.locator("[data-testid='dm-back-header']")).toBeVisible();
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("newuser");
  });

  test("the signed-in user's own row opens the popup without a Message action", async ({
    page,
  }) => {
    await page.locator("[data-testid='member-1']").click();

    await expect(popup(page)).toBeVisible();
    await expect(popup(page).locator(".upp-username")).toHaveText("testuser");
    await expect(page.locator("[data-testid='upp-message-btn']")).toHaveCount(0);
  });

  test("reflects a member's live status after a presence-only update", async ({ page }) => {
    // otheruser is online in the fixture; the presence flip is a presence-only
    // store change, so the row is patched in place. The popup must still read
    // the live store, not the row's render-time snapshot.
    await emitWsMessage(page, {
      type: "presence",
      payload: { user_id: OTHER_ID, status: "offline" },
    });

    await page.locator("[data-testid='member-2']").click();

    await expect(popup(page)).toBeVisible();
    await expect(popup(page).locator(".upp-status-line")).toContainText("Offline");
    await expect(popup(page).locator(".upp-status-dot")).toHaveAttribute("title", "Offline");
  });

  test("closes on Escape and on an outside click", async ({ page }) => {
    await page.locator("[data-testid='member-2']").click();
    await expect(popup(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popup(page)).toHaveCount(0);

    await page.locator("[data-testid='member-2']").click();
    await expect(popup(page)).toBeVisible();
    // A point on the full-screen overlay, clear of the anchored card.
    await page.mouse.click(5, 5);
    await expect(popup(page)).toHaveCount(0);
  });

  // BUG-05: the popup rendered a "Call" action only when `onCall` was passed,
  // and no caller ever passed it — `MemberList.ts` wired `onMessage` but not
  // `onCall`, so the Call button was dead. The popup's Call action now opens
  // the 1:1 DM with that member and starts a call in it, the same DM call path
  // the chat header uses (dm-calls.spec.ts).
  test("offers a Call action that opens the DM and rings it", async ({ page }) => {
    await page.locator("[data-testid='member-4']").click();
    await expect(popup(page)).toBeVisible();
    await expect(page.locator("[data-testid='upp-call-btn']")).toBeVisible();

    await page.locator("[data-testid='upp-call-btn']").click();

    // New member: the client first asks the server for the 1:1 DM...
    const create = await waitForFetch(
      page,
      (c) => c.method === "POST" && c.url.includes("/api/v1/dms"),
    );
    expect(JSON.parse(decodeBody(create) ?? "{}")).toEqual({ recipient_id: NEW_ID });

    // ...then joins that DM's voice channel and rings it. Joining is first:
    // the caller must actually be in the room before the ring is truthful.
    const join = await sentTo(page, "voice_join", NEW_DM);
    await connectVoiceSession(page);
    const ring = await sentTo(page, "call_ring", NEW_DM);
    expect(ring.payload).toEqual({ channel_id: NEW_DM });
    const frames = await sentFrames(page);
    expect(
      frames.findIndex((f) => f.type === join.type && f.payload?.channel_id === NEW_DM),
    ).toBeLessThan(
      frames.findIndex((f) => f.type === ring.type && f.payload?.channel_id === NEW_DM),
    );
    // The popup closed and the chat switched to the new conversation.
    await expect(popup(page)).toHaveCount(0);
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("newuser");
  });

  test("Call on a member you already have a DM with reuses it", async ({ page }) => {
    // otheruser already has a DM (channel 100) in the fixture.
    await page.locator("[data-testid='member-2']").click();
    await expect(popup(page)).toBeVisible();

    const createsBefore = (await fetchCalls(page)).filter((c) => c.method === "POST").length;
    await page.locator("[data-testid='upp-call-btn']").click();

    const join = await sentTo(page, "voice_join", OTHER_DM);
    await connectVoiceSession(page);
    const ring = await sentTo(page, "call_ring", OTHER_DM);
    expect(ring.payload).toEqual({ channel_id: OTHER_DM });
    expect(join.type).toBe("voice_join");
    // No new DM was created for an existing conversation.
    expect((await fetchCalls(page)).filter((c) => c.method === "POST").length).toBe(createsBefore);
    // The DM header renders the nickname, so the reused conversation opened.
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("Otto");
  });
});

// ---------------------------------------------------------------------------
// DM profile sidebar + Note
// ---------------------------------------------------------------------------

test.describe("DM profile sidebar", () => {
  test.beforeEach(async ({ page }) => {
    await boot(page);
    await openDm(page, 0);
  });

  test("a 1:1 DM opens a panel with the partner's nickname and status", async ({ page }) => {
    await expectDmProfileOpen(page);

    await expect(profileSidebar(page)).toHaveAttribute("role", "complementary");
    await expect(page.locator("[data-testid='dps-username']")).toHaveText("Otto");
    await expect(page.locator("[data-testid='dps-status']")).toContainText("Online");
    await expect(page.locator("[data-testid='dps-note']")).toBeVisible();
  });

  test("the Note is saved to the server under that partner, and the next partner has their own", async ({
    page,
  }) => {
    await expectDmProfileOpen(page);

    const note = page.locator("[data-testid='dps-note']");
    await expect(note).toHaveAttribute("placeholder", "Click to add a note");
    await note.fill("Ping me about the deploy");

    // Closing the panel saves the note for this partner only.
    await page.locator("[data-testid='dps-close']").click();
    await expect(profileSidebar(page)).toHaveCount(0);
    const save = await waitForFetch(
      page,
      (c) => c.method === "PUT" && c.url.includes(`/api/v1/users/me/notes/${OTHER_ID}`),
    );
    expect(JSON.parse(decodeBody(save) ?? "{}")).toEqual({ note: "Ping me about the deploy" });

    // A different DM partner must not inherit that note: theirs is read from
    // their own key and starts empty.
    await page.locator("[data-testid='dm-back-header']").click();
    await openDm(page, 1);
    await openDmProfile(page);
    await expect(page.locator("[data-testid='dps-username']")).toHaveText("thirduser");
    await waitForFetch(
      page,
      (c) => c.method === "GET" && c.url.includes(`/api/v1/users/me/notes/${THIRD_ID}`),
    );
    await expect(note).toHaveValue("");
  });

  test("the partner's status stays live while the panel is open", async ({ page }) => {
    await expectDmProfileOpen(page);
    await expect(page.locator("[data-testid='dps-status']")).toContainText("Online");

    await emitWsMessage(page, { type: "presence", payload: { user_id: OTHER_ID, status: "idle" } });

    await expect(page.locator("[data-testid='dps-status']")).toContainText("Idle");
  });

  test("closes on the close button and on Escape", async ({ page }) => {
    await expectDmProfileOpen(page);
    await page.locator("[data-testid='dps-close']").click();
    await expect(profileSidebar(page)).toHaveCount(0);

    await openDmProfile(page);
    await page.keyboard.press("Escape");
    await expect(profileSidebar(page)).toHaveCount(0);
  });
});

test.describe("DM profile sidebar — non-DM", () => {
  test("clicking the header in a text channel opens nothing", async ({ page }) => {
    await boot(page);
    // The default channel is a text channel: there is no single profile to show.
    await expect(page.locator("[data-testid='chat-header-name']")).toHaveText("general");

    await page.locator("[data-testid='ch-name-group']").click();

    await expect(profileSidebar(page)).toHaveCount(0);
  });
});
