// The nightly mutation run copies Client/ alone into a sandbox
// (Client/.stryker-tmp/sandbox-*) and runs the unit suite there. A relative
// import that climbs out of Client/ resolves to nothing in that copy, so the
// importing test fails Stryker's initial run and takes every shard down with
// it. Shared code that root scripts/ also needs lives in Client/ and root
// scripts import it from there.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CLIENT = resolve(__dirname, "../..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".stryker-tmp",
  "dist",
  "src-tauri",
  "coverage",
  "reports",
]);
const CODE = /\.(?:[cm]?[jt]s|tsx)$/;

function codeFiles(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) codeFiles(path, out);
    else if (CODE.test(entry.name)) out.push(path);
  }
  return out;
}

function importsLeavingClient(file: string, text: string): string[] {
  return ts
    .preProcessFile(text, true, true)
    .importedFiles.map((i) => i.fileName)
    .filter(
      (spec) =>
        spec.startsWith(".") && relative(CLIENT, resolve(dirname(file), spec)).startsWith(".."),
    );
}

describe("Client code imports nothing outside Client/", () => {
  it("finds an import that climbs out of Client/", () => {
    const file = join(CLIENT, "scripts", "x.mjs");
    expect(importsLeavingClient(file, 'import { a } from "../../scripts/checks/y.mjs";')).toEqual([
      "../../scripts/checks/y.mjs",
    ]);
    expect(
      importsLeavingClient(file, 'export * from "../../y.mjs";\nawait import("../../z.mjs");'),
    ).toEqual(["../../y.mjs", "../../z.mjs"]);
    expect(
      importsLeavingClient(file, 'import { a } from "./y.mjs";\nimport b from "../src/b";'),
    ).toEqual([]);
    expect(importsLeavingClient(file, "const s = 'import(\"../../z.mjs\")';")).toEqual([]);
  });

  it("holds for every source, script, test and config file", { timeout: 60_000 }, () => {
    const files = ["src", "scripts", "tests"].flatMap((d) => codeFiles(join(CLIENT, d), []));
    for (const name of readdirSync(CLIENT)) if (CODE.test(name)) files.push(join(CLIENT, name));
    expect(files.length).toBeGreaterThan(1000);
    const offenders = files.flatMap((f) =>
      importsLeavingClient(f, readFileSync(f, "utf8")).map(
        (spec) => `${relative(CLIENT, f)}: ${spec}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
