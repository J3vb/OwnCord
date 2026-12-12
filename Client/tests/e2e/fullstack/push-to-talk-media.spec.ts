/**
 * Push to Talk measured on the media itself, through the real server and SFU:
 * with the key up the listener decodes nothing from the speaker, while it is
 * held the speaker is heard, and once it is let go (after the release delay)
 * the speaker is silent again. The key edges are the native poller's own
 * `ptt-state` events, so the gate between the key and the microphone is the
 * app's, end to end. A CSS class on the mute button alone cannot show this.
 */
import { test, expect } from "./fixtures";
import { expectDecodedMedia, joinVoice, windowEnergy } from "../support/media";

test.use({ media: true, pushToTalk: true });
test.setTimeout(120_000);

test("push to talk sends the speaker's audio only while the key is held", async ({
  alice,
  aliceTransport,
  bob,
}) => {
  const aliceMic = alice.getByTestId("ub-mute");
  await joinVoice(alice);
  await joinVoice(bob);
  // The call carries media (alice hears bob), and alice's idle key closed her gate.
  await expectDecodedMedia(alice);
  await expect(aliceMic).toHaveClass(/\bptt-gated\b/);

  // Every window is clocked by bob, who keeps sending throughout.
  const keyUp = await windowEnergy(bob, bob);

  aliceTransport.pressPttKey(true);
  await expect(aliceMic).not.toHaveClass(/\bptt-gated\b/);
  await expectDecodedMedia(bob);
  const held = await windowEnergy(bob, bob);
  expect(held, "bob decodes alice while her key is held").toBeGreaterThan(0);
  // Decoded silence can leave 10 ms frames one LSB off zero (9.3e-12 each), far below speech.
  expect(keyUp, "bob decodes nothing from alice before she presses the key").toBeLessThan(
    held * 1e-6,
  );

  // The release closes the gate once its delay has run on the audio clock.
  aliceTransport.pressPttKey(false);
  await expect(aliceMic).toHaveClass(/\bptt-gated\b/);
  const released = await windowEnergy(bob, bob);
  expect(released, "bob decodes nothing from alice after she lets go").toBeLessThan(held * 1e-6);
});
