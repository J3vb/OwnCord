/**
 * Shared helpers for native E2E tests.
 *
 * Unlike mocked helpers, these interact with the REAL Tauri app + server.
 * No __TAURI_INTERNALS__ mocking — everything is genuine.
 */

import { type Page, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeHostForCertCompare } from "../../../src/lib/net/hostNormalize";

// ---------------------------------------------------------------------------
// Environment config
// ---------------------------------------------------------------------------

export let SERVER_URL = process.env.OWNCORD_SERVER_URL ?? "localhost:8443";
export let TEST_USER = process.env.OWNCORD_TEST_USER ?? "";
export let TEST_PASS = process.env.OWNCORD_TEST_PASS ?? "";
export const SKIP_SERVER = !!process.env.OWNCORD_SKIP_SERVER_TESTS;

export function configureNativeServer(origin: string): void {
  SERVER_URL = origin.replace("https://", "");
  TEST_USER = "alice";
  TEST_PASS = "OwnCord-E2E-pass-123!";
}

/**
 * The certificate fingerprint the app has pinned for `host`, read from the
 * cert store the native E2E build writes: `certs.json` in its app data dir
 * (`%APPDATA%/com.owncord.e2e`, Tauri's `app_data_dir`), a flat JSON object
 * from the normalized cert-store key to the fingerprint. `null` until a pin
 * is written. The store is replaced by an atomic rename, so a read never
 * sees half a file.
 */
export async function readPinnedFingerprint(host: string): Promise<string | null> {
  const path = join(process.env.APPDATA ?? "", "com.owncord.e2e", "certs.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const store: unknown = JSON.parse(text);
  if (typeof store !== "object" || store === null) return null;
  const pin: unknown = (store as Record<string, unknown>)[normalizeHostForCertCompare(host)];
  return typeof pin === "string" ? pin : null;
}

/** Returns true if real server credentials are configured. */
export function hasCredentials(): boolean {
  return TEST_USER.length > 0 && TEST_PASS.length > 0;
}

// ---------------------------------------------------------------------------
// Login helpers
// ---------------------------------------------------------------------------

/**
 * Check whether the page is already on the main app layout (logged in).
 * Returns true if app-layout is visible, false if on connect page or elsewhere.
 */
export async function isLoggedIn(page: Page): Promise<boolean> {
  try {
    const appLayout = page.locator("[data-testid='app-layout']");
    return await appLayout.isVisible();
  } catch {
    return false;
  }
}

/**
 * Perform a real login against the server.
 * Requires OWNCORD_TEST_USER and OWNCORD_TEST_PASS env vars.
 *
 * The fixture owns the fresh server and certificate store; retries happen at
 * the Playwright attempt boundary with a fresh worker.
 */
const confirmedHosts = new WeakMap<Page, Set<string>>();
export async function nativeLogin(page: Page): Promise<void> {
  await expect(page.locator("#host")).toBeEditable();
  await page.locator("#host").fill(SERVER_URL);
  await page.locator("#username").fill(TEST_USER);
  await page.locator("#password").fill(TEST_PASS);
  const submit = page.locator("button.btn-primary[type='submit']");
  const confirmed = confirmedHosts.get(page) ?? new Set<string>();
  if (!confirmed.has(SERVER_URL)) {
    // A manually entered host has no saved-profile health check. Submit
    // triggers its first TLS contact; Rust refuses to send credentials until
    // this certificate has been explicitly trusted.
    await submit.click();
    const dialog = page.getByRole("dialog", { name: "New Server Certificate" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(SERVER_URL);
    await dialog.getByRole("button", { name: "Trust This Certificate", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => readPinnedFingerprint(SERVER_URL)).toMatch(/^[0-9A-Fa-f:]+$/);
    confirmed.add(SERVER_URL);
    confirmedHosts.set(page, confirmed);
  }
  // Trusting the certificate resubmits a sign-in it refused, so the app may
  // already be signing in or signed in. Click only while the form sits idle,
  // and let a click that loses that race to the app's own resubmit go.
  const appLayout = page.getByTestId("app-layout");
  const idleSubmit = page.locator("button.btn-primary[type='submit']:not([disabled])");
  await expect(async () => {
    if (await appLayout.isVisible()) return;
    if (await idleSubmit.isVisible()) await idleSubmit.click({ timeout: 2_000 });
    await expect(appLayout).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 45_000 });
}

/**
 * Login and wait for channels to populate (WS ready handshake complete).
 */
export async function nativeLoginAndReady(page: Page): Promise<void> {
  await nativeLogin(page);

  // Wait for at least one channel to appear (proof of WS ready)
  const channel = page.locator(".channel-item").filter({ visible: true }).first();
  await expect(channel).toBeVisible({ timeout: 15_000 });
}

/**
 * Ensure the page is logged in and ready. If already on the main app layout,
 * skip login entirely. Used by persistent fixture tests to avoid redundant
 * login attempts that trigger rate limiting.
 */
export async function ensureLoggedIn(page: Page): Promise<void> {
  if (await isLoggedIn(page)) {
    // Already logged in — verify channels are still loaded
    const channel = page.locator(".channel-item").filter({ visible: true }).first();
    const hasChannels = await channel.isVisible().catch(() => false);
    if (hasChannels) {
      return; // fully ready, nothing to do
    }
    // App layout visible but no channels — wait for WS reconnect
    await expect(channel).toBeVisible({ timeout: 15_000 });
    return;
  }

  // Not logged in — perform full login
  await nativeLoginAndReady(page);
}

// ---------------------------------------------------------------------------
// Navigation helpers
// ---------------------------------------------------------------------------

/**
 * Open the settings overlay via the gear button.
 */
export async function openSettings(page: Page): Promise<void> {
  await page.locator("button[aria-label='Settings']").click();
  const overlay = page.locator("[data-testid='settings-overlay']");
  await expect(overlay).toHaveClass(/open/, { timeout: 5_000 });
}

/**
 * Wait for messages to load in the current channel.
 */
export async function waitForMessages(page: Page): Promise<void> {
  const container = page.locator(".messages-container");
  await expect(container).toBeVisible({ timeout: 10_000 });
}
