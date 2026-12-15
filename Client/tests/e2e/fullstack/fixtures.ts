import { installMediaProbe, seedPrefs } from "../support/media";
import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { startTestServer, TEST_PASSWORD, type TestServer } from "../support/server";
import { installRealTransport } from "../support/real-transport";
import { seedScreenLayout, type ScreenLayoutOption } from "../support/screenLayoutSeed";

type Transport = Awaited<ReturnType<typeof installRealTransport>>;
type Fixtures = {
  server: TestServer;
  alice: Page;
  bob: Page;
  aliceTransport: Transport;
  bobTransport: Transport;
  media: boolean;
  pushToTalk: boolean;
  screenLayout: ScreenLayoutOption;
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

/** The most console lines kept per page: the tail is what explains a failure. */
const CONSOLE_TAIL_LINES = 3000;

/** Record `page`'s console from now on. The returned function attaches the
 *  record to the report as `name`, only when the test did not end as expected,
 *  so a rare failure in CI carries the client's own account of it. */
function recordConsole(page: Page, name: string): (info: TestInfo) => Promise<void> {
  const started = Date.now();
  const lines: string[] = [];
  page.on("console", (message) => {
    lines.push(`+${Date.now() - started}ms ${message.type()} ${message.text()}`);
    if (lines.length > CONSOLE_TAIL_LINES) lines.shift();
  });
  return async (info) => {
    if (info.status === info.expectedStatus || lines.length === 0) return;
    await info.attach(name, { body: lines.join("\n"), contentType: "text/plain" });
  };
}

export const test = base.extend<Fixtures>({
  context: async ({ context, screenLayout }, use) => {
    await seedScreenLayout(context, screenLayout);
    await use(context);
  },
  media: [false, { option: true }],
  // Alice's client is in Push to Talk mode with a key bound, on a host whose
  // key poller is live; her transport's `pressPttKey` holds and lets go of it.
  pushToTalk: [false, { option: true }],
  screenLayout: ["classic", { option: true }],
  server: async ({ media }, use, info) => {
    const server = await startTestServer({ livekit: media });
    try {
      await use(server);
    } finally {
      await info.attach("server-log", { body: server.log(), contentType: "text/plain" });
      await server.close();
    }
  },
  aliceTransport: async ({ page, server, media, pushToTalk }, use, info) => {
    const attachConsole = recordConsole(page, "alice-console");
    if (media) await installMediaProbe(page);
    if (pushToTalk) await seedPrefs(page, { inputMode: "ptt", pttVk: 0x75 });
    const transport = await installRealTransport(page, server, { pttKeyPolling: pushToTalk });
    try {
      await use(transport);
    } finally {
      await attachConsole(info);
      await transport.close();
      expect(transport.errors).toEqual([]);
    }
  },
  alice: async ({ page, server, aliceTransport }, use) => {
    void aliceTransport;
    await login(page, server, "alice");
    await use(page);
  },
  bobTransport: async ({ browser, server, media, baseURL, screenLayout }, use, info) => {
    const context = await browser.newContext({
      baseURL,
      permissions: ["microphone", "camera"],
    });
    await seedScreenLayout(context, screenLayout);
    const page = await context.newPage();
    const attachConsole = recordConsole(page, "bob-console");
    if (media) await installMediaProbe(page);
    const transport = await installRealTransport(page, server);
    Object.assign(transport, { page });
    try {
      await use(transport);
    } finally {
      await attachConsole(info);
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
