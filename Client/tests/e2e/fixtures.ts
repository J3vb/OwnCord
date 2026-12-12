import { test as base, expect, type BrowserContext } from "@playwright/test";
import { runtimeError, type ReplyShapeOptOut } from "./support/runtimeErrors";
import { seedScreenLayout, type ScreenLayoutOption } from "./support/screenLayoutSeed";

/**
 * Every page starts on the layout the project's `screenLayout` option names
 * (Classic unless a config or spec says otherwise), so an empty profile is not
 * read as a new install. The seed is skipped when the page stores a layout.
 *
 * `chatDensity` seeds the stored chat density ("cosy" or "log") the same way,
 * only when the page stores none, so a spec's own seed wins. Its default is
 * `OWNCORD_E2E_CHAT_DENSITY`, so a whole config runs on Log with
 * `OWNCORD_E2E_CHAT_DENSITY=log`; unset (or empty) seeds nothing. A "fresh"
 * profile gets neither seed: it must stay empty to be read as a new install.
 */
export const layoutTest = base.extend<{
  screenLayout: ScreenLayoutOption;
  chatDensity: string;
}>({
  screenLayout: ["classic", { option: true }],
  chatDensity: [process.env["OWNCORD_E2E_CHAT_DENSITY"] ?? "", { option: true }],
  context: async ({ context, screenLayout, chatDensity }, use) => {
    await seedScreenLayout(context, screenLayout);
    if (chatDensity !== "" && screenLayout !== "fresh") await seedChatDensity(context, chatDensity);
    await use(context);
  },
});

async function seedChatDensity(context: BrowserContext, density: string): Promise<void> {
  await context.addInitScript((value) => {
    try {
      const key = "owncord:settings:chatDensity";
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage is unavailable on this document (an opaque origin): nothing to seed.
    }
  }, density);
}

/**
 * Unexpected mock failures must fail even when application code catches them,
 * and so does a mocked WebSocket frame or REST reply the client refuses as the
 * wrong shape (support/runtimeErrors.ts). A case that sends a mis-shaped reply
 * on purpose names its route in `replyShapeOptOut`, as `"METHOD /path"`.
 */
export const test = layoutTest.extend<{
  replyShapeOptOut: ReplyShapeOptOut;
  runtimeErrors: void;
}>({
  replyShapeOptOut: [[], { option: true }],
  runtimeErrors: [
    async ({ page, replyShapeOptOut }, use, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        const error = runtimeError(message.type(), message.text(), replyShapeOptOut);
        if (error !== null) errors.push(error);
      });
      await use();
      if (errors.length) {
        await testInfo.attach("runtime-errors", {
          body: errors.join("\n"),
          contentType: "text/plain",
        });
      }
      expect(errors, "Unexpected browser or mock errors").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
