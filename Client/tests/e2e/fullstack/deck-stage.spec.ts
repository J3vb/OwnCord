/**
 * The Command Deck call view's Stage over a real room, with the preview key
 * seeded: a watched camera goes on stage, and a watched screen share takes
 * the stage with its quality chip while the camera keeps decoding in the row.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectDecodedMedia, joinVoice } from "../support/media";
import { startShare, watchCamera } from "../support/fullstackCall";

test.use({ media: true, screenLayout: "deck", deckCallPreview: true });
test.setTimeout(180_000);

const BOB = 2;
/** Offset added to a user id to form their screenshare tile id. */
const BOB_SCREEN = BOB + 1_000_000;

const grid = (page: Page) => page.locator("[data-testid='video-grid']");
const tile = (page: Page, id: number) => grid(page).locator(`.video-cell[data-user-id='${id}']`);

async function joinBoth(alice: Page, bob: Page): Promise<void> {
  await joinVoice(alice);
  await joinVoice(bob);
  await expectDecodedMedia(alice);
  await bob.locator(".voice-widget button[aria-label='Camera']").click();
}

/** Frames `page`'s tile `id` has shown so far, from its own video element. */
const framesOf = (page: Page, id: number) =>
  tile(page, id)
    .locator("video")
    .evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames);

test("a camera alice watches goes on stage", async ({ alice, bob }) => {
  await joinBoth(alice, bob);
  // The roster click watches and focuses the tile (onWatchStream calls
  // setFocus), so no tile click is needed for the stage.
  await watchCamera(alice, BOB);
  await expect(tile(alice, BOB)).toHaveClass(/focused/, { timeout: 10_000 });
  await expect(grid(alice)).toHaveClass(/video-grid--stage/);
  await expectDecodedMedia(alice, true);
});

test("a share alice watches takes the stage with its chip, and the camera decodes in the row", async ({
  alice,
  bob,
}) => {
  await joinBoth(alice, bob);
  await watchCamera(alice, BOB);
  await startShare(bob);

  const bobRow = alice.locator(`.voice-user-item[data-voice-uid='${BOB}']`);
  await expect(bobRow.locator(".vu-live-badge")).toBeVisible({ timeout: 20_000 });
  await bobRow.click();
  const share = tile(alice, BOB_SCREEN);
  await expect(share).toHaveClass(/focused/, { timeout: 10_000 });
  await expect(grid(alice)).toHaveClass(/video-grid--stage/);

  await expect(share.locator(".video-label .video-quality")).toHaveText(/^[1-9]\d*p\b/, {
    timeout: 15_000,
  });
  const stage = (await share.boundingBox())!;
  const camera = (await tile(alice, BOB).boundingBox())!;
  expect(camera.y).toBeGreaterThanOrEqual(stage.y + stage.height);
  // Bob's camera tile in the row, not just any video, keeps showing new frames.
  const before = await framesOf(alice, BOB);
  await expect
    .poll(() => framesOf(alice, BOB), {
      timeout: 15_000,
      message: "bob's camera tile in the row must keep decoding",
    })
    .toBeGreaterThan(before);
});
