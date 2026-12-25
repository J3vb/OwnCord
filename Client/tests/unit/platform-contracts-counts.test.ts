// Guard the unchanged count table with registrations and the platform invoke map.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  argumentMismatches,
  commandSignatures,
  documentedCommands,
  documentedCount,
  platformInvokeCalls,
  platformInvokes,
  registeredCommands,
  sentKeys,
  type CommandSignature,
  type SentKey,
} from "../helpers/platform-command-inventory";
import { isInstrumented } from "../helpers/instrumented";
import { editedSource } from "../helpers/rustSerde";
import { repoRoot } from "../helpers/repoRoot";

const clientRoot = path.join(repoRoot, "Client");
function sources(dir: string, extension: RegExp): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => extension.test(entry) && !entry.split(path.sep).includes("target"))
    .map((entry) => path.join(dir, entry));
}
const files = sources(path.join(clientRoot, "src"), /\.(ts|tsx)$/).filter(
  (file) => !/\.(test|d)\.tsx?$/.test(file),
);
const config = ts.readConfigFile(path.join(clientRoot, "tsconfig.json"), ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, clientRoot);
const program = ts.createProgram(files, options);
const inventory = platformInvokeCalls(
  program,
  files.map((file) => program.getSourceFile(file)!),
);
const platform = {
  commands: new Set(inventory.calls.map((call) => call.command)),
  importers: inventory.importers,
};
const rustFiles = sources(path.join(clientRoot, "src-tauri"), /\.rs$/).map((file) => ({
  file,
  text: readFileSync(file, "utf8"),
}));
const rustSources = rustFiles.map((f) => f.text);
const registered = registeredCommands(rustSources);
const signatures = commandSignatures(rustFiles);

// The nightly test-depth run rewrites the sources it exercises, which turns
// an argument object into a union of mutants; only the original is judged.
const invokeCalls = inventory.calls.filter((call) => !isInstrumented(call.file.text));

/** Calls whose argument keys fit none of their command's declarations. */
function argumentDrift(
  sigs: readonly CommandSignature[],
  keysOf: (call: ReturnType<typeof platformInvokeCalls>["calls"][number]) => SentKey[],
): string[] {
  const drift: string[] = [];
  for (const call of invokeCalls) {
    const declared = sigs.filter((sig) => sig.name === call.command);
    if (declared.length === 0) continue;
    const sent = keysOf(call);
    const problems = declared.map((sig) => argumentMismatches(sent, sig));
    if (problems.some((p) => p.length === 0)) continue;
    const where = path.relative(clientRoot, call.file.fileName).replaceAll("\\", "/");
    drift.push(`${call.command} (${where}): ${problems.map((p) => p.join(", ")).join(" | ")}`);
  }
  return drift.toSorted();
}
const doc = readFileSync(path.join(repoRoot, "docs/architecture/platform-contracts.md"), "utf8");

function checkRegistrations(actual: Set<string>, documentation: string): void {
  expect([...actual].sort()).toEqual([...documentedCommands(documentation)].sort());
  expect(documentedCount(documentation, "handlers in `Client/src-tauri/`")).toBe(actual.size);
}

