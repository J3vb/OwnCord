// Readable labels use the qualified text tokens (--text-muted, --text-danger,
// --text-positive), never the incidental-only --text-faint / --text-micro,
// and the Deck user card keeps room for the account name.
//
// jsdom never applies app.css, so these assert the parsed stylesheet rules
// (tests/helpers/app-css.ts).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { cascadedDeclaration, varToken } from "../helpers/app-css";

describe("qualified text colours", () => {
  it.each([
    [".search-result-channel", "--text-muted"],
    [".search-result-time", "--text-muted"],
    [".ep-category-label", "--text-muted"],
    [".dm-back-subtitle", "--text-muted"],
    [".dm-section-label", "--text-muted"],
    [".unified-sidebar-header .server-online", "--text-muted"],
    [".dm-member-picker-status", "--text-muted"],
    [".dm-member-picker-status--online", "--text-positive"],
    [".dm-item .dm-preview-time", "--text-muted"],
    [".dps-block-btn", "--text-danger"],
    [".search-hit", "--header-primary"],
  ])("%s reads in %s", (selector, token) => {
    expect(varToken(cascadedDeclaration(selector, "color"))).toBe(token);
  });

  it("the Deck user card is wide enough to show the account name", () => {
    expect(
      JSON.stringify(
        cascadedDeclaration("html.layout-deck .deck-status-bar .user-bar", "flex")?.value,
      ),
    ).toMatch(/300/);
  });

  it("the short-landscape Deck rule repeats the same card width", () => {
    // app-css only parses unconditional rules, so read the media block's text.
    const css = readFileSync(resolve(__dirname, "../../src/styles/app/deck.css"), "utf8");
    const flexes = [
      ...css.matchAll(/html\.layout-deck \.deck-status-bar \.user-bar \{[^}]*?flex:\s*([^;]+);/g),
    ].map((m) => m[1]);
    expect(flexes.filter((f) => f === "0 1 300px")).toHaveLength(2);
    expect(flexes).not.toContain("0 1 240px");
  });

  it("the voice chip tint stays light enough for the Light theme", () => {
    expect(JSON.stringify(cascadedDeclaration(".vw-secured", "background")?.value)).toContain(
      '"percentage","value":0.0799',
    );
  });
});
