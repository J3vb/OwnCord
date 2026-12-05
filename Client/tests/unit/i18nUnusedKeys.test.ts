import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findUnusedKeys, patternCovers } from "../helpers/i18nCatalogUsage";
import { listSourceFiles, srcDir } from "../helpers/srcAst";

/** Keys the scan cannot see being used, each with the reason. Empty: none needed. */
const ALLOWED_UNUSED: Readonly<Record<string, string>> = {};

const catalogSource = `
export const fooText = defineCatalog("foo", {
  "a.used": "x",
  "a.unused": "y",
  "mode.one": "1",
  "mode.two": "2",
  "deep.x.y": "z",
  title: "T",
});
export const barText = defineCatalog("bar", { "a.used": "x", "a.other": "o" });
`;

const sources = (use: string): Record<string, string> => ({
  "i18n/cat.ts": catalogSource,
  "features/use.ts": `import { fooText as t, barText } from "../i18n/cat";\n${use}`,
});

describe("findUnusedKeys matcher", () => {
  it("fails a planted unused sibling while a template-covered key passes", () => {
    const unused = findUnusedKeys(
      sources(
        't("a.used"); t(`mode.${m}`); t("deep.x.y"); t("title"); barText("a.used"); barText("a.other");',
      ),
    );
    expect(unused).toEqual(["foo:a.unused"]);
  });

  it("does not let a template placeholder span a dot", () => {
    expect(patternCovers({ prefix: "status.", suffix: "" }, "status.idle")).toBe(true);
    expect(patternCovers({ prefix: "status.", suffix: "" }, "status.duration.15m")).toBe(false);
    expect(patternCovers({ prefix: "a.", suffix: ".label" }, "a.b.label")).toBe(true);
    expect(patternCovers({ prefix: "a.", suffix: ".label" }, "a.b.desc")).toBe(false);
  });

  it("judges a key name shared by two catalogs on its own", () => {
    const unused = findUnusedKeys(
      sources(
        't("a.used"); t("a.unused"); t(`mode.${m}`); t("deep.x.y"); t("title"); barText("a.other");',
      ),
    );
    expect(unused).toEqual(["bar:a.used"]);
  });

  it("counts a dotted key carried through a helper, a dotless one only beside its accessor", () => {
    const base = sources(
      't("a.used"); t(`mode.${m}`); t("deep.x.y"); barText("a.used"); barText("a.other");',
    );
    const far = findUnusedKeys({ ...base, "features/other.ts": 'copy("a.unused", "title");' });
    expect(far).toEqual(["foo:title"]);
    const near = findUnusedKeys({
      ...base,
      "features/other.ts":
        'import { fooText } from "../i18n/cat"; const k = { a: "a.unused", b: "title" };',
    });
    expect(near).toEqual([]);
  });
});

describe("i18n catalogs", () => {
  it("has no key that nothing reads", () => {
    const files: Record<string, string> = {};
    for (const file of listSourceFiles()) {
      files[file] = readFileSync(path.join(srcDir, file), "utf8");
    }
    const unused = findUnusedKeys(files).filter((k) => !(k in ALLOWED_UNUSED));
    expect(unused).toEqual([]);
    // Parsing every source file outruns the 2 s default budget.
  }, 30_000);
});
