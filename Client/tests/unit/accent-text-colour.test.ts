// --accent is a fill and focus-ring colour; text in the accent is --accent-text,
// which keeps 4.5:1 on every surface. The stylesheets hold that rule
// (deck-fragment-policy.test.ts); this holds it for colours set from TypeScript.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isInstrumented, withoutSandboxHeader } from "../helpers/instrumented";

const srcDir = path.resolve(__dirname, "../../src");

/** `el.style.color = "var(--accent)"`, `setProperty("color", "var(--accent)")`,
 *  and `color: var(--accent)` in an inline style string or a style object. */
const ACCENT_AS_TEXT = [
  /\.color\s*=\s*["'`][^"'`]*var\(--accent\)/g,
  /setProperty\(\s*["'`]color["'`]\s*,\s*["'`][^"'`]*var\(--accent\)/g,
  /(?<![\w-])color["']?\s*:\s*["'`]?\s*var\(--accent\)/g,
];

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return productionFiles(full);
    const isSource = entry.name.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(entry.name);
    return isSource ? [full] : [];
  });
}

function accentTextSites(text: string): string[] {
  return ACCENT_AS_TEXT.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => m[0]));
}

describe("accent as a text colour in TypeScript", () => {
  it("is found in every form it can be written in", () => {
    expect(accentTextSites('el.style.color = "var(--accent)";')).toHaveLength(1);
    expect(accentTextSites("el.style.setProperty('color', 'var(--accent)');")).toHaveLength(1);
    expect(accentTextSites('style: "font-size: 11px; color: var(--accent);"')).toHaveLength(1);
    expect(accentTextSites('{ color: "var(--accent)" }')).toHaveLength(1);
  });

  it("is not confused with the accent as a fill or edge, or with --accent-text", () => {
    expect(accentTextSites('el.style.borderColor = "var(--accent)";')).toEqual([]);
    expect(
      accentTextSites('style: "border-color: var(--accent); background: var(--accent)"'),
    ).toEqual([]);
    expect(accentTextSites('el.style.color = "var(--accent-text)";')).toEqual([]);
    expect(accentTextSites('style: "color: var(--accent-hover)"')).toEqual([]);
  });

  it("appears nowhere in production code", () => {
    const found: Record<string, string[]> = {};
    for (const file of productionFiles(srcDir)) {
      const text = withoutSandboxHeader(readFileSync(file, "utf8"));
      if (isInstrumented(text)) continue;
      const sites = accentTextSites(text);
      if (sites.length > 0) found[path.relative(srcDir, file).split(path.sep).join("/")] = sites;
    }
    expect(found).toEqual({});
  });
});
