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

const ALICE = 1;
const BOB = 2;
/** Offset added to a user id to form their screenshare tile id. */
const ALICE_SCREEN = ALICE + 1_000_000;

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

test("a share bob watches takes the stage with its chip, and the camera decodes in the row", async ({
  alice,
  bob,
}) => {
  // The sharer is alice: the fixture's first context is the one whose
  // browser picker is auto-accepted, as in media.spec.
  await joinVoice(alice);
  await joinVoice(bob);
  await expectDecodedMedia(bob);
  await alice.locator(".voice-widget button[aria-label='Camera']").click();
  await watchCamera(bob, ALICE);
  await startShare(alice);

  // The call view is open (bob watches the camera), so the share is offered
  // as a tile in the grid: watch it there, then put it on stage by clicking it.
  const share = tile(bob, ALICE_SCREEN);
  const watch = share.locator("[data-tile-control='watch']");
  await expect(watch).toBeAttached({ timeout: 20_000 });
  await share.hover();
  await watch.click();
  await expect(watch).toBeHidden({ timeout: 10_000 });
  if (!(await share.evaluate((el) => el.classList.contains("focused")))) await share.click();
  await expect(share).toHaveClass(/focused/, { timeout: 10_000 });
  await expect(grid(bob)).toHaveClass(/video-grid--stage/);

  await expect(share.locator(".video-label .video-quality")).toHaveText(/^[1-9]\d*p\b/, {
    timeout: 15_000,
  });
  const stage = (await share.boundingBox())!;
  const camera = (await tile(bob, ALICE).boundingBox())!;
  expect(camera.y).toBeGreaterThanOrEqual(stage.y + stage.height);
  // Alice's camera tile in the row, not just any video, keeps showing new frames.
  const before = await framesOf(bob, ALICE);
  await expect
    .poll(() => framesOf(bob, ALICE), {
      timeout: 15_000,
      message: "alice's camera tile in the row must keep decoding",
    })
    .toBeGreaterThan(before);
});
