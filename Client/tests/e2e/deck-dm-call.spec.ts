/**
 * Command Deck: calls inside the popup chat. The chat window under a DM's tab
 * carries the call: its Call button starts one without taking the main chat
 * along, a ring for that DM is answered in the window instead of on the banner,
 * and the tab shows the call (a bar and "In call · 04:12", "Calling…" or
 * "Incoming call…"). The voice join is the same mock as dm-calls.spec.ts: the
 * session parks in "securing", so no real LiveKit. A remote camera arrives
 * through the RemoteTracks hook (stream-mini-player.spec.ts's): the call's one
 * video grid shows above the popup's strip, and follows the call to the main
 * chat and back, with exactly one `<video>` on the track throughout.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  connectVoiceSession,
  emitWsMessage,
  parkLiveKitSocket,
  voiceJoinWithTokenHandlers,
} from "./helpers";
import { sentFrames, sentTo, waitForSent } from "./support/invokeLog";
import { MIRA, dmPopup, openPopupFromPanel, startDirectScene } from "./support/deckDirectScene";
import { requireDevGraph } from "./support/devGraph";
import {
  deliverRemoteStream,
  hookRemoteVideo,
  isPlaying,
  videosCarrying,
} from "./support/remoteVideo";

const MIRA_USER = 11;

const strip = (page: Page) => page.getByTestId("deck-dm-popup-callstrip");
const banner = (page: Page) => page.getByTestId("incoming-call-banner");
const mainPanel = (page: Page) => page.getByTestId("dm-call-panel");
const tab = (page: Page, id = MIRA) => page.locator(`.deck-dm-tab[data-channel-id="${id}"]`);
const mainChatName = (page: Page) => page.getByTestId("chat-header-name");

async function boot(page: Page): Promise<void> {
  await parkLiveKitSocket(page);
  await startDirectScene(page, { wsHandlers: voiceJoinWithTokenHandlers() });
}

/** Mira's ring reaches the app. */
async function miraRings(page: Page): Promise<void> {
  await emitWsMessage(page, {
    type: "call_incoming",
    payload: { channel_id: MIRA, from_user: MIRA_USER, username: "Mira" },
  });
}

/** Mira joins the call's voice room, as the server tells everyone in it. */
async function miraJoins(page: Page, camera = false): Promise<void> {
  await emitWsMessage(page, {
    type: "voice_state",
    payload: {
      user_id: MIRA_USER,
      channel_id: MIRA,
      username: "Mira",
      muted: false,
      deafened: false,
      speaking: false,
      camera,
      screenshare: false,
    },
  });
}

async function startCallFromPopup(page: Page): Promise<void> {
  await openPopupFromPanel(page, MIRA);
  await dmPopup(page).getByTestId("deck-dm-popup-call").click();
  await connectVoiceSession(page);
}

