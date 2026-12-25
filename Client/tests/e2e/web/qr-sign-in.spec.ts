/**
 * QR code sign-in between the browser client and a phone, against a real server.
 * The phone's side is played over the API; reading a code from a camera picture
 * is covered by scanDialog.test.ts and signInCode.test.ts.
 */
import type { Page } from "@playwright/test";
import { test, expect, signIn } from "./fixtures";
import { TEST_PASSWORD, type TestServer } from "../support/server";

/** "Add a phone" shows no code for an address only this computer can reach, so the page uses the
 *  name that playwright.config.web.ts maps to it. */
const portal = (server: TestServer) =>
  server.origin.replace(/127\.0\.0\.1|localhost/, "owncord.test");

/** The code in the QR picture the page draws after `show`. */
async function shownCode(page: Page, path: string, show: () => Promise<void>): Promise<string> {
  const answer = page.waitForResponse(
    (r) => r.url().endsWith(path) && r.request().method() === "POST",
  );
  await show();
  const { code } = (await (await answer).json()) as { code: string };
  await expect(page.getByTestId("qr-code")).toBeVisible();
  return code;
}

test("a signed-in phone signs this browser in", async ({ page, server }) => {
  const phone: { token: string } = await server.api("/api/v1/auth/login", {
    username: "alice",
    password: TEST_PASSWORD,
  });
  await page.goto(portal(server));
  const code = await shownCode(page, "/auth/device-code", () =>
    page.getByTestId("qr-sign-in-open").click(),
  );

  const { id }: { id: string } = await server.api(
    "/api/v1/users/me/device-codes/scan",
    { code },
    phone.token,
  );
  const number = page.getByTestId("qr-sign-in-number");
  await expect(number).toHaveText(/^\d\d$/);
  await server.api(
    `/api/v1/users/me/device-codes/${id}/approve`,
    { number: await number.textContent() },
    phone.token,
  );
  await expect(page.getByTestId("app-layout")).toBeVisible();
});

test("this browser signs a new phone in", async ({ page, server }) => {
  await page.goto(portal(server));
  await signIn(page, "alice");
  await page.locator("button[aria-label='Settings']").click();
  await page.getByTestId("sessions-manage").click();
  await page.getByTestId("add-phone").click();
  await page.getByTestId("add-phone-password").fill(TEST_PASSWORD);
  const code = await shownCode(page, "/users/me/device-codes", () =>
    page.getByTestId("add-phone-next").click(),
  );

  const phone: { secret: string; number: string; username: string } = await server.api(
    "/api/v1/auth/device-code/claim",
    { code },
  );
  expect(phone.username).toBe("alice");
  await page.getByTestId("add-phone-number").fill(phone.number);
  await page.getByTestId("add-phone-next").click();
  await expect(page.getByTestId("add-phone-dialog")).toContainText("Waiting for your phone");
  const { token }: { token: string } = await server.api("/api/v1/auth/device-code/poll", {
    secret: phone.secret,
  });
  const { sessions }: { sessions: { is_current: boolean }[] } = await server.api(
    "/api/v1/users/me/sessions",
    undefined,
    token,
  );
  expect(sessions.filter((s) => s.is_current)).toHaveLength(1);
  await expect(page.getByTestId("add-phone-dialog")).toContainText("Your phone is signed in.");
});
