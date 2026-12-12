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

/** Audio energy `listener` decodes over a window of `clock`'s sending. The
 *  first window drains what was already in flight; only the second counts.
 *  A listener whose receive stats were torn down reads lower, never higher. */
async function windowEnergy(listener: Page, clock: Page): Promise<number> {
  await waitForSentWindow(clock);
  const before = (await mediaStats(listener)).audioEnergy;
  await waitForSentWindow(clock);
  return (await mediaStats(listener)).audioEnergy - before;
}

test("a muted speaker is not heard and a deafened listener hears no one", async ({
  alice,
  bob,
}) => {
  await joinVoice(alice);
  await joinVoice(bob);
  await expectDecodedMedia(bob);
  await expectDecodedMedia(alice);

  // The muted window is judged against what alice's talking adds over one.
  const talking = await windowEnergy(bob, bob);
  expect(talking).toBeGreaterThan(0);

  // Alice mutes: bob's decoder gets nothing more from her, and her own sender
  // carries a small fraction of what bob's unmuted one does meanwhile.
  await alice.getByTestId("ub-mute").click();
  await expect(alice.getByTestId("ub-mute")).toHaveAttribute("aria-pressed", "true");
  // Decoded silence can leave 10 ms frames one LSB off zero (9.3e-12 each), far below speech.
  expect(await windowEnergy(bob, bob)).toBeLessThan(talking * 1e-6);
  const aliceBefore = (await mediaStats(alice)).sentBytes;
  const bobSent = await waitForSentWindow(bob);
  expect((await mediaStats(alice)).sentBytes - aliceBefore).toBeLessThan(bobSent / 4);

  await alice.getByTestId("ub-mute").click();
  await expect(alice.getByTestId("ub-mute")).toHaveAttribute("aria-pressed", "false");
  await expectDecodedMedia(bob);

  // Bob deafens: alice keeps sending, bob decodes none of it. His
  // subscription is dropped, so no decoder is left to round anything.
  await bob.getByTestId("ub-deafen").click();
  await expect(bob.getByTestId("ub-deafen")).toHaveAttribute("aria-pressed", "true");
  expect(await windowEnergy(bob, alice)).toBeLessThanOrEqual(0);

  await bob.getByTestId("ub-deafen").click();
  await expect(bob.getByTestId("ub-deafen")).toHaveAttribute("aria-pressed", "false");
  await expectDecodedMedia(bob);
});
