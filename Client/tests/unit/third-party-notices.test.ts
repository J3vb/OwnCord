import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ANDROID_GRADLE,
  TextTable,
  buildNotices,
  detectLicense,
  npmPackages,
  packageRoot,
  rustPackages,
  unlistedAndroidLibraries,
  type CargoMetadata,
} from "../../scripts/third-party-notices.mjs";
import { parseNotices } from "../../src/features/settings/thirdPartyNotices";

const MIT =
  "MIT License\n\nCopyright (c) 2024 A\n\nPermission is hereby granted, free of charge, to any person";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notices-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function pkg(
  dir: string,
  json: Record<string, unknown>,
  files: Record<string, string> = {},
): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(json));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe("third-party notices builder", () => {
  it("names the common licences and nothing else", () => {
    expect(detectLicense(MIT)).toBe("MIT");
    expect(detectLicense("Apache License\nVersion 2.0, January 2004")).toBe("Apache-2.0");
    expect(detectLicense("SIL OPEN FONT LICENSE Version 1.1")).toBe("OFL-1.1");
    expect(detectLicense("Additional IP Rights Grant (Patents)")).toBe("");
  });

  it("finds the package of a bundled module, scoped or not, and skips our own sources", () => {
    expect(packageRoot("/c/node_modules/livekit-client/dist/x.mjs")).toBe(
      "/c/node_modules/livekit-client",
    );
    expect(packageRoot("\0/c/node_modules/@scope/pkg/index.js?commonjs")).toBe(
      "/c/node_modules/@scope/pkg",
    );
    expect(packageRoot("C:\\c\\node_modules\\a\\node_modules\\b\\i.js")).toBe(
      "C:/c/node_modules/a/node_modules/b",
    );
    expect(packageRoot("/c/src/main.ts")).toBeNull();
    expect(packageRoot("\0virtual:owncord-notices")).toBeNull();
  });

  it("lists bundled packages with the runtime dependencies they inline, each text once", () => {
    const nm = join(root, "node_modules");
    pkg(
      join(nm, "app-lib"),
      {
        name: "app-lib",
        version: "1.0.0",
        license: "MIT",
        dependencies: { inner: "^1", "@types/x": "1" },
      },
      { LICENSE: MIT },
    );
    pkg(
      join(nm, "app-lib/node_modules/inner"),
      { name: "inner", version: "1.2.0", license: { type: "MIT" } },
      { "LICENSE.md": MIT.replaceAll("\n", "\r\n") },
    );
    pkg(join(nm, "bare"), { name: "bare", version: "2.0.0", license: "MIT OR Apache-2.0" });
    pkg(
      join(nm, "nothing"),
      { name: "nothing", version: "0.1.0", license: "MIT" },
      { "license.js": "code" },
    );
    const table = new TextTable();
    const rows = npmPackages(
      [
        join(nm, "app-lib/dist/a.js"),
        join(nm, "bare/i.js"),
        join(nm, "nothing/i.js"),
        join(root, "src/x.ts"),
      ],
      table,
    );
    expect(rows.map((r) => `${r.name}@${r.version} ${r.license}`)).toEqual([
      "app-lib@1.0.0 MIT",
      "bare@2.0.0 MIT OR Apache-2.0",
      "inner@1.2.0 MIT",
      "nothing@0.1.0 MIT",
    ]);
    const [appLib, bare, inner, nothing] = rows;
    // The same text with other line breaks is one text.
    expect(inner!.texts).toEqual(appLib!.texts);
    // No licence file: an Apache-2.0 option gets the standard text, anything else a note.
    expect(table.texts[bare!.texts[0]!]).toContain("Apache License");
    expect(nothing!.texts).toEqual([]);
    expect(nothing!.note).toMatch(/No licence file/);
  });

  it("lists the crates a target links: normal dependencies, not ours, not build-only", () => {
    const crate = (name: string, files: Record<string, string> = {}) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      return join(dir, "Cargo.toml");
    };
    const meta: CargoMetadata = {
      workspace_members: ["app", "own", "vendored"],
      packages: [
        { id: "app", name: "app", version: "1.0.0", manifest_path: crate("app") },
        { id: "own", name: "own", version: "0.1.0", manifest_path: crate("own") },
        {
          id: "vendored",
          name: "livekit",
          version: "0.10.0",
          license: "Apache-2.0",
          manifest_path: crate("vendor/livekit"),
        },
        {
          id: "serde",
          name: "serde",
          version: "1.0.0",
          license: "MIT OR Apache-2.0",
          source: "registry+https://x",
          manifest_path: crate("serde", { "LICENSE-MIT": MIT }),
        },
        {
          id: "cc",
          name: "cc",
          version: "1.2.0",
          license: "MIT",
          source: "registry+https://x",
          manifest_path: crate("cc", { LICENSE: MIT }),
        },
      ],
      resolve: {
        root: "app",
        nodes: [
          {
            id: "app",
            deps: [
              { pkg: "own", dep_kinds: [{ kind: null }] },
              { pkg: "vendored", dep_kinds: [{ kind: null }] },
              { pkg: "cc", dep_kinds: [{ kind: "build" }] },
            ],
          },
          { id: "own", deps: [{ pkg: "serde", dep_kinds: [{ kind: null }] }] },
          { id: "vendored", deps: [] },
          { id: "serde", deps: [] },
          { id: "cc", deps: [] },
        ],
      },
    };
    const rows = rustPackages(meta, new TextTable());
    expect(rows.map((r) => r.name)).toEqual(["livekit", "serde"]);
    expect(rows[1]!.url).toBe("https://crates.io/crates/serde/1.0.0");
    expect(rows[0]!.texts).toHaveLength(1);
  });

  it("has a notice row for every library the Android app packs", () => {
    expect(unlistedAndroidLibraries(readFileSync(ANDROID_GRADLE, "utf8"))).toEqual([]);
    // A shipped dependency in a shape the list cannot read fails rather than slip past.
    for (const line of ["    api(libs.androidx.core)", "    runtimeOnly('com.example:x:1')"]) {
      expect(() => unlistedAndroidLibraries(line)).toThrow(/unrecognised Android dependency/);
    }
    expect(
      unlistedAndroidLibraries(
        '    implementation("com.example:new:1.0")\n    testImplementation("junit:junit:4")',
      ),
    ).toEqual(["com.example:new"]);
  });

  it("refuses a bundle with no npm package rather than ship an empty list", () => {
    expect(() =>
      buildNotices({ moduleIds: ["/c/src/main.ts"], rust: null, platform: null }),
    ).toThrow(/no npm package/);
  });

  it("reads back what it writes, and refuses anything else", () => {
    const nm = join(root, "node_modules");
    pkg(join(nm, "lib"), { name: "lib", version: "1.0.0", license: "MIT" }, { LICENSE: MIT });
    const built = buildNotices({ moduleIds: [join(nm, "lib/i.js")], rust: null, platform: null });
    const parsed = parseNotices(JSON.stringify(built));
    expect(parsed?.groups.map((g) => g.title)).toEqual(["JavaScript packages", "Other components"]);
    expect(parseNotices("not json")).toBeNull();
    expect(parseNotices(JSON.stringify({ format: 2, groups: [], texts: [] }))).toBeNull();
    expect(
      parseNotices(
        JSON.stringify({ format: 1, groups: [{ title: "x", packages: [{}] }], texts: [] }),
      ),
    ).toBeNull();
  });
});
