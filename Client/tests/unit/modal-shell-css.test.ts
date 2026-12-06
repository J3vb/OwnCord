// The shared dialog shell lives in login.css, outside app.css, so this parses
// that file with Lightning CSS and checks that a tall dialog scrolls its body
// between a fixed header and footer instead of pushing the actions off screen.
// The connect page's brand rules live there too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "lightningcss";
import { describe, expect, it } from "vitest";

const MEDIA_BLOCK = /@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g;
const full = transform({
  filename: "login.css",
  code: readFileSync(join(process.cwd(), "src/styles/login.css")),
  minify: true,
}).code.toString();
// Only the top-level rules: drop every @media block.
const css = full.replace(MEDIA_BLOCK, "");
/** The phone layout's blocks (PHONE_LAYOUT_QUERY, as Lightning CSS prints it). */
const phone = [...full.matchAll(MEDIA_BLOCK)]
  .map((m) => m[0])
  .filter((b) =>
    b.startsWith(
      "@media (pointer:coarse) and (width<=899px),(pointer:coarse) and (height<=499px){",
    ),
  )
  .join("");

/** The declarations of every top-level rule whose selector list includes `selector`. */
function declarations(selector: string): string {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.split(",").includes(selector)) out.push(m[2]!);
  }
  return out.join(";");
}

describe("the shared modal shell", () => {
  it("lays the dialog out as a column capped below the window height", () => {
    const modal = declarations(".modal");
    expect(modal).toContain("display:flex");
    expect(modal).toContain("flex-direction:column");
    expect(modal).toContain("max-height:80vh");
  });

  it("scrolls the body and keeps the header and footer in view", () => {
    const body = declarations(".modal-body");
    expect(body).toContain("min-height:0");
    expect(body).toContain("overflow-y:auto");
    expect(declarations(".modal-footer")).toContain("flex:none");
    expect(declarations(".modal-header")).toContain("flex:none");
  });
});

describe("the connect page brand block", () => {
  it("hides the form's logo and name at every width when the server panel shows them", () => {
    for (const part of [".oc-logo-stack", "h1"]) {
      expect(declarations(`.connect-page:has(.server-panel) .form-logo ${part}`)).toContain(
        "display:none",
      );
    }
  });

  it("leaves the form's logo alone on a page without the server panel", () => {
    expect(declarations(".form-logo .oc-logo-stack")).toBe("");
    expect(declarations(".form-logo h1")).not.toContain("display:none");
  });
});

describe("the keyboard on a phone", () => {
  it("sizes the connect page from #app, which follows the keyboard-aware --app-height", () => {
    expect(declarations(".connect-page")).toContain("height:100%");
    expect(declarations(".connect-page")).not.toContain("vh");
  });

  it("has a phone dialog overlay follow --app-height, so the keyboard lifts the dialog", () => {
    expect(phone).toContain(".modal-overlay{height:var(--app-height,100dvh);bottom:auto}");
    expect(phone).toContain(".modal{max-height:80%}");
  });

  it("leaves the desktop overlay and dialog cap as they were", () => {
    expect(declarations(".modal-overlay")).toContain("inset:0");
    expect(declarations(".modal-overlay")).not.toContain("app-height");
    expect(declarations(".modal")).toContain("max-height:80vh");
  });
});
