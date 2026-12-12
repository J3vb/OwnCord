// Reads the serde shape of Rust structs from source text: the keys a struct
// is written and read under, so the names on both sides of a native call can
// be compared without building the crate.
import { rustTokens } from "./platform-command-inventory";

export interface RustFile {
  readonly file: string;
  readonly text: string;
}

export interface SerdeField {
  /** The key on the wire, after `rename` and `rename_all`. */
  readonly key: string;
  /** The field's type, as tokens. */
  readonly type: readonly string[];
  /** Read side: a missing key is accepted (`Option<_>` or `#[serde(default)]`). */
  readonly mayBeMissing: boolean;
  /** Write side: the key can be left out (`skip_serializing_if`). */
  readonly mayBeOmitted: boolean;
  readonly skipSerializing: boolean;
  readonly skipDeserializing: boolean;
}

export interface SerdeStruct {
  readonly name: string;
  readonly file: string;
  readonly fields: readonly SerdeField[];
  /** Set when the struct uses serde features this reader does not model. */
  readonly unsupported?: string;
}

/** The index just past the bracket group that opens at `i`. */
export function skipGroup(tokens: readonly string[], i: number): number {
  const open = tokens[i]!;
  const close = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : ">";
  let depth = 0;
  for (; i < tokens.length; i++) {
    if (tokens[i] === open && !(open === "<" && tokens[i - 1] === "-")) depth++;
    if (tokens[i] === close && !(close === ">" && tokens[i - 1] === "-")) depth--;
    if (depth === 0) return i + 1;
  }
  throw new Error(`Unclosed ${open} in Rust source`);
}

/** Split tokens at commas outside any bracket; `->` is not a bracket. */
export function splitTopLevel(tokens: readonly string[]): string[][] {
  const parts: string[][] = [];
  let current: string[] = [];
  let depth = 0;
  tokens.forEach((token, i) => {
    const arrow = token === ">" && tokens[i - 1] === "-";
    if (["<", "(", "[", "{"].includes(token)) depth++;
    if ([")", "]", "}"].includes(token) || (token === ">" && !arrow)) depth--;
    if (token === "," && depth === 0) {
      parts.push(current);
      current = [];
    } else current.push(token);
  });
  if (current.length) parts.push(current);
  return parts;
}

/** `key = "value"` and bare `key` entries of every `serde(...)` in an attribute,
 *  `cfg_attr(..., serde(...))` included. */
function serdeEntries(attribute: readonly string[]): Map<string, string | true> {
  const entries = new Map<string, string | true>();
  for (let i = 0; i < attribute.length; i++) {
    if (attribute[i] !== "serde" || attribute[i + 1] !== "(") continue;
    const end = skipGroup(attribute, i + 1);
    for (const part of splitTopLevel(attribute.slice(i + 2, end - 1))) {
      if (part.length === 0) continue;
      const value = part[1] === "=" ? part[2] : undefined;
      if (part[1] === "(" || (part.length > 1 && part[1] !== "=")) {
        entries.set(part[0]!, "(complex)");
      } else entries.set(part[0]!, value ? JSON.parse(value) : true);
    }
    i = end - 1;
  }
  return entries;
}

function renamed(name: string, rule: string | true | undefined): string {
  if (rule === undefined || rule === "snake_case") return name;
  if (rule === "camelCase") return name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  throw new Error(`rename_all = ${String(rule)} is not read by this reader`);
}

const FIELD_UNSUPPORTED = ["flatten", "with", "deserialize_with", "serialize_with", "alias"];
const CONTAINER_UNSUPPORTED = ["transparent", "tag", "untagged", "from", "try_from", "into"];

/** Strip `&`, lifetimes, `mut` and one `Option<...>` and return whether it was optional. */
export function unwrapOption(type: readonly string[]): {
  inner: readonly string[];
  optional: boolean;
} {
  let start = 0;
  // `std::option::Option` and `core::option::Option` are the same type.
  while (type[start + 1] === "::" && ["std", "core", "option"].includes(type[start]!)) start += 2;
  if (type[start] === "Option" && type[start + 1] === "<" && type.at(-1) === ">") {
    return { inner: type.slice(start + 2, -1), optional: true };
  }
  return { inner: type, optional: false };
}

/** The named type a field or parameter holds (`a::B<'x>` -> `a::B`), or undefined. */
export function typePath(type: readonly string[]): string[] | undefined {
  const tokens = type.filter((t) => t !== "&" && t !== "mut");
  const path: string[] = [];
  let i = 0;
  if (tokens[0] === "'") i = 2; // a lifetime after `&`
  for (; i < tokens.length; i += 2) {
    if (!/^[A-Za-z_]\w*$/.test(tokens[i]!)) return undefined;
    path.push(tokens[i]!);
    if (tokens[i + 1] !== "::") break;
  }
  const rest = tokens.slice(i + 1);
  if (rest.length && rest[0] !== "<") return undefined;
  return path.length ? path : undefined;
}

