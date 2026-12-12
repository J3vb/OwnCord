// The serde reader behind the native argument-name checks: it must read the
// keys a struct is written and read under the way serde does, and refuse what
// it does not model rather than guess.
import { describe, expect, it } from "vitest";
import { commandSignatures } from "../helpers/platform-command-inventory";
import { resolveStruct, serdeStructs, type SerdeStruct } from "../helpers/rustSerde";

const one = (text: string, file = "src/a.rs"): SerdeStruct[] => serdeStructs([{ file, text }]);
const keys = (s: SerdeStruct | undefined) =>
  s?.fields.map((f) => `${f.key}${f.mayBeMissing ? "?" : ""}${f.mayBeOmitted ? "~" : ""}`);

describe("serde struct reader", () => {
  it("applies rename_all, field renames, skips, defaults and Option the way serde does", () => {
    const [s] = one(`
      /// Doc comment with a fake struct Fake { a: u8 }.
      #[derive(Serialize, Deserialize)]
      #[cfg_attr(target_os = "android", serde(rename_all = "camelCase"))]
      pub(crate) struct Args<'a> {
          video_on_screen: bool,
          #[serde(rename = "kept_as_is")]
          renamed_field: u8,
          #[serde(skip_serializing_if = "Option::is_none")]
          secret: Option<&'a str>,
          long_path: std::option::Option<u8>,
          #[serde(default)]
          with_default: Vec<String>,
          pub callback: fn(u8) -> u8,
          #[serde(skip)]
          hidden: u8,
          p256dh: String,
      }
      const S: &str = "struct Quoted { x: u8 }";
    `);
    expect(keys(s)).toEqual([
      "videoOnScreen",
      "kept_as_is",
      "secret?~",
      "longPath?",
      "withDefault?",
      "callback",
      "hidden",
      "p256dh",
    ]);
    expect(s!.fields.find((f) => f.key === "hidden")).toMatchObject({
      skipSerializing: true,
      skipDeserializing: true,
    });
  });

  it("marks a container default as making every key optional to read", () => {
    const [s] = one("#[derive(Deserialize)] #[serde(default)] struct P { hidden: bool }");
    expect(keys(s)).toEqual(["hidden?"]);
  });

  it("refuses serde features it does not model instead of guessing keys", () => {
    const structs = one(`
      #[derive(Serialize)] struct Flat { #[serde(flatten)] inner: Inner }
      #[derive(Serialize)] #[serde(rename_all = "kebab-case")] struct Kebab { a_b: u8 }
      #[derive(Serialize)] #[serde(transparent)] struct Wrap { a: u8 }
      #[derive(Serialize)] struct Tuple(u8);
      #[derive(Serialize)] struct Alias { #[serde(alias = "b")] a: u8 }
    `);
    expect(structs.map((s) => [s.name, Boolean(s.unsupported)])).toEqual([
      ["Flat", true],
      ["Kebab", true],
      ["Wrap", true],
      ["Tuple", true],
      ["Alias", true],
    ]);
  });

  it("does not carry one item's attributes over to the next struct", () => {
    const structs = one(`
      #[serde(rename_all = "camelCase")] enum E { A }
      #[derive(Serialize)] struct Plain { snake_key: u8 }
    `);
    expect(keys(structs[0])).toEqual(["snake_key"]);
  });

  it("resolves a type to the struct of the module it names", () => {
    const structs = serdeStructs([
      { file: "src/screen.rs", text: "struct CaptureOptions { fps: u8 }" },
      { file: "src/camera/mod.rs", text: "struct CaptureOptions { width: u8 }" },
      { file: "src/lone.rs", text: "struct Lone { a: u8 }" },
    ]);
    expect(resolveStruct(structs, ["screen", "CaptureOptions"], "src/x.rs")?.file).toBe(
      "src/screen.rs",
    );
    expect(resolveStruct(structs, ["CaptureOptions"], "src/camera/mod.rs")?.file).toBe(
      "src/camera/mod.rs",
    );
    expect(() => resolveStruct(structs, ["CaptureOptions"], "src/x.rs")).toThrow("Cannot tell");
    expect(resolveStruct(structs, ["serde_json", "Lone"], "src/x.rs")).toBeUndefined();
    expect(resolveStruct(structs, ["Lone"], "src/x.rs")?.name).toBe("Lone");
  });
});

describe("command parameter reader with struct arguments", () => {
  it("reads the keys of struct, Option<struct> and Vec<struct> parameters", () => {
    const [sig] = commandSignatures([
      {
        file: "src/cmd.rs",
        text: `
        #[derive(Deserialize)] #[serde(rename_all = "camelCase")]
        pub struct Face { mic_label: Option<String>, leave_label: String, inner: Inner }
        #[derive(Deserialize)] struct Inner { deep_key: u8 }
        #[tauri::command]
        fn set(app: AppHandle, face: Face, maybe: Option<Face>, many: Vec<Inner>, n: u8) {}
        `,
      },
    ]);
    const inner = { fields: [{ key: "deep_key", optional: false }] };
    const face = [
      { key: "micLabel", optional: true },
      { key: "leaveLabel", optional: false },
      { key: "inner", optional: false, ...inner },
    ];
    expect(sig!.params).toEqual([
      { key: "face", optional: false, fields: face },
      { key: "maybe", optional: true, fields: face },
      { key: "many", optional: false, ...inner },
      { key: "n", optional: false },
    ]);
  });

  it("reports a struct parameter whose keys it cannot read", () => {
    const [sig] = commandSignatures([
      `#[derive(Deserialize)] struct F { #[serde(flatten)] x: X }
       #[tauri::command] fn f(arg: F) {}`,
    ]);
    expect(sig!.params[0]!.unreadable).toContain("flatten");
  });
});
