// coverage-floor.json feeds vitest's coverage thresholds through
// scripts/coverage-floors.mjs. vitest itself ignores a threshold that is not a
// number and passes a glob that matches nothing, so the loader has to reject
// both; these tests pin that, and that the committed file loads.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  coverageThresholds,
  loadCoverageThresholds,
  METRICS,
  sourceFilesFor,
} from "../../scripts/coverage-floors.mjs";

// vitest runs from Client/; import.meta.url is not a file: URL under jsdom.
const FLOOR_URL = pathToFileURL(resolve(process.cwd(), "coverage-floor.json"));
const FULL = { statements: 90, branches: 80, functions: 85, lines: 95 };

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "coverage-floors-"));
  mkdirSync(join(root, "src", "net"), { recursive: true });
  writeFileSync(join(root, "src", "net", "ws.ts"), "export {};\n");
  writeFileSync(join(root, "src", "net", "only.test.ts"), "export {};\n");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function floors(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { aggregate: 95, branches: 90, functions: 93, lines: 96, ...extra };
}

describe("committed coverage-floor.json", () => {
  const raw = JSON.parse(readFileSync(FLOOR_URL, "utf8")) as Record<string, unknown>;
  const thresholds = loadCoverageThresholds(FLOOR_URL);

  it("maps aggregate to the statements threshold coverage-floor.sh also checks", () => {
    expect(thresholds.statements).toBe(raw.aggregate);
  });

  it("has a floor for every metric and keeps every glob it lists", () => {
    for (const metric of METRICS) expect(typeof thresholds[metric]).toBe("number");
    const globs = Object.keys(raw.globs as object);
    expect(globs.length).toBeGreaterThan(0);
    for (const glob of globs)
      expect(Object.keys(thresholds[glob] as object).toSorted()).toEqual(METRICS.toSorted());
  });
});

describe("coverageThresholds", () => {
  it("passes valid floors through, with glob entries beside the totals", () => {
    const out = coverageThresholds(floors({ globs: { "src/net/**": FULL } }), root);
    expect(out).toEqual({
      statements: 95,
      branches: 90,
      functions: 93,
      lines: 96,
      "src/net/**": FULL,
    });
  });

  it.each([
    ["a missing total", { lines: undefined }, /lines must be a number/],
    ["a string floor", { branches: "90" }, /branches must be a number/],
    ["a negative floor", { functions: -1 }, /functions must be a number/],
    ["a floor above 100", { aggregate: 100.5 }, /aggregate must be a number/],
    ["globs as an array", { globs: [] }, /"globs" must be an object/],
  ])("rejects %s", (_name, extra, message) => {
    expect(() => coverageThresholds(floors(extra), root)).toThrow(message);
  });

  it("rejects a glob entry that leaves a metric out", () => {
    const { lines: _lines, ...partial } = FULL;
    expect(() => coverageThresholds(floors({ globs: { "src/net/**": partial } }), root)).toThrow(
      /globs\["src\/net\/\*\*"\]\.lines must be a number/,
    );
  });

  it("rejects a glob entry with a misspelt metric", () => {
    expect(() =>
      coverageThresholds(floors({ globs: { "src/net/**": { ...FULL, line: 1 } } }), root),
    ).toThrow(/unknown keys: line/);
  });

  it("rejects a glob that matches no file, as after a rename", () => {
    expect(() => coverageThresholds(floors({ globs: { "src/gone/*.ts": FULL } }), root)).toThrow(
      /matches no source file/,
    );
  });

  it("rejects a glob that matches only test files", () => {
    expect(sourceFilesFor("src/net/only*.ts", root)).toEqual([]);
    expect(() => coverageThresholds(floors({ globs: { "src/net/only*.ts": FULL } }), root)).toThrow(
      /matches no source file/,
    );
  });
});