function parseFields(
  name: string,
  body: readonly string[],
  container: ReadonlyMap<string, string | true>,
): SerdeField[] {
  const fields: SerdeField[] = [];
  for (const part of splitTopLevel(body)) {
    if (part.length === 0) continue;
    let i = 0;
    const entries = new Map<string, string | true>();
    while (part[i] === "#" && part[i + 1] === "[") {
      const end = skipGroup(part, i + 1);
      for (const [k, v] of serdeEntries(part.slice(i + 2, end - 1))) entries.set(k, v);
      i = end;
    }
    if (part[i] === "pub") i = part[i + 1] === "(" ? skipGroup(part, i + 1) : i + 1;
    const field = part[i]!.replace(/^r#/, "");
    if (part[i + 1] !== ":") throw new Error(`Unreadable field in struct ${name}`);
    const unsupported = FIELD_UNSUPPORTED.find((k) => entries.has(k));
    if (unsupported) throw new Error(`#[serde(${unsupported})] on ${name}.${field}`);
    const type = part.slice(i + 2);
    const rename = entries.get("rename");
    if (rename === "(complex)") throw new Error(`Split rename on ${name}.${field}`);
    const skip = entries.has("skip");
    fields.push({
      key: typeof rename === "string" ? rename : renamed(field, container.get("rename_all")),
      type,
      mayBeMissing:
        unwrapOption(type).optional || entries.has("default") || container.has("default"),
      mayBeOmitted: entries.has("skip_serializing_if"),
      skipSerializing: skip || entries.has("skip_serializing"),
      skipDeserializing: skip || entries.has("skip_deserializing"),
    });
  }
  return fields;
}

/** Every named-field struct in the sources, with its serde keys. */
export function serdeStructs(files: readonly RustFile[]): SerdeStruct[] {
  const out: SerdeStruct[] = [];
  for (const { file, text } of files) {
    const tokens = rustTokens(text, true);
    let attributes: string[][] = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === "#" && tokens[i + 1] === "[") {
        const end = skipGroup(tokens, i + 1);
        attributes.push(tokens.slice(i + 2, end - 1));
        i = end - 1;
        continue;
      }
      if (tokens[i] === "pub") {
        if (tokens[i + 1] === "(") i = skipGroup(tokens, i + 1) - 1;
        continue;
      }
      if (tokens[i] !== "struct") {
        attributes = [];
        continue;
      }
      const name = tokens[i + 1]!;
      let j = i + 2;
      if (tokens[j] === "<") j = skipGroup(tokens, j);
      while (j < tokens.length && !["{", "(", ";"].includes(tokens[j]!)) j++;
      const container = new Map<string, string | true>();
      for (const attribute of attributes) {
        for (const [k, v] of serdeEntries(attribute)) container.set(k, v);
      }
      attributes = [];
      if (tokens[j] !== "{") {
        out.push({ name, file, fields: [], unsupported: "a tuple or unit struct" });
        continue;
      }
      const end = skipGroup(tokens, j);
      const reason =
        CONTAINER_UNSUPPORTED.find((k) => container.has(k)) ??
        (container.get("rename_all") === "(complex)" ? "split rename_all" : undefined);
      try {
        if (reason) throw new Error(`#[serde(${reason})] on ${name}`);
        out.push({
          name,
          file,
          fields: parseFields(name, tokens.slice(j + 1, end - 1), container),
        });
      } catch (error) {
        out.push({ name, file, fields: [], unsupported: (error as Error).message });
      }
      i = end - 1;
    }
  }
  return out;
}

const norm = (file: string): string => file.replaceAll("\\", "/");

/** The struct a type path names. A qualified path (`screen::Options`) picks the
 *  module by file; an unqualified one prefers the struct in `fromFile`. */
export function resolveStruct(
  structs: readonly SerdeStruct[],
  path: readonly string[],
  fromFile: string,
): SerdeStruct | undefined {
  const name = path.at(-1)!;
  let candidates = structs.filter((s) => s.name === name);
  const modules = path.slice(0, -1).filter((p) => !["crate", "self", "super"].includes(p));
  if (modules.length) {
    // A path into another crate (`serde_json::Value`) names none of these.
    const module = modules.at(-1)!;
    candidates = candidates.filter(
      (s) => norm(s.file).endsWith(`/${module}.rs`) || norm(s.file).includes(`/${module}/`),
    );
  } else if (candidates.length > 1) {
    const same = candidates.filter((s) => s.file === fromFile);
    const dir = norm(fromFile).replace(/\/[^/]+$/, "/");
    candidates = same.length ? same : candidates.filter((s) => norm(s.file).startsWith(dir));
  } else return candidates[0];
  if (candidates.length > 1) {
    throw new Error(`Cannot tell which struct ${path.join("::")} names from ${fromFile}`);
  }
  return candidates[0];
}

/** `text` with `from` replaced once, for a test that edits a real source; a
 *  `from` the source no longer has fails rather than proving nothing. */
export function editedSource(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`Source no longer contains ${JSON.stringify(from)}`);
  return text.replace(from, to);
}
