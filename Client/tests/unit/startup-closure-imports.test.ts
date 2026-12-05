/**
 * The sign-in screen loads only main.ts's static import closure. The
 * connection diagnostics (and through them the audio pipeline and the LiveKit
 * SDK) load with the Settings panel that runs them: main.ts hands them its
 * clients through diagnosticsClients.ts and never imports them, eagerly or
 * lazily.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const SRC = resolve(__dirname, "../../src");
const ALIASES: Record<string, string> = {
  "@lib/": "lib/",
  "@stores/": "stores/",
  "@pages/": "pages/",
  "@styles/": "styles/",
};

/** Value imports and re-exports of one file; `import type` and `import()` are not edges. */
function valueSpecifiers(source: string): string[] {
  const specs: string[] = [];
  for (const m of source.matchAll(/^(import|export)\s+([^;]*?)\s+from\s+"([^"]+)";/gms)) {
    const clause = m[2]!;
    if (/^type\b/.test(clause)) continue;
    const named = /^\{([^}]*)\}$/.exec(clause.trim());
    if (named && named[1]!.split(",").every((part) => /^\s*(type\b.*)?$/.test(part))) continue;
    specs.push(m[3]!);
  }
  for (const m of source.matchAll(/^import\s+"([^"]+)";/gm)) specs.push(m[1]!);
  return specs;
}

function resolveSpecifier(from: string, spec: string): string | null {
  const alias = Object.keys(ALIASES).find((prefix) => spec.startsWith(prefix));
  let base: string;
  if (alias !== undefined) base = resolve(SRC, ALIASES[alias] + spec.slice(alias.length));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return `package:${spec}`;
  for (const file of [base, `${base}.ts`, `${base}/index.ts`]) {
    if (file.endsWith(".ts") && existsSync(file)) return file;
  }
  return null; // CSS and other assets
}

function staticClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.startsWith("package:")) continue;
    for (const spec of valueSpecifiers(readFileSync(file, "utf8"))) {
      const target = resolveSpecifier(file, spec);
      if (target !== null && !seen.has(target)) queue.push(target);
    }
  }
  return new Set([...seen].map((f) => (f.startsWith("package:") ? f : relative(SRC, f))));
}

describe("the sign-in screen's code", () => {
  const closure = staticClosure(resolve(SRC, "main.ts"));

  it("counts value imports and skips type-only ones, which load no code", () => {
    const source = [
      'import type { A } from "./typeOnly";',
      'import { type B, type C } from "./namedTypes";',
      'import { type D, e } from "./mixed";',
      'import {\n  f,\n  g,\n} from "./multiLine";',
      'export { h } from "./reexport";',
      'import "./sideEffect";',
      'const lazy = () => import("./lazy");',
    ].join("\n");
    expect(valueSpecifiers(source).sort()).toEqual(
      ["./mixed", "./multiLine", "./reexport", "./sideEffect"].sort(),
    );
  });

  it("reaches the modules main.ts imports, as a check that the walk works", () => {
    expect(closure).toContain("features/connection/diagnosticsClients.ts");
    expect(closure).toContain("app/startup.ts");
    expect(closure.size).toBeGreaterThan(100);
  });

  it("holds neither the connection diagnostics nor the voice stack", () => {
    const offenders = [...closure].filter(
      (file) =>
        file === "features/connection/connectionDiagnostics.ts" ||
        file === "lib/voice/audioPipeline.ts" ||
        file.startsWith("package:livekit-client"),
    );
    expect(offenders).toEqual([]);
  });

  it("main.ts does not load the connection diagnostics, not even lazily", () => {
    const main = readFileSync(resolve(SRC, "main.ts"), "utf8");
    expect(main).not.toMatch(/connectionDiagnostics/);
  });
});