test.describe("Command Deck calls in the popup chat", () => {
  test("a ring for the popup's DM is answered in the window: no banner, the tab says so, and Accept joins without moving the main chat", async ({
    page,
  }) => {
    await boot(page);
    await openPopupFromPanel(page, MIRA);
    const before = await mainChatName(page).textContent();

    await miraRings(page);
    await expect(strip(page).getByTestId("dcp-accept")).toBeVisible();
    await expect(strip(page).getByTestId("dcp-decline")).toBeVisible();
    await expect(strip(page)).toContainText("Mira is calling");
    await expect(banner(page)).toBeHidden();
    await expect(tab(page)).toHaveClass(/ringing/);
    await expect(tab(page)).toContainText("Incoming call…");
    // One Accept on the page: the main chat's own panel stays out of it.
    await expect(page.getByTestId("dcp-accept")).toHaveCount(1);
    await expect(mainPanel(page)).toBeHidden();

    await strip(page).getByTestId("dcp-accept").click();
    const join = await sentTo(page, "voice_join", MIRA);
    expect(join.payload).toMatchObject({ channel_id: MIRA });
    expect((await sentFrames(page)).some((f) => f.type === "call_decline")).toBe(false);
    await expect(dmPopup(page)).toBeVisible();
    await expect(mainChatName(page)).toHaveText(before ?? "");
    await expect(mainPanel(page)).toBeHidden();
    await expect(strip(page).getByTestId("dcp-leave")).toBeVisible();
    await expect(banner(page)).toBeHidden();
  });

  test("minimising the window mid-ring brings the banner back, and opening it again takes the ring", async ({
    page,
  }) => {
    await boot(page);
    await openPopupFromPanel(page, MIRA);
    await miraRings(page);
    await expect(banner(page)).toBeHidden();

    await dmPopup(page).getByTestId("deck-dm-popup-minimise").click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(banner(page)).toBeVisible();
    // The tab keeps showing the ring.
    await expect(tab(page)).toContainText("Incoming call…");

    await tab(page).getByTestId("deck-dm-tab").click();
    await expect(dmPopup(page)).toBeVisible();
    await expect(banner(page)).toBeHidden();
    await expect(strip(page).getByTestId("dcp-accept")).toBeVisible();

    await strip(page).getByTestId("dcp-decline").click();
    const decline = await sentTo(page, "call_decline", MIRA);
    expect(decline.payload).toEqual({ channel_id: MIRA });
    await expect(strip(page).getByTestId("dcp-accept")).toHaveCount(0);
    await expect(tab(page)).not.toHaveClass(/ringing/);
  });

  test("Call in the window's header joins then rings, shows the strip with Leave, and the tab goes from Calling… to In call with a time", async ({
    page,
  }) => {
    await boot(page);
    const before = await mainChatName(page).textContent();
    await startCallFromPopup(page);

    // Joining first, then ringing: the caller must be in the room.
    await sentTo(page, "voice_join", MIRA);
    const ring = await sentTo(page, "call_ring", MIRA);
    expect(ring.payload).toEqual({ channel_id: MIRA });
    const frames = await sentFrames(page);
    expect(frames.findIndex((f) => f.type === "voice_join")).toBeLessThan(
      frames.findIndex((f) => f.type === "call_ring"),
    );

    await expect(strip(page).getByTestId("dcp-leave")).toBeVisible();
    for (const id of ["dcp-mute", "dcp-deafen", "dcp-camera"]) {
      await expect(strip(page).getByTestId(id)).toBeVisible();
    }
    await expect(strip(page).getByTestId("dcp-collapse")).toHaveCount(0);
    await expect(tab(page)).toHaveClass(/calling/);
    await expect(tab(page)).toContainText("Calling…");
    // The main chat did not follow the call.
    await expect(mainChatName(page)).toHaveText(before ?? "");
    await expect(mainPanel(page)).toBeHidden();

    await miraJoins(page);
    await expect(tab(page)).toHaveClass(/in-call/);
    await expect(tab(page).locator(".deck-dm-tab-line")).toHaveText(/^In call · \d\d:\d\d$/);
    // The time moves on its own, in the same element.
    const timer = tab(page).locator("[data-call-timer]");
    const first = await timer.textContent();
    await expect.poll(async () => timer.textContent(), { timeout: 5_000 }).not.toBe(first);
  });

  test("minimising keeps the call going with its tab; Leave in the strip ends it and the tab goes back to normal", async ({
    page,
  }) => {
    await boot(page);
    await startCallFromPopup(page);
    await miraJoins(page);
    await expect(tab(page)).toHaveClass(/in-call/);

    await dmPopup(page).getByTestId("deck-dm-popup-minimise").click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(tab(page)).toHaveClass(/in-call/);
    await expect(tab(page)).toContainText("In call");

    await tab(page).getByTestId("deck-dm-tab").click();
    await expect(strip(page).getByTestId("dcp-leave")).toBeVisible();
    await strip(page).getByTestId("dcp-leave").click();
    await waitForSent(page, "voice_leave");
    await expect(tab(page)).not.toHaveClass(/in-call|calling/);
    await expect(tab(page).locator("[data-call-timer]")).toHaveCount(0);
    await expect(strip(page).getByTestId("dcp-leave")).toHaveCount(0);
    // Joined and left: the other person is still in the room, so it is a call to join.
    await expect(strip(page)).toHaveAttribute("data-state", "live");
  });
});

