// The page reads the screen's safe-area insets through one token per side
// (shell.css). Each takes the larger of the WebView's env(safe-area-inset-*)
// and the insets the Android app hands over itself (--native-inset-*), since
// System WebView before M136 reports none under edge-to-edge. A rule that
// reads env() directly would skip the Android value, so none may.
//
// The page root, not .app, takes the status bar / camera cutout inset, so the
// banners drawn above .app (reconnecting, moderation notices, the desktop
// update banner) clear it, and .app adds no second gap under one. Deck's top
// bar takes the inset itself, so the root adds none there. jsdom never
// applies app.css: these read the parsed stylesheet (tests/helpers/app-css.ts).
import { join } from "node:path";
import { bundle } from "lightningcss";
import { describe, expect, it } from "vitest";
import { cascadedDeclaration, keyword } from "../helpers/app-css";

const text = (selector: string, property: string): string =>
  JSON.stringify(cascadedDeclaration(selector, property)?.value ?? null);

const SIDES = ["top", "right", "bottom", "left"] as const;

/** The parsed stylesheet as JSON, so a comment cannot fake or hide a match. */
function parsed(file: string): string {
  let json = "";
  bundle({
    filename: join(process.cwd(), "src/styles", file),
    visitor: {
      StyleSheet(sheet) {
        json = JSON.stringify(sheet);
      },
    },
  });
  return json;
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe("the safe-area tokens", () => {
  it.each(SIDES)("--safe-%s takes the WebView's inset and the app's", (side) => {
    const declaration = JSON.stringify(cascadedDeclaration(":root", `--safe-${side}`));
    expect(declaration).toContain(`safe-area-inset-${side}`);
    expect(declaration).toContain(`--native-inset-${side}`);
  });

  it("the bottom one keeps the static gesture-bar inset too", () => {
    expect(JSON.stringify(cascadedDeclaration(":root", "--safe-bottom"))).toContain(
      "safe-area-max-inset-bottom",
    );
  });

  it("no other rule reads env(safe-area-inset-*) itself", () => {
    const app = parsed("app.css");
    for (const side of SIDES) {
      expect(count(app, `"safe-area-inset-${side}"`), side).toBe(1);
    }
    expect(parsed("login.css")).not.toContain('"safe-area-inset-');
  });
});

describe("the main page's top inset", () => {
  it("is padded once, by the page root", () => {
    expect(text(".main-page-root", "padding-top")).toContain("--safe-top");
    expect(text(".app", "padding")).not.toContain("--safe-top");
  });

  it("keeps .app's side and gesture-bar insets", () => {
    const padding = text(".app", "padding");
    for (const inset of ["--safe-left", "--safe-right", "--safe-bottom"])
      expect(padding).toContain(inset);
  });

  it("is left to the top bar in Deck", () => {
    expect(text("html.layout-deck .deck-top-bar", "padding")).toContain("--safe-top");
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
    expect(text(".image-lightbox-toolbar", "top")).toContain("--safe-top");
    expect(text(".image-lightbox-toolbar", "right")).toContain("--safe-right");
    expect(text(".image-lightbox-counter", "top")).toContain("--safe-top");
    expect(text(".image-lightbox-counter", "left")).toContain("--safe-left");
    expect(text(".image-lightbox-prev", "left")).toContain("--safe-left");
    expect(text(".image-lightbox-next", "right")).toContain("--safe-right");
    expect(text(".image-lightbox-actions", "bottom")).toContain("--safe-bottom");
  });
});

describe("the toast dock", () => {
  it("is clickable inside the click-through stack, and takes no room while empty", () => {
    expect(keyword(cascadedDeclaration(".toast-dock", "pointer-events"))).toBe("auto");
    expect(keyword(cascadedDeclaration(".toast-dock:empty", "display"))).toBe("none");
  });
});
