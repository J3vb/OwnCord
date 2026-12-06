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

// The dev server's notice list is empty (only a build collects one), so a
// dev run serves a populated list in its place; a run over the production
// bundle (playwright.config.prod.ts) reads the real one. Both list
// livekit-client with a licence text long enough that its panel scrolls.
const NOTICES = {
  format: 1,
  groups: [
    {
      id: "npm",
      title: "JavaScript packages",
      packages: [
        {
          name: "bare-lib",
          version: "0.1.0",
          license: "",
          url: "https://www.npmjs.com/package/bare-lib/v/0.1.0",
          note: "No licence file ships with this package; see its source.",
          texts: [],
        },
        {
          name: "livekit-client",
          version: "2.0.0",
          license: "Apache-2.0",
          url: "https://www.npmjs.com/package/livekit-client/v/2.0.0",
          texts: [0],
        },
      ],
    },
  ],
  texts: [[MIT, ...Array.from({ length: 40 }, (_, i) => `Licence line ${i + 1}.`)].join("\n")],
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

  const group = notices.locator(".notice-group > summary", {
    hasText: /JavaScript packages \(\d+\)/,
  });
  await expectKeyboardTargets(page, [group]);
  await page.keyboard.press("Enter");
  const pkg = notices.locator(".notice-list > details > summary", {
    hasText: /\blivekit-client \d/,
  });
  await expectKeyboardTargets(page, [pkg]);
  await page.keyboard.press("Enter");

  const row = pkg.locator("xpath=..");
  const link = row.locator(".notice-link");
  const text = row.locator(".notice-text").first();
  await expectKeyboardTargets(page, [link, text]);

  // The capped panel scrolls with the keyboard once focused.
  expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.keyboard.press("End");
  await expect.poll(() => text.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await expectTextsMeetQ1([pkg, link, text]);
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
