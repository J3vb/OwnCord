import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures";
import { openSettings, startFullSession, switchSettingsTab } from "./helpers";
import {
  expectKeyboardTargets,
  expectTextsMeetQ1,
  findUnnamedControls,
} from "./support/accessibility";

const MIT = `MIT License

Copyright (c) 2024 Example Authors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software.

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.`;

// The dev server's notice list is empty (only a build collects one), so the
// journey serves a populated list in its place. One text is long enough that
// its panel scrolls.
const NOTICES = {
  format: 1,
  groups: [
    {
      id: "npm",
      title: "JavaScript packages",
      packages: [
        {
          name: "example-lib",
          version: "1.2.3",
          license: "MIT",
          url: "https://www.npmjs.com/package/example-lib/v/1.2.3",
          texts: [0],
        },
        {
          name: "bare-lib",
          version: "0.1.0",
          license: "",
          url: "https://www.npmjs.com/package/bare-lib/v/0.1.0",
          note: "No licence file ships with this package; see its source.",
          texts: [],
        },
      ],
    },
    {
      id: "other",
      title: "Other components",
      packages: [
        {
          name: "Inter",
          version: "4.1",
          license: "OFL-1.1",
          url: "https://rsms.me/inter/",
          texts: [1],
        },
      ],
    },
  ],
  texts: [MIT, Array.from({ length: 40 }, (_, i) => `Font licence line ${i + 1}.`).join("\n")],
};

test("third-party notices open by keyboard and meet the accessibility checks", async ({ page }) => {
  await page.route(/virtual:owncord-notices/, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(JSON.stringify(NOTICES))};`,
    }),
  );
  await startFullSession(page, { ready: true });
  await openSettings(page);
  await switchSettingsTab(page, "About");
  const pane = page.locator(".settings-pane.active");

  const disclosure = pane.locator(".about-notices-disclosure > summary");
  await expectKeyboardTargets(page, [disclosure]);
  await page.keyboard.press("Enter");
  const notices = pane.getByTestId("about-notices");
  await expect(notices).toBeVisible();

  const group = notices.locator("summary", { hasText: "JavaScript packages (2)" });
  await expectKeyboardTargets(page, [group]);
  await page.keyboard.press("Enter");
  const pkg = notices.locator("summary", { hasText: "example-lib 1.2.3" });
  await expectKeyboardTargets(page, [pkg]);
  await page.keyboard.press("Enter");
  await notices.locator("summary", { hasText: "bare-lib 0.1.0" }).click();
  await notices.locator("summary", { hasText: "Other components (1)" }).click();
  await notices.locator("summary", { hasText: "Inter 4.1" }).click();

  const link = notices.locator(".notice-link").first();
  const longText = notices.locator(".notice-text", { hasText: "Font licence line 40." });
  await expectKeyboardTargets(page, [link, longText]);

  // The capped panel scrolls with the keyboard once focused.
  expect(await longText.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.keyboard.press("End");
  await expect.poll(() => longText.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await expectTextsMeetQ1([
    pkg,
    link,
    notices.locator(".notice-text").first(),
    notices.locator(".setting-desc", { hasText: "No licence file" }),
  ]);
  expect(await findUnnamedControls(pane)).toEqual([]);

  const axe = await new AxeBuilder({ page })
    .include('[data-testid="about-notices"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  const serious = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
});