describe("platform-contracts count table matches registrations", () => {
  it("documents the platform invoke map and real imports", () => {
    expect(documentedCount(doc, "importing `@tauri-apps/*`")).toBe(platform.importers);
    expect(documentedCount(doc, "Distinct `invoke` command names")).toBe(platform.commands.size);
    const missing = [...platform.commands].filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
    expect(documentedCount(doc, "TS calls with no matching Rust handler")).toBe(missing.length);
  });

  it("invokes every registered command from the platform layer", () => {
    const uncalled = [...registered].filter((name) => !platform.commands.has(name)).sort();
    expect(uncalled).toEqual([]);
  });

  it("documents exactly the registered names, including conditional handlers", () => {
    checkRegistrations(registered, doc);
  });

  it("rejects an undocumented registration and a documented but unregistered command", () => {
    expect(() =>
      checkRegistrations(
        registeredCommands([...rustSources, "tauri::generate_handler![new_command]"]),
        doc,
      ),
    ).toThrow();
    const removed = new Set(registered);
    removed.delete("get_settings");
    expect(() => checkRegistrations(removed, doc)).toThrow();
  });

  it("rejects a replacement even when the command count stays the same", () => {
    const replaced = new Set(registered);
    replaced.delete("get_settings");
    replaced.add("renamed_settings");
    expect(() => checkRegistrations(replaced, doc)).toThrow();
    expect(() =>
      checkRegistrations(registered, doc.replace("\nget_settings\n", "\nstale_settings\n")),
    ).toThrow();
  });

  it("ignores comments, strings and unregistered declarations", () => {
    checkRegistrations(
      registeredCommands([
        ...rustSources,
        `
      // #[tauri::command] fn comment() {}
      /* tauri::generate_handler![fake] /* nested */ */
      const EXAMPLE: &str = r##"tauri::generate_handler![fake]"##;
      #[tauri::command] fn unregistered() {}
    `,
      ]),
      doc,
    );
  });

  it("parses multiple lists, paths, attributes and duplicates as a union", () => {
    expect(
      [
        ...registeredCommands([
          'tauri::generate_handler![one::first, #[cfg(any(target_os = "linux", feature = "test"))] two::second,]',
          "generate_handler![one::first, third]",
        ]),
      ].sort(),
    ).toEqual(["first", "second", "third"]);
  });

  it("sends every invoke the argument keys its Rust command reads", () => {
    // An empty reading on either side would make the comparison pass vacuously.
    expect(invokeCalls.length).toBeGreaterThan(0);
    expect(signatures.filter((sig) => sig.params.length > 0).length).toBeGreaterThan(0);
    expect(argumentDrift(signatures, (call) => sentKeys(program, call))).toEqual([]);
  });

  it("reads every registered command's parameters", () => {
    const declared = new Set(signatures.map((sig) => sig.name));
    expect([...registered].filter((name) => !declared.has(name)).toSorted()).toEqual([]);
  });

  // Judged through two real call sites; the nightly run may have rewritten them.
  const judged = new Set(invokeCalls.map((call) => call.command));
  const sitesJudged =
    judged.has("save_credential") &&
    judged.has("download_and_install_update") &&
    judged.has("set_call_service");
  // It reads the whole Rust tree again with one edit in it.
  it.skipIf(!sitesJudged)("reports a renamed parameter on either side", { timeout: 10_000 }, () => {
    const renamed = signatures.map((sig) =>
      sig.name === "save_credential"
        ? {
            ...sig,
            params: sig.params.map((p) =>
              p.key === "clearPassword" ? { ...p, key: "forgetPassword" } : p,
            ),
          }
        : sig,
    );
    expect(argumentDrift(renamed, (call) => sentKeys(program, call))).toEqual([
      expect.stringMatching(
        /^save_credential \(src\/platform\/desktop\/credentials\.ts\): sends clearPassword, which is no parameter$/,
      ),
    ]);
    // An Option<_> parameter may be left out; a required one may not.
    const without = (name: string) =>
      argumentDrift(signatures, (call) =>
        call.command === "download_and_install_update"
          ? sentKeys(program, call).filter((k) => k.name !== name)
          : sentKeys(program, call),
      );
    expect(without("expectedVersion")).toEqual([]);
    expect(without("serverUrl")).toEqual([
      expect.stringMatching(/never sends required serverUrl.*\|.*never sends required serverUrl/),
    ]);
    const misspelt = argumentDrift(signatures, (call) =>
      sentKeys(program, call).map((k) =>
        call.command === "download_and_install_update" && k.name === "expectedVersion"
          ? { ...k, name: "expected_version" }
          : k,
      ),
    );
    expect(misspelt).toEqual([expect.stringContaining("download_and_install_update")]);
    // A field of a struct argument is judged by its own key.
    const nested = commandSignatures(
      rustFiles.map((f) =>
        f.file.endsWith("call_service.rs")
          ? {
              ...f,
              text: editedSource(
                f.text,
                "    mic_label: Option<String>,\n    leave",
                "    mic_text: Option<String>,\n    leave",
              ),
            }
          : f,
      ),
    );
    expect(argumentDrift(nested, (call) => sentKeys(program, call))).toEqual([
      "set_call_service (src/platform/desktop/callServiceHost.ts): sends face.micLabel, which is no parameter",
    ]);
  });

  it("pins the measurement to a commit", () => {
    expect(doc.match(/^\*\*Measured against:\*\* (.+)$/m)?.[1]?.trim()).toBeTruthy();
  });
});

function fixtureProgram(source: string) {
  const root = path.join(clientRoot, "inventory-fixture.ts");
  const sdk = path.join(clientRoot, "node_modules/@tauri-apps/api/core.d.ts");
  const virtual = new Map([
    [root, source],
    [
      sdk,
      "export declare function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;",
    ],
  ]);
  // Binding fixtures need the SDK signature and Promise types, not DOM/Node.
  const fixtureOptions = { ...options, lib: ["lib.es5.d.ts"], types: [] };
  const host = ts.createCompilerHost(fixtureOptions);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => {
    const text = virtual.get(name);
    return text === undefined
      ? getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile)
      : ts.createSourceFile(name, text, languageVersion, true);
  };
  host.resolveModuleNames = (names) =>
    names.map((name) =>
      name === "@tauri-apps/api/core"
        ? {
            resolvedFileName: sdk,
            extension: ts.Extension.Dts,
            isExternalLibraryImport: true,
          }
        : undefined,
    );
  const fixture = ts.createProgram([root], fixtureOptions, host);
  return { program: fixture, files: [fixture.getSourceFile(root)!] };
}

