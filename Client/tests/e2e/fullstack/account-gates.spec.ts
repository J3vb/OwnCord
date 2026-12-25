/**
 * Sign-in and removal against the real server: a two-factor account signs in
 * through the connect page with a code from its own secret, and a member
 * banned while connected is taken out of the app and cannot sign back in.
 */
import { createHmac } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { openContextMenuOn } from "../helpers";
import { register, signIn, userIds } from "./serverApi";
import { TEST_PASSWORD, type TestServer } from "../support/server";

const TOTP_PERIOD_S = 30;

function base32Decode(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of text.replace(/=+$/, "").toUpperCase())
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 (SHA-1, 6 digits) for the step `offset` periods from now. */
function totp(secret: string, offset = 0): string {
  const counter = Math.floor(Date.now() / 1000 / TOTP_PERIOD_S) + offset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const sum = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const at = sum[sum.length - 1]! & 0x0f;
  return String((sum.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Enrols `name` in two-factor sign-in over REST and returns the secret. */
async function enrolTotp(server: TestServer, name: string): Promise<string> {
  const token = await signIn(server, name);
  const enrol = (await server.api(
    "/api/v1/users/me/totp/enable",
    { password: TEST_PASSWORD },
    token,
  )) as { qr_uri: string };
  const secret = new URL(enrol.qr_uri).searchParams.get("secret")!;
  await server.api(
    "/api/v1/users/me/totp/confirm",
    { password: TEST_PASSWORD, code: totp(secret) },
    token,
  );
  return secret;
}

async function submitAccount(page: Page, server: TestServer, name: string): Promise<void> {
  await page.goto("/");
  await page.locator("#host").fill(`127.0.0.1:${server.port}`);
  await page.locator("#username").fill(name);
  await page.locator("#password").fill(TEST_PASSWORD);
  await page.locator("#auto-connect").uncheck();
  await page.locator("button[type='submit']").click();
}

test("a two-factor account refuses a wrong code and signs in with the right one", async ({
  page,
  aliceTransport,
  server,
}) => {
  void aliceTransport;
  await register(server, "carol");
  const secret = await enrolTotp(server, "carol");

  await submitAccount(page, server, "carol");
  const overlay = page.locator(".totp-overlay");
  await expect(overlay).not.toHaveClass(/totp-overlay--hidden/);
  const input = overlay.locator("input[autocomplete='one-time-code']");
  const verify = overlay.locator("button.btn-primary");

  // A code from none of the steps the server accepts (now and one either side).
  const accepted = [-1, 0, 1].map((step) => totp(secret, step));
  let wrong = 0;
  while (accepted.includes(String(wrong).padStart(6, "0"))) wrong++;
  await input.fill(String(wrong).padStart(6, "0"));
  await verify.click();
  await expect(page.locator(".error-banner")).toHaveClass(/visible/);
  await expect(page.getByTestId("app-layout")).toHaveCount(0);

  // The next step's code: the current one was spent on enrolment and a used
  // code is refused.
  await input.fill(totp(secret, 1));
  await verify.click();
  await expect(page.getByTestId("app-layout")).toBeVisible();
});

test("a member banned while connected leaves the app and cannot sign back in", async ({
  alice,
  bob,
  server,
}) => {
  const bobId = (await userIds(server))("bob");
  const menu = await openContextMenuOn(alice, alice.getByTestId(`member-${String(bobId)}`), 10_000);
  await menu.locator(".context-menu__item", { hasText: /^Ban$/ }).click();
  const dialog = alice.getByTestId("ban-dialog");
  await dialog.getByTestId("ban-reason-input").fill("e2e connected ban");
  await dialog.getByTestId("ban-confirm").click();
  await expect(alice.getByTestId("toast").filter({ hasText: "Banned bob" })).toBeVisible();

  // Promptly, on the server's disconnect: no wait for a later session check.
  await expect(bob.getByTestId("app-layout")).toHaveCount(0);
  const login = await fetch(`${server.origin}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "bob", password: TEST_PASSWORD }),
  });
  expect(login.status).toBe(403);
});
