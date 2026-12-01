import { installMediaProbe } from "../support/media";
import { test as base, expect, type Page } from "@playwright/test";
import { startTestServer, TEST_PASSWORD, type TestServer } from "../support/server";
import { installRealTransport } from "../support/real-transport";
import {
  seedDeckCallPreview,
  seedScreenLayout,
  type ScreenLayoutOption,
} from "../support/screenLayoutSeed";

type Transport = Awaited<ReturnType<typeof installRealTransport>>;
type Fixtures = {
  server: TestServer;
  alice: Page;
  bob: Page;
  aliceTransport: Transport;
  bobTransport: Transport;
  media: boolean;
  screenLayout: ScreenLayoutOption;
  deckCallPreview: boolean;
};
export async function login(page: Page, server: TestServer, username: string) {
  await page.goto("/");
  await page.locator("#host").fill(`127.0.0.1:${server.port}`);
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(TEST_PASSWORD);
  // Auto connect is ticked by default, and the real-transport mock keeps the
  // stored token across page.goto, so a second login on the same page would
  // resume instead of showing the form.
  await page.locator("#auto-connect").uncheck();
  await page.locator("button[type='submit']").click();
  await expect(page.getByTestId("app-layout")).toBeVisible();
  await expect(
    page.locator(".channel-item:not(.voice)").filter({ hasText: "general" }),
  ).toBeVisible();
}

export const test = base.extend<Fixtures>({
  context: async ({ context, screenLayout, deckCallPreview }, use) => {
    await seedScreenLayout(context, screenLayout);
    if (deckCallPreview) await seedDeckCallPreview(context);
    await use(context);
  },
  media: [false, { option: true }],
  screenLayout: ["classic", { option: true }],
  deckCallPreview: [false, { option: true }],
  server: async ({ media }, use, info) => {
    const server = await startTestServer({ livekit: media });
    try {
      await use(server);
    } finally {
      await info.attach("server-log", { body: server.log(), contentType: "text/plain" });
      await server.close();
    }
  },
  aliceTransport: async ({ page, server, media }, use) => {
    if (media) await installMediaProbe(page);
    const transport = await installRealTransport(page, server);
    try {
      await use(transport);
    } finally {
      await transport.close();
      expect(transport.errors).toEqual([]);
    }
  },
  alice: async ({ page, server, aliceTransport }, use) => {
    void aliceTransport;
    await login(page, server, "alice");
    await use(page);
  },
  bobTransport: async ({ browser, server, media, baseURL, screenLayout, deckCallPreview }, use) => {
    const context = await browser.newContext({
      baseURL,
      permissions: ["microphone", "camera"],
    });
    await seedScreenLayout(context, screenLayout);
    if (deckCallPreview) await seedDeckCallPreview(context);
    const page = await context.newPage();
    if (media) await installMediaProbe(page);
    const transport = await installRealTransport(page, server);
    Object.assign(transport, { page });
    try {
      await use(transport);
    } finally {
      await transport.close();
      await context.close();
      expect(transport.errors).toEqual([]);
    }
  },
  bob: async ({ bobTransport, server }, use) => {
    const page = (bobTransport as Transport & { page: Page }).page;
    await login(page, server, "bob");
    await use(page);
  },
});
export { expect } from "@playwright/test";