function invokeFixture(source: string) {
  const { program: fixture, files: roots } = fixtureProgram(source);
  return platformInvokes(fixture, roots);
}

describe("platform invoke map parser", () => {
  it("follows imports, lazy helpers, assignments and typed callbacks independent of wrapper names", () => {
    const source = `
      import { invoke as send } from "@tauri-apps/api/core";
      import * as core from "@tauri-apps/api/core";
      const service = {
        settings: () => send<Record<string, unknown>>("get_settings"),
        save: () => core.invoke("save_settings"),
      };
      async function loadNative(): Promise<((cmd: string) => Promise<unknown>) | null> {
        const { invoke: native } = await import("@tauri-apps/api/core");
        return native;
      }
      async function credential() {
        const renamed = await loadNative();
        return renamed!("load_credential");
      }
      let socket: ((cmd: string) => Promise<unknown>) | null = null;
      async function connect() {
        const host = await import("@tauri-apps/api/core");
        socket = host.invoke;
        return socket("ws_connect");
      }
      type NativeCall = (typeof import("@tauri-apps/api/core"))["invoke"];
      function broker(ask: (native: NativeCall) => Promise<unknown>) { return ask(send); }
      broker(native => native<ArrayBuffer>("external_image"));
    `;
    const actual = invokeFixture(source);
    expect([...actual.commands].sort()).toEqual([
      "external_image",
      "get_settings",
      "load_credential",
      "save_settings",
      "ws_connect",
    ]);
    expect(actual.importers).toBe(1);
    expect(
      invokeFixture(
        source.replaceAll("send", "renamedBinding").replaceAll("loadNative", "anotherHelper"),
      ),
    ).toEqual(actual);
  });

  it("follows lazy factories written as arrows, function expressions and methods", () => {
    const source = `
      const loadArrow = async () => {
        const { invoke: n } = await import("@tauri-apps/api/core");
        return n;
      };
      const loadConcise = async () => (await import("@tauri-apps/api/core")).invoke;
      const loadExpr = async function () {
        const { invoke: n } = await import("@tauri-apps/api/core");
        return n;
      };
      const svc = {
        async load() {
          const { invoke: n } = await import("@tauri-apps/api/core");
          return n;
        },
      };
      async function run() {
        (await loadArrow())("arrow_cmd");
        (await loadConcise())("concise_cmd");
        (await loadExpr())("expr_cmd");
        (await svc.load())("method_cmd");
      }
    `;
    expect([...invokeFixture(source).commands].sort()).toEqual([
      "arrow_cmd",
      "concise_cmd",
      "expr_cmd",
      "method_cmd",
    ]);
  });

  it("ignores returns that belong to a nested function inside the factory", () => {
    const source = `
      import { invoke } from "@tauri-apps/api/core";
      const factory = () => {
        const nested = () => {
          return invoke;
        };
        void nested;
        return (cmd: string) => cmd;
      };
      factory()("not_a_command");
    `;
    expect(invokeFixture(source).commands.size).toBe(0);
  });

  it("ignores commented-out imports, calls, strings and unrelated functions named invoke", () => {
    const source = `
      // import { invoke } from "@tauri-apps/api/core";
      // invoke("comment_only");
      /* invoke<Record<string, unknown>>("block_comment"); */
      const example = 'invoke("string_example")';
      function invoke(command: string) { return command; }
      invoke("unrelated");
    `;
    expect(invokeFixture(source)).toEqual({ commands: new Set(), importers: 0 });
    const binding = 'import { invoke as native } from "@tauri-apps/api/core"; native("real");';
    expect(invokeFixture(binding + '\n// native("comment_only");')).toEqual(invokeFixture(binding));
  });

  it("reads the keys of object values, arrays of objects and conditional members", () => {
    const { program: fixture, files: roots } = fixtureProgram(`
      import { invoke } from "@tauri-apps/api/core";
      interface Face { readonly mic: string; readonly label?: string }
      declare const on: boolean;
      declare const face: Face;
      declare const rec: Record<string, unknown>;
      invoke("c", {
        face,
        maybe: on ? face : undefined,
        notes: [{ at: 1 }],
        mixed: on ? { a: 1 } : { a: 2, b: 3 },
        rec,
        n: 1,
      });
    `);
    const [call] = platformInvokeCalls(fixture, roots).calls;
    const faceKeys = [
      { name: "mic", optional: false },
      { name: "label", optional: true },
    ];
    expect(sentKeys(fixture, call!)).toEqual([
      { name: "face", optional: false, children: faceKeys },
      { name: "maybe", optional: false, children: faceKeys },
      { name: "notes", optional: false, children: [{ name: "at", optional: false }] },
      {
        name: "mixed",
        optional: false,
        children: [
          { name: "a", optional: false },
          { name: "b", optional: true },
        ],
      },
      // A lib type such as Record has no keys to compare.
      { name: "rec", optional: false },
      { name: "n", optional: false },
    ]);
  });

  it("rejects dynamic command names instead of silently undercounting them", () => {
    expect(() =>
      invokeFixture(
        'import { invoke } from "@tauri-apps/api/core"; const command = location.hash; invoke(command);',
      ),
    ).toThrow("Nonliteral platform command");
  });
});

