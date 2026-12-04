// Readable labels use the qualified text tokens (--text-muted, --text-danger,
// --text-positive), never the incidental-only --text-faint / --text-micro,
// and the Deck user card keeps room for the account name.
//
// jsdom never applies app.css, so these assert the parsed stylesheet rules
// (tests/helpers/app-css.ts).
import { describe, it, expect } from "vitest";
import { cascadedDeclaration, varToken } from "../helpers/app-css";

describe("qualified text colours", () => {
  it.each([
    [".search-result-channel", "--text-muted"],
    [".search-result-time", "--text-muted"],
    [".ep-category-label", "--text-muted"],
    [".dm-back-subtitle", "--text-muted"],
    [".dm-section-label", "--text-muted"],
    [".dm-item.active .dm-preview", "--text-muted"],
    [".unified-sidebar-header .server-online", "--text-muted"],
    [".dm-member-picker-status", "--text-muted"],
    [".dm-member-picker-status--online", "--text-positive"],
    [".dps-block-btn", "--text-danger"],
    [".search-hit", "--header-primary"],
  ])("%s reads in %s", (selector, token) => {
    expect(varToken(cascadedDeclaration(selector, "color"))).toBe(token);
  });

  it("the Deck user card is wide enough to show the account name", () => {
    const flex = JSON.stringify(
      cascadedDeclaration("html.layout-deck .deck-status-bar .user-bar", "flex")?.value,
    );
    expect(flex).toMatch(/300/);
  });
});
