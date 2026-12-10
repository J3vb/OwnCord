/**
 * Mocked E2E: Reconnection — banner visibility, WS state transitions,
 * and message persistence after reconnect.
 *
 * Tests the reconnection flow using mocked WS events to simulate
 * disconnect/reconnect sequences.
 */

import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { emitWsEvent, emitWsMessage, startFullSession } from "./helpers";

// ---------------------------------------------------------------------------
// Helper: simulate a full disconnect -> reconnect cycle
// ---------------------------------------------------------------------------

type ReconnectProbe = {
  __invokeLog: Array<{ cmd: string; args?: { clientConfig?: { url?: string } } }>;
  __tauriEventListeners: Record<
    string,
    Array<{ id: number; handler: (e: { payload: string }) => void }>
  >;
  __readyAt?: number[];
};

/**
 * Records, for every `ready` frame the client is handed, how long the invoke
 * log was at that moment. The recorder sits after the app's own listener, so
 * the app has dispatched the frame when it runs.
 */
async function recordReadyFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as ReconnectProbe;
    if (w.__readyAt) return;
    w.__readyAt = [];
    const listeners = (w.__tauriEventListeners["ws-message"] ??= []);
    listeners.push({
      id: -1,
      handler: ({ payload }) => {
        try {
          if ((JSON.parse(payload) as { type?: string }).type === "ready") {
            w.__readyAt?.push(w.__invokeLog.length);
          }
        } catch {
          // Not JSON: not a ready frame.
        }
      },
    });
  });
}

async function transportProgress(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as ReconnectProbe;
    const calls = w.__invokeLog;
    const isHistoryRead = (call: (typeof calls)[number]) =>
      call.cmd === "plugin:http|fetch" &&
      call.args?.clientConfig?.url?.includes("/channels/1/messages") === true;
    const readyAt = w.__readyAt ?? [];
    const lastReady = readyAt.at(-1) ?? calls.length;
    return {
      connects: calls.filter((call) => call.cmd === "ws_connect").length,
      readies: readyAt.length,
      // Only reads issued after the newest ready are its resync refetch: a
      // read still trailing the first load would otherwise pass for one.
      historyReadsAfterReady: calls.slice(lastReady).filter(isHistoryRead).length,
    };
  });
}

/**
 * Disconnect and let the application's retry attempt drive the mock handshake.
 * A manual open/auth/READY would leave the real retry timer armed; its later
 * READY could overwrite an injected message with the static history fixture.
 */
async function simulateReconnect(page: Page): Promise<void> {
  await expect(page.getByTestId("message-101")).toBeVisible();
  await recordReadyFrames(page);
  const before = await transportProgress(page);
  await emitWsEvent(page, "ws-state", "closed");
  await expect(page.locator(".reconnecting-banner")).toHaveClass(/visible/);

  // The mock returns open/auth_ok/READY only after the client actually issues
  // ws_connect. An existing channel row alone cannot prove a reconnect.
  await expect.poll(async () => (await transportProgress(page)).connects).toBe(before.connects + 1);
  // A frame injected before the client has handled READY is not a
  // post-reconnect message (the server sends none before it), so wait for
  // READY itself, then for the refetch it starts.
  await expect.poll(async () => (await transportProgress(page)).readies).toBe(before.readies + 1);
  await expect
    .poll(async () => (await transportProgress(page)).historyReadsAfterReady)
    .toBeGreaterThan(0);

  await expect(page.getByTestId("message-101")).toBeVisible();
  await expect(page.locator(".reconnecting-banner")).not.toHaveClass(/visible/);
  await expect(page.locator(".channel-item").first()).toBeVisible({ timeout: 5_000 });
}

// ---------------------------------------------------------------------------
// Tests: Reconnection Banner
// ---------------------------------------------------------------------------

test.describe("Reconnection — Banner Visibility", () => {
  test.beforeEach(async ({ page }) => {
    await startFullSession(page, { ready: true });
  });

  test("reconnecting banner is hidden when connected", async ({ page }) => {
    const banner = page.locator(".reconnecting-banner");
    // The banner element exists and is genuinely hidden — not a `.count() > 0`
    // guard that passes when the component is missing entirely.
    await expect(banner).toBeAttached();
    await expect(banner).not.toHaveClass(/visible/);
    await expect(banner).not.toBeVisible();
  });

  test("disconnect shows reconnecting banner", async ({ page }) => {
    // Emit WS close event to simulate disconnection
    await emitWsEvent(page, "ws-state", "closed");

    const banner = page.locator(".reconnecting-banner");
    // After disconnect, the banner should become visible
    await expect(banner).toBeVisible({ timeout: 5_000 });
  });

  test("reconnect hides banner", async ({ page }) => {
    await simulateReconnect(page);

    const banner = page.locator(".reconnecting-banner");
    // Assert the banner itself is hidden after reconnect, unconditionally.
    await expect(banner).not.toHaveClass(/visible/);
    await expect(banner).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Tests: Post-Reconnection State
// ---------------------------------------------------------------------------

test.describe("Reconnection — State Recovery", () => {
  test.beforeEach(async ({ page }) => {
    await startFullSession(page, { ready: true });
  });

  test("channels are still displayed after reconnect", async ({ page }) => {
    // Verify channels are visible before disconnect
    const channelsBefore = page.locator(".channel-item");
    const countBefore = await channelsBefore.count();
    expect(countBefore).toBeGreaterThan(0);

    await simulateReconnect(page);

    // Channels should still be visible
    await expect(async () => {
      const countAfter = await page.locator(".channel-item").count();
      expect(countAfter).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("messages container is visible after reconnect", async ({ page }) => {
    // Verify the loaded message is rendered before disconnect, so "survives
    // reconnect" is a real claim rather than an always-visible container.
    const messagesContainer = page.locator(".messages-container");
    await expect(messagesContainer).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".msg-text", { hasText: "Hello world!" })).toBeVisible();

    await simulateReconnect(page);

    // The container AND its loaded message survive the reconnect.
    await expect(messagesContainer).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".msg-text", { hasText: "Hello world!" })).toBeVisible({
      timeout: 5_000,
    });
  });

  test("new messages arrive after reconnect", async ({ page }) => {
    await simulateReconnect(page);

    // Emit a new chat_message after reconnect
    await emitWsMessage(page, {
      type: "chat_message",
      payload: {
        id: 2000,
        channel_id: 1,
        user: { id: 2, username: "otheruser", avatar: "" },
        content: "Post-reconnect message!",
        timestamp: new Date().toISOString(),
        edited_at: null,
        attachments: [],
        reactions: [],
        reply_to: null,
        pinned: false,
        deleted: false,
      },
    });

    // Wait for the message to render
    const newMsg = page.locator(".msg-text", { hasText: "Post-reconnect message!" });
    await expect(newMsg).toBeVisible({ timeout: 5_000 });
  });
});