const face = (children?: SentKey[]): SentKey => ({ name: "face", optional: false, children });

describe("command parameter reader", () => {
  it("keys parameters in camelCase, marks Option<_> optional and leaves out injected ones", () => {
    const [sig] = commandSignatures([
      `
      /// Saves it.
      #[tauri::command(async)]
      #[allow(clippy::too_many_arguments)]
      pub async fn save_thing<R: Runtime>(
          app: AppHandle<R>,
          state: tauri::State<'_, Store>,
          window: tauri::WebviewWindow,
          mut user_id: u64,
          clear_password: Option<bool>,
          items: Vec<(String, Option<u8>)>,
      ) -> Result<(), String> { Ok(()) }
      `,
    ]);
    expect(sig).toEqual({
      name: "save_thing",
      params: [
        { key: "userId", optional: false },
        { key: "clearPassword", optional: true },
        { key: "items", optional: false },
      ],
      rawBody: false,
    });
  });

  it("lists each cfg declaration, marks raw-body commands and ignores comments and strings", () => {
    const sigs = commandSignatures([
      `
      #[cfg(windows)] #[tauri::command] fn idle() -> u64 { 0 }
      #[cfg(target_os = "android")] #[tauri::command] async fn idle(app: AppHandle) -> u64 { 0 }
      #[tauri::command] async fn upload(app: AppHandle, request: Request<'_>) {}
      // #[tauri::command] fn commented(x: u8) {}
      const S: &str = "#[tauri::command] fn quoted(x: u8) {}";
      `,
    ]);
    expect(sigs).toEqual([
      { name: "idle", params: [], rawBody: false },
      { name: "idle", params: [], rawBody: false },
      { name: "upload", params: [], rawBody: true },
    ]);
  });

  it("refuses a command that renames its keys", () => {
    expect(() =>
      commandSignatures(['#[tauri::command(rename_all = "snake_case")] fn f(a_b: u8) {}']),
    ).toThrow("rename_all");
  });

  it("judges the keys of a struct argument under its dotted path", () => {
    const sig: CommandSignature = {
      name: "c",
      params: [
        {
          key: "face",
          optional: false,
          fields: [
            { key: "mic", optional: false },
            { key: "label", optional: true },
          ],
        },
        { key: "odd", optional: true, unreadable: "a tuple or unit struct" },
      ],
      rawBody: false,
    };
    expect(argumentMismatches([face([{ name: "mic", optional: false }])], sig)).toEqual([]);
    expect(argumentMismatches([face([{ name: "micText", optional: false }])], sig)).toEqual([
      "sends face.micText, which is no parameter",
      "never sends required face.mic",
    ]);
    expect(argumentMismatches([face()], sig)).toEqual(["sends face without readable keys"]);
    expect(
      argumentMismatches(
        [face([{ name: "mic", optional: false }]), { name: "odd", optional: true }],
        sig,
      ),
    ).toEqual(["cannot read the fields of odd: a tuple or unit struct"]);
  });

  it("judges a call against a declaration", () => {
    const sig: CommandSignature = {
      name: "c",
      params: [
        { key: "host", optional: false },
        { key: "extra", optional: true },
      ],
      rawBody: false,
    };
    expect(argumentMismatches([{ name: "host", optional: false }], sig)).toEqual([]);
    expect(argumentMismatches([{ name: "host", optional: true }], sig)).toEqual([
      "may omit required host",
    ]);
    expect(
      argumentMismatches(
        [
          { name: "host", optional: false },
          { name: "other", optional: false },
        ],
        sig,
      ),
    ).toEqual(["sends other, which is no parameter"]);
    expect(argumentMismatches([], sig)).toEqual(["never sends required host"]);
    expect(argumentMismatches([{ name: "x", optional: false }], { ...sig, rawBody: true })).toEqual(
      [],
    );
  });
});
