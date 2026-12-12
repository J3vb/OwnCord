// The release APK is minified, and the Android plugins are reached by
// reflection: Rust loads each plugin class by name, and a command's arguments
// are read into a class by field name. Tauri's keep rules cover only the
// annotated classes, so the annotations are checked here against the sources.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CLIENT = join(__dirname, "../../..");
const KOTLIN = join(CLIENT, "src-tauri/gen/android/app/src/main/java/com/owncord/client");
const RUST = join(CLIENT, "src-tauri/src");

function filesUnder(dir: string, extension: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(extension))
    .map((entry) => join(dir, entry));
}

const kotlin = filesUnder(KOTLIN, ".kt").map((file) => readFileSync(file, "utf8"));
const rust = filesUnder(RUST, ".rs").map((file) => readFileSync(file, "utf8"));

/** Class names whose declaration carries `annotation` among the annotations
 *  right above it. */
function annotatedClasses(sources: readonly string[], annotation: string): Set<string> {
  const names = new Set<string>();
  const declaration =
    /((?:^[ \t]*@\w+(?:\([^)]*\))?[ \t]*\n)*)^[ \t]*(?:\w+[ \t]+)*class[ \t]+(\w+)/gm;
  for (const source of sources) {
    for (const match of source.matchAll(declaration)) {
      const annotations: string[] = match[1]!.match(/@\w+/g) ?? [];
      if (annotations.includes(`@${annotation}`)) names.add(match[2]!);
    }
  }
  return names;
}

function argumentClasses(sources: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(/\.parseArgs\(\s*(\w+)::class\.java\s*\)/g)) {
      names.add(match[1]!);
    }
  }
  return names;
}

function registeredPlugins(sources: readonly string[]): string[] {
  const names: string[] = [];
  for (const source of sources) {
    // Only a call in code: a quoted copy inside a Rust test string has `\"`.
    for (const match of source.matchAll(
      /register_android_plugin\(\s*"com\.owncord\.client",\s*"(\w+)"\s*\)/g,
    )) {
      names.push(match[1]!);
    }
  }
  return names.toSorted();
}

describe("Android plugin reflection contracts", () => {
  it("reads every command's arguments into an @InvokeArg class", () => {
    const parsed = argumentClasses(kotlin);
    expect(parsed.size).toBeGreaterThan(0);
    const annotated = annotatedClasses(kotlin, "InvokeArg");
    expect([...parsed].filter((name) => !annotated.has(name)).toSorted()).toEqual([]);
  });

  it("loads from Rust only classes marked @TauriPlugin, and every such class", () => {
    const registered = registeredPlugins(rust);
    expect(registered.length).toBeGreaterThan(0);
    expect(new Set(registered).size).toBe(registered.length);
    expect(registered).toEqual([...annotatedClasses(kotlin, "TauriPlugin")].toSorted());
  });

  it("finds the annotation only when it sits on the class itself", () => {
    const source = [
      "@InvokeArg",
      "class Marked {",
      '  var x: String = ""',
      "}",
      "",
      '@Suppress("unused")',
      "@InvokeArg",
      "internal class AlsoMarked",
      "",
      "class Plain {",
      "  @InvokeArg val notTheClass = 1",
      "}",
      "",
      "fun f(invoke: Invoke) { invoke.parseArgs(Plain::class.java); invoke.parseArgs(Marked::class.java) }",
    ].join("\n");
    expect([...annotatedClasses([source], "InvokeArg")].toSorted()).toEqual([
      "AlsoMarked",
      "Marked",
    ]);
    expect([...argumentClasses([source])].toSorted()).toEqual(["Marked", "Plain"]);
  });

  it("reads plugin names from calls, not from quoted copies in tests", () => {
    expect(
      registeredPlugins([
        'api.register_android_plugin("com.owncord.client", "RealPlugin")?;',
        'assert!(s.contains("register_android_plugin(\\"com.owncord.client\\", \\"Quoted\\")"));',
      ]),
    ).toEqual(["RealPlugin"]);
  });
});
