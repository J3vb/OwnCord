// The Rust side hands each Android plugin command a serde payload, and the
// Kotlin side reads it into an @InvokeArg class by property name; a key that
// matches no property is dropped without an error. Both sides are read from
// source here, so every call is judged without a list to keep up to date.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  kotlinArgClasses,
  kotlinPlugins,
  kotlinTokens,
  pluginArgumentDrift,
  rustPluginCalls,
  type PluginCall,
} from "../../helpers/androidPluginArgs";
import { editedSource, type RustFile, type SerdeStruct } from "../../helpers/rustSerde";

const CLIENT = join(__dirname, "../../..");
const KOTLIN = join(CLIENT, "src-tauri/gen/android/app/src/main/java");
const RUST = join(CLIENT, "src-tauri/src");

function read(dir: string, extension: string): RustFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(extension))
    .map((entry) => ({ file: join(dir, entry), text: readFileSync(join(dir, entry), "utf8") }));
}

const rustFiles = read(RUST, ".rs");
const kotlin = read(KOTLIN, ".kt").map((f) => f.text);
const { calls, structs } = rustPluginCalls(rustFiles);
const plugins = kotlinPlugins(kotlin);
const classes = kotlinArgClasses(kotlin);

interface RustSide {
  readonly calls: readonly PluginCall[];
  readonly structs: readonly SerdeStruct[];
}
const drift = (rust: RustSide = { calls, structs }, sources: readonly string[] = kotlin) =>
  pluginArgumentDrift(rust.calls, kotlinPlugins(sources), kotlinArgClasses(sources), rust.structs);

describe("Rust to Kotlin plugin arguments", () => {
  it("reads calls, commands and argument classes from the sources", () => {
    expect(calls.length).toBeGreaterThan(0);
    expect(plugins.size).toBeGreaterThan(0);
    expect(classes.size).toBeGreaterThan(0);
    // Every Kotlin command that reads arguments is reached by a Rust call.
    expect(new Set(calls.map((c) => c.plugin))).toEqual(new Set(plugins.keys()));
  });

  it("sends every plugin command the keys its argument class reads", () => {
    expect(pluginArgumentDrift(calls, plugins, classes, structs)).toEqual([]);
  });

  // Each case reads the whole Rust tree again with one edit in it.
  const REREAD = { timeout: 10_000 };

  it("names the plugin, command and key when either side renames a key", REREAD, () => {
    const kotlinRenamed = kotlin.map((text) =>
      text.includes("class SetCallArgs")
        ? editedSource(text, "var micLabel:", "var micText:")
        : text,
    );
    expect(drift(undefined, kotlinRenamed)).toEqual([
      "CallServicePlugin.setCall: sends micLabel, which SetCallArgs does not read",
    ]);
    expect(
      drift(withRust("exit_info.rs", "    log_file: String,", "    log_path: String,")),
    ).toEqual(["ExitInfoPlugin.start: sends logPath, which StartArgs does not read"]);
    // A key inside a nested argument class, here the push ring's text.
    expect(
      drift(withRust("push.rs", "    accept_label: String,", "    accept_text: String,")),
    ).toEqual(["PushPlugin.register: sends ring.acceptText, which ShowRingArgs does not read"]);
  });

  it("reports a required property no call sends and a command no call reaches", REREAD, () => {
    const kotlinRequired = kotlin.map((text) =>
      text.includes("class StartArgs")
        ? editedSource(
            text,
            'var logFile: String = ""',
            "lateinit var logFile: String\n  lateinit var level: String",
          )
        : text,
    );
    expect(drift(undefined, kotlinRequired)).toEqual([
      "ExitInfoPlugin.start: never sends required level",
    ]);
    expect(
      drift(withRust("idle_android.rs", '("follow", FollowArgs', '("followMe", FollowArgs')),
    ).toEqual([
      "IdlePlugin.follow: never called from Rust",
      "IdlePlugin.followMe: no such @Command",
    ]);
  });
});

function withRust(file: string, from: string, to: string): RustSide {
  return rustPluginCalls(
    rustFiles.map((f) =>
      f.file.endsWith(file) ? { ...f, text: editedSource(f.text, from, to) } : f,
    ),
  );
}

const PLUGIN = (body: string) => `
  @TauriPlugin
  class DemoPlugin(private val activity: Activity) : Plugin(activity) {
    ${body}
  }
`;

