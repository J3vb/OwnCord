// The page root, not .app, takes the status bar / camera cutout inset, so the
// banners drawn above .app (reconnecting, moderation notices, the desktop
// update banner) clear it, and .app adds no second gap under one. Deck's top
// bar takes the inset itself, so the root adds none there. jsdom never
// applies app.css: these read the parsed stylesheet (tests/helpers/app-css.ts).
import { describe, expect, it } from "vitest";
import { cascadedDeclaration, keyword } from "../helpers/app-css";

const text = (selector: string, property: string): string =>
  JSON.stringify(cascadedDeclaration(selector, property)?.value ?? null);

describe("the main page's top inset", () => {
  it("is padded once, by the page root", () => {
    expect(text(".main-page-root", "padding-top")).toContain("safe-area-inset-top");
    expect(text(".app", "padding")).not.toContain("safe-area-inset-top");
  });

  it("keeps .app's side and gesture-bar insets", () => {
    const padding = text(".app", "padding");
    for (const inset of ["safe-area-inset-left", "safe-area-inset-right", "safe-bottom"])
      expect(padding).toContain(inset);
  });

  it("is left to the top bar in Deck", () => {
    expect(text("html.layout-deck .deck-top-bar", "padding")).toContain("safe-area-inset-top");
    expect(text("html.layout-deck .main-page-root", "padding-top")).toBe(
      JSON.stringify({
        property: "padding-top",
        value: {
          type: "length-percentage",
          value: { type: "dimension", value: { unit: "px", value: 0 } },
        },
      }),
    );
  });
});

describe("the image viewer's controls", () => {
  it("clear the status bar and the side insets, and the gesture bar below", () => {
    expect(text(".image-lightbox-toolbar", "top")).toContain("safe-area-inset-top");
    expect(text(".image-lightbox-toolbar", "right")).toContain("safe-area-inset-right");
    expect(text(".image-lightbox-counter", "top")).toContain("safe-area-inset-top");
    expect(text(".image-lightbox-counter", "left")).toContain("safe-area-inset-left");
    expect(text(".image-lightbox-prev", "left")).toContain("safe-area-inset-left");
    expect(text(".image-lightbox-next", "right")).toContain("safe-area-inset-right");
    const bottom = text(".image-lightbox-actions", "bottom");
    expect(bottom).toContain("safe-bottom");
    expect(bottom).not.toContain("safe-area-inset-bottom");
  });
});

describe("the toast dock", () => {
  it("is clickable inside the click-through stack, and takes no room while empty", () => {
    expect(keyword(cascadedDeclaration(".toast-dock", "pointer-events"))).toBe("auto");
    expect(keyword(cascadedDeclaration(".toast-dock:empty", "display"))).toBe("none");
  });
});
