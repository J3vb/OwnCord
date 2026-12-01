/**
 * Steps of a real call in the fullstack specs: share a screen, open the call
 * view, watch a peer's camera.
 */
import { expect, type Page } from "@playwright/test";

/** Share from the voice widget: the quality step, then Go Live opens the
 *  browser's picker (auto-accepted by the fake-UI launch flag). */
export async function startShare(page: Page): Promise<void> {
  await page.locator(".voice-widget button[aria-label='Screenshare']").click();
  await page.getByTestId("screen-share-go-live").click();
}

/** Open the call view: a second click on the joined voice channel. Your own
 *  camera or share never opens it on its own (WP 1B-4). */
export async function openCall(page: Page, name = "voice-one"): Promise<void> {
  await page.locator(".channel-item.voice", { hasText: name }).click();
  await expect(page.locator("[data-testid='video-grid-slot']")).toBeVisible({ timeout: 10_000 });
}

/** Open `page`'s grid on a peer's camera from their voice roster row. A
 *  closed grid receives no video (P3-07), so decoded video needs a watcher. */
export async function watchCamera(page: Page, userId: number): Promise<void> {
  const row = page.locator(`.voice-user-item[data-voice-uid='${String(userId)}']`);
  await expect(row.locator(".vu-status")).toBeVisible({ timeout: 10_000 });
  await row.click();
  await expect(page.locator(`.video-cell[data-user-id='${String(userId)}']`)).toBeVisible();
}