describe("Kotlin plugin reader", () => {
  it("skips comments, strings, templates, raw strings and backticked names", () => {
    expect(
      kotlinTokens(`
        /* outer /* nested */ still comment */ val a = "x \\" \${b.c { "}" }} y" // tail
        val raw = """ "quoted" \${d} """ ; val \`odd name\` = 'q'
      `),
    ).toEqual(["val", "a", "=", '"', "val", "raw", "=", '"', ";", "val", "odd name", "=", '"']);
  });

  it("reads argument classes: lateinit is required, private and JSON-renamed ones are refused or skipped", () => {
    const parsed = kotlinArgClasses([
      `
      @Suppress("unused")
      @InvokeArg
      internal class Args {
        lateinit var path: String
        var label: String? = null // optional
        private var cache: String = ""
        fun helper(): String { var local: String = ""; return local }
      }
      @InvokeArg class Renamed { @field:JsonProperty("x") var y: String = "" }
      @InvokeArg class Ctor(val a: String)
      class NotAnArg { lateinit var z: String }
      `,
    ]);
    expect(parsed.get("Args")).toEqual({
      name: "Args",
      fields: [
        { name: "path", required: true, type: "String" },
        { name: "label", required: false, type: "String" },
      ],
    });
    expect(parsed.get("Renamed")?.unsupported).toContain("JsonProperty");
    expect(parsed.get("Ctor")?.unsupported).toContain("constructor");
    expect(parsed.has("NotAnArg")).toBe(false);
  });

  it("reads each @Command and the class it parses, and refuses what it cannot follow", () => {
    const plugin = kotlinPlugins([
      PLUGIN(`
        @Command fun one(invoke: Invoke) { val args = invoke.parseArgs(OneArgs::class.java) }
        @Command override fun registerListener(invoke: Invoke) { super.registerListener(invoke) }
        @Command fun plain(invoke: Invoke) { invoke.resolve() }
        fun notACommand() { }
      `),
    ]).get("DemoPlugin")!;
    expect([...plugin.commands.values()]).toEqual([
      { name: "one", argsClass: "OneArgs", inherited: false },
      { name: "registerListener", argsClass: undefined, inherited: true },
      { name: "plain", argsClass: undefined, inherited: false },
    ]);
    expect(() =>
      kotlinPlugins([PLUGIN("fun helper(invoke: Invoke) { invoke.parseArgs(A::class.java) }")]),
    ).toThrow("outside a @Command");
    expect(() =>
      kotlinPlugins([PLUGIN("@Command fun raw(invoke: Invoke) { invoke.getArgs() }")]),
    ).toThrow("raw arguments");
  });
});

const readDemo = (text: string) => rustPluginCalls([{ file: "src/demo.rs", text }]).calls;
const DEMO_HEAD = `
  fn init() { api.register_android_plugin("com.owncord.client", "DemoPlugin")?; }
  #[derive(Serialize)] #[serde(rename_all = "camelCase")] struct OneArgs { some_key: u8 }
`;
const summary = (read: readonly PluginCall[]) =>
  read.map(
    (c) => `${c.plugin}.${c.method}:${c.payload.kind === "struct" ? c.payload.struct.name : "()"}`,
  );

describe("Rust plugin call reader", () => {
  it("follows direct calls, forwarders, locals and parameters to the payload struct", () => {
    expect(
      summary(
        readDemo(`${DEMO_HEAD}
        fn make() -> OneArgs { OneArgs { some_key: 1 } }
        async fn run<T>(app: &AppHandle, command: &str, args: impl Serialize) -> Result<T, String> {
            app.state::<H>().0.run_mobile_plugin_async(command, args).await
        }
        async fn a(h: &H) { h.0.run_mobile_plugin_async::<Value>("direct", OneArgs { some_key: 1 }).await; }
        async fn b(app: &AppHandle) { run::<Value>(&app, "unit", ()).await; }
        async fn c(app: &AppHandle) { let args = make(); run(&app, "viaFn", args).await; }
        async fn d(app: &AppHandle, given: OneArgs) { run(&app, "viaParam", given).await; }
        // run(&app, "commented", ()) is not a call.
        `),
      ),
    ).toEqual([
      "DemoPlugin.direct:OneArgs",
      "DemoPlugin.unit:()",
      "DemoPlugin.viaFn:OneArgs",
      "DemoPlugin.viaParam:OneArgs",
    ]);
  });

  it("refuses a call it cannot read instead of skipping it", () => {
    expect(() =>
      readDemo(`${DEMO_HEAD} fn a(h: &H, m: &str) { h.0.run_mobile_plugin(m.trim(), ()); }`),
    ).toThrow("not a literal");
    expect(() =>
      readDemo(`${DEMO_HEAD} fn a(h: &H) { h.0.run_mobile_plugin("x", json!({ "k": 1 })); }`),
    ).toThrow("cannot read the payload");
    expect(() =>
      readDemo(
        `${DEMO_HEAD} fn run(h: &H, command: &str, args: OneArgs) { h.0.run_mobile_plugin(command, args) }`,
      ),
    ).toThrow("never called");
    expect(() =>
      rustPluginCalls([
        { file: "src/x.rs", text: 'fn a(h: &H) { h.0.run_mobile_plugin("x", ()); }' },
      ]),
    ).toThrow("registers 0");
  });
});