test.describe("Command Deck call video in the popup chat", { tag: "@dev-graph" }, () => {
  /** Boots with the remote-video hook in place, starts the call from the popup and has Mira join with her camera. */
  async function inVideoCall(page: Page): Promise<string> {
    let hooked = false;
    await parkLiveKitSocket(page);
    await startDirectScene(page, {
      wsHandlers: voiceJoinWithTokenHandlers(),
      afterLoad: async (p) => {
        hooked = await hookRemoteVideo(p);
      },
    });
    await requireDevGraph(page, hooked);
    await startCallFromPopup(page);
    await miraJoins(page, true);
    return deliverRemoteStream(page, MIRA_USER);
  }

  const popupVideo = (page: Page) => strip(page).getByTestId("dcp-video");

  /** Where every `<video>` on the track is, and that none is paused or detached. */
  async function attached(page: Page, track: string): Promise<string[]> {
    const videos = await videosCarrying(page, track);
    for (const v of videos) expect(v.connected).toBe(true);
    return videos.map((v) => v.inside);
  }

  test("a camera in the call shows above the strip with its controls under it, and the chat column keeps its chat", async ({
    page,
  }) => {
    const track = await inVideoCall(page);

    await expect(popupVideo(page).locator(".video-cell video")).toHaveCount(1);
    await expect.poll(() => attached(page, track)).toEqual(["deck-dm-popup-callstrip"]);
    // The video is above the strip's row, whose controls are all still there.
    const video = (await popupVideo(page).boundingBox())!;
    const controls = (await strip(page).getByTestId("dcp-leave").boundingBox())!;
    expect(video.y + video.height).toBeLessThanOrEqual(controls.y + 1);
    for (const id of ["dcp-mute", "dcp-deafen", "dcp-camera", "dcp-share", "dcp-leave"]) {
      await expect(strip(page).getByTestId(id)).toBeVisible();
    }
    // The popup's video never takes the main chat's column.
    await expect(page.getByTestId("messages-slot")).toBeVisible();
    await expect(page.getByTestId("video-grid-slot")).toBeVisible();
    await expect.poll(() => isPlaying(page, track)).toBe(true);
  });

  test("the popup's video follows its drag-resized box: a taller popup gets a taller video", async ({
    page,
  }) => {
    await inVideoCall(page);
    await expect(popupVideo(page).locator(".video-cell video")).toHaveCount(1);
    const before = (await popupVideo(page).boundingBox())!;

    const grip = page.getByTestId("deck-dm-popup-grip");
    await grip.focus();
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowUp");

    await expect
      .poll(async () => (await popupVideo(page).boundingBox())!.height)
      .toBeGreaterThan(before.height + 20);
    // The composer keeps its room.
    await expect(dmPopup(page).getByTestId("msg-textarea")).toBeVisible();
  });

  test("minimising hands the video back to the chat column, and opening the chat again takes it", async ({
    page,
  }) => {
    const track = await inVideoCall(page);
    await expect.poll(() => attached(page, track)).toEqual(["deck-dm-popup-callstrip"]);

    await dmPopup(page).getByTestId("deck-dm-popup-minimise").click();
    await expect(dmPopup(page)).toBeHidden();
    // One element still carries the track, in the chat column and not shown.
    await expect.poll(() => attached(page, track)).toEqual(["chat-area"]);
    await expect(page.getByTestId("video-grid-slot")).toBeHidden();
    await expect(tab(page)).toHaveClass(/in-call/);

    await tab(page).getByTestId("deck-dm-tab").click();
    await expect.poll(() => attached(page, track)).toEqual(["deck-dm-popup-callstrip"]);
    await expect.poll(() => isPlaying(page, track)).toBe(true);
  });

  test("Open in main chat moves the call's video to the main panel: exactly one video carries the track throughout", async ({
    page,
  }) => {
    const track = await inVideoCall(page);
    await expect.poll(() => attached(page, track)).toEqual(["deck-dm-popup-callstrip"]);

    await page.getByTestId("deck-dm-popup-main").click();
    await expect(dmPopup(page)).toBeHidden();
    await expect(mainChatName(page)).toHaveText("Mira");
    await expect(mainPanel(page).getByTestId("dcp-video").locator(".video-cell video")).toHaveCount(
      1,
    );
    await expect.poll(() => attached(page, track)).toEqual(["dm-call-panel"]);
    // The popup's strip has none left, and nothing else on the page does.
    await expect(page.locator("video")).toHaveCount(1);
    await expect.poll(() => isPlaying(page, track)).toBe(true);
  });

  test("closing the window while it holds the video gives it back to the chat column, still attached", async ({
    page,
  }) => {
    const track = await inVideoCall(page);
    await expect.poll(() => attached(page, track)).toEqual(["deck-dm-popup-callstrip"]);

    await dmPopup(page).getByTestId("deck-dm-popup-close").click();
    await expect(dmPopup(page)).toHaveCount(0);
    await expect.poll(() => attached(page, track)).toEqual(["chat-area"]);
  });

  test("the call ending removes the video and leaves the strip on its Join row", async ({
    page,
  }) => {
    await inVideoCall(page);
    await expect(popupVideo(page)).toBeVisible();
    await strip(page).getByTestId("dcp-leave").click();
    await waitForSent(page, "voice_leave");
    await expect(popupVideo(page)).toHaveCount(0);
    await expect(strip(page)).toHaveAttribute("data-state", "live");
  });
});
