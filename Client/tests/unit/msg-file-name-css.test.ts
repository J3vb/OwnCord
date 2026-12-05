// A long attachment file name wraps inside its card: jsdom never applies app.css, so this pins
// the parsed rule (tests/helpers/app-css.ts) and the e2e specs prove the rendering.
import { describe, expect, it } from "vitest";
import { cascadedDeclaration, keyword } from "../helpers/app-css";

describe(".msg-file-name", () => {
  it("is a block that breaks anywhere, so it cannot run under the download button", () => {
    expect(cascadedDeclaration(".msg-file-name", "display")?.value.property).toBe("display");
    expect(keyword(cascadedDeclaration(".msg-file-name", "overflow-wrap"))).toBe("anywhere");
  });
});
