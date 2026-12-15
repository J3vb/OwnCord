/**
 * Mute and deafen measured on the media itself, through the real server and
 * SFU: a muted speaker stops reaching the listener's decoder, and a deafened
 * listener stops decoding anyone. The button state alone cannot show either.
 */
import { test, expect } from "./fixtures";
import {
  expectDecodedMedia,
  joinVoice,
  mediaStats,
  waitForSentWindow,
  windowEnergy,
} from "../support/media";

test.use({ media: true });
test.setTimeout(120_000);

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
