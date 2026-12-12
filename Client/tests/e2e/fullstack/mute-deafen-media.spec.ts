/**
 * Mute and deafen measured on the media itself, through the real server and
 * SFU: a muted speaker stops reaching the listener's decoder, and a deafened
 * listener stops decoding anyone. The button state alone cannot show either.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectDecodedMedia, joinVoice, mediaStats } from "../support/media";

test.use({ media: true });
test.setTimeout(120_000);

/** Outbound audio bytes a sending peer must add for one measuring window. */
const WINDOW_BYTES = 4_000;

/** Wait until `clock`, a peer that is still sending, has sent another window
 *  of audio. Media time, not wall time, so a slow runner only lengthens it. */
async function waitForSentWindow(clock: Page): Promise<number> {
  const start = (await mediaStats(clock)).sentBytes;
  await expect
    .poll(async () => (await mediaStats(clock)).sentBytes - start, { timeout: 15_000 })
    .toBeGreaterThan(WINDOW_BYTES);
  return (await mediaStats(clock)).sentBytes - start;
}

/** `listener` decodes no audio energy over a window of `clock`'s sending. The
 *  first window drains what was already in flight; the second must add none.
 *  A listener whose receive stats were torn down reads lower, never higher. */
async function expectNoAudioArrives(listener: Page, clock: Page): Promise<void> {
  await waitForSentWindow(clock);
  const before = (await mediaStats(listener)).audioEnergy;
  await waitForSentWindow(clock);
  expect((await mediaStats(listener)).audioEnergy).toBeLessThanOrEqual(before);
}

test("a muted speaker is not heard and a deafened listener hears no one", async ({
  alice,
  bob,
}) => {
  await joinVoice(alice);
  await joinVoice(bob);
  await expectDecodedMedia(bob);
  await expectDecodedMedia(alice);

  // Alice mutes: bob's decoder gets nothing more from her, and her own sender
  // carries a small fraction of what bob's unmuted one does meanwhile.
  await alice.getByTestId("ub-mute").click();
  await expect(alice.getByTestId("ub-mute")).toHaveAttribute("aria-pressed", "true");
  await expectNoAudioArrives(bob, bob);
  const aliceBefore = (await mediaStats(alice)).sentBytes;
  const bobSent = await waitForSentWindow(bob);
  expect((await mediaStats(alice)).sentBytes - aliceBefore).toBeLessThan(bobSent / 4);

  await alice.getByTestId("ub-mute").click();
  await expect(alice.getByTestId("ub-mute")).toHaveAttribute("aria-pressed", "false");
  await expectDecodedMedia(bob);

  // Bob deafens: alice keeps sending, bob decodes none of it.
  await bob.getByTestId("ub-deafen").click();
  await expect(bob.getByTestId("ub-deafen")).toHaveAttribute("aria-pressed", "true");
  await expectNoAudioArrives(bob, alice);

  await bob.getByTestId("ub-deafen").click();
  await expect(bob.getByTestId("ub-deafen")).toHaveAttribute("aria-pressed", "false");
  await expectDecodedMedia(bob);
});
