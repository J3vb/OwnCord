// Reads, from source text, the payloads the Rust side sends to the Android
// plugin commands and the fields each Kotlin command reads them into, so a
// name that drifts on one side fails a unit test instead of arriving as a
// default value on the phone.
import { rustTokens } from "./platform-command-inventory";
import {
  resolveStruct,
  serdeStructs,
  skipGroup,
  splitTopLevel,
  typePath,
  unwrapOption,
  type RustFile,
  type SerdeStruct,
} from "./rustSerde";

// ---------------------------------------------------------------- Kotlin

/** Tokenize Kotlin, dropping comments (block comments nest) and replacing
 *  each string or character literal with one `"` token. */
export function kotlinTokens(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const skipString = (): void => {
    const raw = source.startsWith('"""', i);
    i += raw ? 3 : 1;
    while (i < source.length) {
      if (raw ? source.startsWith('"""', i) : source[i] === '"') {
        i += raw ? 3 : 1;
        // A raw string may end in more quotes than its delimiter.
        if (raw) while (source[i] === '"') i++;
        return;
      }
      if (!raw && source[i] === "\\") i += 2;
      else if (source.startsWith("${", i)) {
        i++;
        let depth = 0;
        do {
          if (source[i] === '"') skipString();
          else {
            if (source[i] === "{") depth++;
            if (source[i] === "}") depth--;
            i++;
          }
        } while (depth > 0 && i < source.length);
      } else i++;
    }
    throw new Error("Unclosed Kotlin string");
  };
  while (i < source.length) {
    const rest = source.slice(i, i + 2);
    if (rest === "//") {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end;
    } else if (rest === "/*") {
      let depth = 1;
      i += 2;
      while (depth && i < source.length) {
        const step = source.startsWith("/*", i) ? 1 : source.startsWith("*/", i) ? -1 : 0;
        depth += step;
        i += step === 0 ? 1 : 2;
      }
      if (depth) throw new Error("Unclosed Kotlin comment");
    } else if (source[i] === '"') {
      skipString();
      tokens.push('"');
    } else if (source[i] === "'") {
      const char = /^'(?:\\u[\da-fA-F]{4}|\\.|[^'\\])'/.exec(source.slice(i, i + 8));
      if (!char) throw new Error("Unreadable Kotlin character literal");
      i += char[0].length;
      tokens.push('"');
    } else if (source[i] === "`") {
      const end = source.indexOf("`", i + 1);
      tokens.push(source.slice(i + 1, end));
      i = end + 1;
    } else if (/\s/.test(source[i]!)) i++;
    else {
      const token = /^(?:[A-Za-z_]\w*|\d[\w.]*|::|\?\.|\?:|->|\S)/.exec(source.slice(i, i + 200))!;
      tokens.push(token[0]);
      i += token[0].length;
    }
  }
  return tokens;
}

const KOTLIN_MODIFIERS = new Set([
  "public",
  "private",
  "internal",
  "protected",
  "open",
  "abstract",
  "final",
  "override",
  "data",
  "sealed",
  "inner",
  "lateinit",
  "const",
  "suspend",
  "inline",
  "value",
  "enum",
  "annotation",
  "companion",
]);

interface KotlinDecl {
  readonly annotations: readonly string[];
  readonly modifiers: readonly string[];
}

/** The annotations and modifiers written before the keyword at `at`. */
function declarationBefore(tokens: readonly string[], at: number): KotlinDecl {
  const annotations: string[] = [];
  const modifiers: string[] = [];
  let i = at - 1;
  for (;;) {
    if (KOTLIN_MODIFIERS.has(tokens[i]!)) modifiers.push(tokens[i--]!);
    else if (tokens[i] === ")") {
      let depth = 0;
      do {
        if (tokens[i] === ")") depth++;
        if (tokens[i] === "(") depth--;
        i--;
      } while (depth > 0 && i >= 0);
      const useSite = tokens[i - 1] === ":" && tokens[i - 3] === "@";
      if (tokens[i - 1] !== "@" && !useSite) return { annotations, modifiers };
    } else if (tokens[i - 1] === "@") {
      annotations.push(tokens[i]!);
      i -= 2;
    } else if (tokens[i - 1] === ":" && tokens[i - 2] && tokens[i - 3] === "@") {
      // `@field:JsonProperty` and other use-site targets.
      annotations.push(tokens[i]!);
      i -= 4;
    } else return { annotations, modifiers };
  }
}

/** The index of the brace that closes the block opening at `open`. */
function blockEnd(tokens: readonly string[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i] === "{") depth++;
    if (tokens[i] === "}" && --depth === 0) return i;
  }
  throw new Error("Unclosed Kotlin block");
}

/** The `{` that opens the body of the class declared at `classAt`, or -1. */
function classBodyStart(tokens: readonly string[], classAt: number): number {
  let depth = 0;
  for (let i = classAt + 2; i < tokens.length; i++) {
    if (tokens[i] === "(" || tokens[i] === "<") depth++;
    if (tokens[i] === ")" || tokens[i] === ">") depth--;
    if (depth > 0) continue;
    if (tokens[i] === "{") return i;
    // A class with no body ends at the next declaration keyword.
    if (["class", "fun", "val", "var", "object", "interface", "@"].includes(tokens[i]!)) return -1;
  }
  return -1;
}

export interface KotlinField {
  readonly name: string;
  /** `lateinit`: reading it before a value arrived throws. */
  readonly required: boolean;
  /** The declared type's name (`ShowRingArgs`), for nested argument classes. */
  readonly type: string;
}

export interface KotlinArgClass {
  readonly name: string;
  readonly fields: readonly KotlinField[];
  /** Set when the class is written in a way this reader does not model. */
  readonly unsupported?: string;
}

export interface KotlinCommand {
  readonly name: string;
  /** The `@InvokeArg` class its body passes to `invoke.parseArgs`, if any. */
  readonly argsClass?: string;
  /** An override of a `Plugin` command Tauri itself calls (`registerListener`). */
  readonly inherited: boolean;
}

export interface KotlinPlugin {
  readonly name: string;
  readonly commands: ReadonlyMap<string, KotlinCommand>;
}

const JSON_NAMING = /^(Json\w*|SerializedName)$/;

function argClassFields(name: string, tokens: readonly string[]): KotlinArgClass {
  const fields: KotlinField[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "{" || tokens[i] === "(") depth++;
    if (tokens[i] === "}" || tokens[i] === ")") depth--;
    if (depth !== 0 || (tokens[i] !== "var" && tokens[i] !== "val")) continue;
    const decl = declarationBefore(tokens, i);
    const json = decl.annotations.find((a) => JSON_NAMING.test(a));
    if (json) return { name, fields, unsupported: `@${json} on ${name}.${tokens[i + 1]}` };
    // A private property has no accessor for the JSON reader to fill.
    if (decl.modifiers.includes("private")) continue;
    if (tokens[i + 2] !== ":") {
      return { name, fields, unsupported: `${name}.${tokens[i + 1]} has no declared type` };
    }
    fields.push({
      name: tokens[i + 1]!,
      required: decl.modifiers.includes("lateinit"),
      type: tokens[i + 3]!,
    });
  }
  return { name, fields };
}

interface AnnotatedClass {
  readonly name: string;
  readonly tokens: readonly string[];
  readonly at: number;
  /** The tokens between the braces of the class body, or undefined without one. */
  readonly body: readonly string[] | undefined;
}

/** Each class in the sources whose own annotations include `annotation`. */
function annotatedClasses(sources: readonly string[], annotation: string): AnnotatedClass[] {
  const out: AnnotatedClass[] = [];
  for (const source of sources) {
    const tokens = kotlinTokens(source);
    tokens.forEach((token, at) => {
      if (token !== "class") return;
      if (!declarationBefore(tokens, at).annotations.includes(annotation)) return;
      const open = classBodyStart(tokens, at);
      const body = open < 0 ? undefined : tokens.slice(open + 1, blockEnd(tokens, open));
      out.push({ name: tokens[at + 1]!, tokens, at, body });
    });
  }
  return out;
}

/** Every `@InvokeArg` class, by name, with the properties a command reads. */
export function kotlinArgClasses(sources: readonly string[]): Map<string, KotlinArgClass> {
  const out = new Map<string, KotlinArgClass>();
  for (const { name, tokens, at, body } of annotatedClasses(sources, "InvokeArg")) {
    if (out.has(name)) throw new Error(`Two @InvokeArg classes named ${name}`);
    if (tokens[at + 2] === "(") {
      out.set(name, { name, fields: [], unsupported: `${name} takes constructor parameters` });
    } else out.set(name, body ? argClassFields(name, body) : { name, fields: [] });
  }
  return out;
}

function commandsOf(plugin: string, tokens: readonly string[]): Map<string, KotlinCommand> {
  const commands = new Map<string, KotlinCommand>();
  const inCommand = new Set<number>();
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "{") depth++;
    if (tokens[i] === "}") depth--;
    if (depth !== 0 || tokens[i] !== "fun") continue;
    const decl = declarationBefore(tokens, i);
    if (!decl.annotations.includes("Command")) continue;
    const name = tokens[i + 1]!;
    if (tokens[i + 2] !== "(") throw new Error(`${plugin}.${name}: unreadable signature`);
    const close = skipGroup(tokens, i + 2);
    const open = tokens.indexOf("{", close);
    if (open < 0 || tokens.slice(close, open).includes("=")) {
      throw new Error(`${plugin}.${name} has no block body to read`);
    }
    const end = blockEnd(tokens, open);
    const classes = new Set<string>();
    for (let j = open; j < end; j++) {
      inCommand.add(j);
      if (tokens[j] === "getArgs") throw new Error(`${plugin}.${name} reads its raw arguments`);
      if (tokens[j] !== "parseArgs") continue;
      const read = tokens.slice(j + 1, j + 8).join(" ");
      const match = /^\( (\w+) :: class \. java \)$/.exec(read);
      if (!match) throw new Error(`${plugin}.${name}: unreadable parseArgs call`);
      classes.add(match[1]!);
    }
    if (classes.size > 1) throw new Error(`${plugin}.${name} parses more than one class`);
    commands.set(name, {
      name,
      argsClass: [...classes][0],
      inherited: decl.modifiers.includes("override"),
    });
    i = end;
  }
  tokens.forEach((token, j) => {
    if (token === "parseArgs" && !inCommand.has(j)) {
      throw new Error(`${plugin} parses arguments outside a @Command`);
    }
  });
  return commands;
}

/** Every `@TauriPlugin` class with its `@Command` methods. */
export function kotlinPlugins(sources: readonly string[]): Map<string, KotlinPlugin> {
  const out = new Map<string, KotlinPlugin>();
  for (const { name, body } of annotatedClasses(sources, "TauriPlugin")) {
    if (!body) throw new Error(`Plugin ${name} has no body`);
    out.set(name, { name, commands: commandsOf(name, body) });
  }
  return out;
}

// ------------------------------------------------------------------ Rust

export type PluginPayload =
  { readonly kind: "unit" } | { readonly kind: "struct"; readonly struct: SerdeStruct };

export interface PluginCall {
  readonly file: string;
  readonly plugin: string;
  readonly method: string;
  readonly payload: PluginPayload;
}

interface RustFn {
  readonly name: string;
  readonly params: ReadonlyMap<string, readonly string[]>;
  readonly paramOrder: readonly string[];
  readonly returns: readonly string[];
  readonly body: readonly [number, number];
}

function rustFns(tokens: readonly string[]): RustFn[] {
  const fns: RustFn[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "fn" || !/^[A-Za-z_]\w*$/.test(tokens[i + 1] ?? "")) continue;
    let j = i + 2;
    if (tokens[j] === "<") j = skipGroup(tokens, j);
    if (tokens[j] !== "(") continue;
    const close = skipGroup(tokens, j);
    const params = new Map<string, readonly string[]>();
    const paramOrder: string[] = [];
    for (const param of splitTopLevel(tokens.slice(j + 1, close - 1))) {
      const colon = param.indexOf(":");
      const binding = param.slice(0, colon).filter((t) => t !== "mut");
      const name = binding.length === 1 ? binding[0]! : `#${paramOrder.length}`;
      params.set(name, param.slice(colon + 1));
      paramOrder.push(name);
    }
    let k = close;
    while (k < tokens.length && tokens[k] !== "{" && tokens[k] !== ";") k++;
    if (tokens[k] !== "{") continue;
    const arrow = tokens[close] === "-" && tokens[close + 1] === ">";
    const where = tokens.indexOf("where", close);
    const returnsEnd = where >= 0 && where < k ? where : k;
    fns.push({
      name: tokens[i + 1]!,
      params,
      paramOrder,
      returns: arrow ? tokens.slice(close + 2, returnsEnd) : [],
      body: [k, skipGroup(tokens, k) - 1],
    });
  }
  return fns;
}

function enclosingFn(fns: readonly RustFn[], at: number): RustFn | undefined {
  return fns
    .filter((f) => f.body[0] < at && at < f.body[1])
    .toSorted((a, b) => a.body[1] - a.body[0] - (b.body[1] - b.body[0]))[0];
}

/** The arguments of the call whose name token is at `at`, past a turbofish. */
function callArguments(tokens: readonly string[], at: number): string[][] | undefined {
  let i = at + 1;
  if (tokens[i] === "::" && tokens[i + 1] === "<") i = skipGroup(tokens, i + 1);
  if (tokens[i] !== "(") return undefined;
  return splitTopLevel(tokens.slice(i + 1, skipGroup(tokens, i) - 1));
}

const isString = (t: string | undefined): boolean => t !== undefined && /^(?:b|r#*)?"/.test(t);

const PLUGIN_RUNNERS = new Set(["run_mobile_plugin", "run_mobile_plugin_async"]);

interface ReadContext {
  readonly tokens: readonly string[];
  readonly fns: readonly RustFn[];
  readonly structs: readonly SerdeStruct[];
  readonly file: string;
}

function structNamed(ctx: ReadContext, type: readonly string[], what: string): SerdeStruct {
  const path = typePath(type);
  const found = path && resolveStruct(ctx.structs, path, ctx.file);
  if (!found) throw new Error(`${ctx.file}: cannot read the payload type of ${what}`);
  return found;
}

/** The type a local `let` or a parameter gives `name` inside `fn`. */
function typeOfLocal(ctx: ReadContext, fn: RustFn, name: string, what: string): SerdeStruct {
  const types: SerdeStruct[] = [];
  for (let i = fn.body[0]; i < fn.body[1]; i++) {
    if (ctx.tokens[i] !== "let") continue;
    let j = i + 1;
    if (ctx.tokens[j] === "mut") j++;
    if (ctx.tokens[j] !== name) continue;
    const colon = ctx.tokens[j + 1] === ":";
    const eq = ctx.tokens.indexOf("=", j);
    if (colon) {
      types.push(structNamed(ctx, ctx.tokens.slice(j + 2, eq), what));
      continue;
    }
    const value = ctx.tokens.slice(eq + 1, eq + 4);
    if (value[1] === "{") types.push(structNamed(ctx, [value[0]!], what));
    else if (value[1] === "(") {
      const callee = ctx.fns.find((f) => f.name === value[0]);
      if (!callee) throw new Error(`${ctx.file}: cannot follow ${value[0]} for ${what}`);
      types.push(structNamed(ctx, callee.returns, what));
    } else throw new Error(`${ctx.file}: cannot read how ${what} is built`);
  }
  const param = fn.params.get(name);
  if (types.length === 0 && param) types.push(structNamed(ctx, param, what));
  const distinct = new Set(types);
  if (distinct.size !== 1) throw new Error(`${ctx.file}: cannot tell the type of ${what}`);
  return types[0]!;
}

function readPayload(
  ctx: ReadContext,
  expr: readonly string[],
  at: number,
  what: string,
): PluginPayload {
  if (expr.length === 2 && expr[0] === "(" && expr[1] === ")") return { kind: "unit" };
  const path: string[] = [];
  let i = 0;
  while (/^[A-Za-z_]\w*$/.test(expr[i] ?? "")) {
    path.push(expr[i]!);
    if (expr[i + 1] !== "::") break;
    i += 2;
  }
  if (path.length && expr[i + 1] === "{") {
    return { kind: "struct", struct: structNamed(ctx, path, what) };
  }
  const fn = enclosingFn(ctx.fns, at);
  if (expr.length === 1 && path.length === 1 && fn) {
    return { kind: "struct", struct: typeOfLocal(ctx, fn, expr[0]!, what) };
  }
  throw new Error(`${ctx.file}: cannot read the payload of ${what}`);
}

/** Every call from Rust into an Android plugin command: straight through
 *  `run_mobile_plugin[_async]`, or through a function of the same file that
 *  forwards its own command-name and payload parameters to one. */
export function rustPluginCalls(files: readonly RustFile[]): {
  calls: PluginCall[];
  structs: SerdeStruct[];
} {
  const structs = serdeStructs(files);
  const calls: PluginCall[] = [];
  for (const { file, text } of files) {
    const tokens = rustTokens(text, true);
    const ctx: ReadContext = { tokens, fns: rustFns(tokens), structs, file };
    const plugins = new Set<string>();
    const forwarders = new Map<string, { command: number; payload: number }>();
    const direct: { at: number; args: string[][] }[] = [];
    tokens.forEach((token, i) => {
      if (token === "register_android_plugin") {
        const args = callArguments(tokens, i);
        const name = args?.[1]?.[0];
        if (!isString(name)) throw new Error(`${file}: unreadable plugin registration`);
        plugins.add(JSON.parse(name!) as string);
      }
      if (!PLUGIN_RUNNERS.has(token) || tokens[i - 1] !== ".") return;
      const args = callArguments(tokens, i);
      if (args?.length !== 2) throw new Error(`${file}: unreadable ${token} call`);
      if (isString(args[0]![0]) && args[0]!.length === 1) {
        direct.push({ at: i, args });
        return;
      }
      const fn = enclosingFn(ctx.fns, i);
      const [command, payload] = args.map((a) => (a.length === 1 ? a[0]! : ""));
      if (!fn || !fn.params.has(command!) || !fn.params.has(payload!)) {
        throw new Error(`${file}: ${token} with a command name that is not a literal`);
      }
      forwarders.set(fn.name, {
        command: fn.paramOrder.indexOf(command!),
        payload: fn.paramOrder.indexOf(payload!),
      });
    });
    if (direct.length === 0 && forwarders.size === 0) continue;
    if (plugins.size !== 1) throw new Error(`${file} calls a plugin but registers ${plugins.size}`);
    const plugin = [...plugins][0]!;
    const add = (at: number, method: string, expr: readonly string[]): void => {
      const name = JSON.parse(method) as string;
      const payload = readPayload(ctx, expr, at, `${plugin}.${name}`);
      calls.push({ file, plugin, method: name, payload });
    };
    for (const { at, args } of direct) add(at, args[0]![0]!, args[1]!);
    for (const [name, slots] of forwarders) {
      let sites = 0;
      tokens.forEach((token, i) => {
        if (token !== name || tokens[i - 1] === "fn" || tokens[i - 1] === ".") return;
        const args = callArguments(tokens, i);
        if (!args) return;
        const method = args[slots.command];
        if (method?.length !== 1 || !isString(method[0])) {
          throw new Error(`${file}: ${name} called with a command name that is not a literal`);
        }
        add(i, method[0]!, args[slots.payload]!);
        sites++;
      });
      if (sites === 0) throw new Error(`${file}: ${name} forwards to a plugin but is never called`);
    }
  }
  return { calls, structs };
}

// ----------------------------------------------------------------- Judge

function payloadMismatches(
  sent: SerdeStruct | undefined,
  argClass: KotlinArgClass,
  classes: ReadonlyMap<string, KotlinArgClass>,
  structs: readonly SerdeStruct[],
  prefix: string,
): string[] {
  if (argClass.unsupported) return [`cannot read ${argClass.name}: ${argClass.unsupported}`];
  if (sent?.unsupported) return [`cannot read ${sent.name}: ${sent.unsupported}`];
  const fields = new Map(argClass.fields.map((f) => [f.name, f]));
  const keys = (sent?.fields ?? []).filter((f) => !f.skipSerializing);
  const problems: string[] = [];
  for (const key of keys) {
    const field = fields.get(key.key);
    if (!field) {
      problems.push(`sends ${prefix}${key.key}, which ${argClass.name} does not read`);
      continue;
    }
    const nested = classes.get(field.type);
    if (!nested) continue;
    const path = typePath(unwrapOption(key.type).inner);
    const inner = path && resolveStruct(structs, path, sent!.file);
    if (!inner) {
      problems.push(`cannot match ${prefix}${key.key} to ${field.type}`);
      continue;
    }
    problems.push(...payloadMismatches(inner, nested, classes, structs, `${prefix}${key.key}.`));
  }
  const byKey = new Map(keys.map((k) => [k.key, k]));
  for (const field of argClass.fields) {
    if (!field.required) continue;
    const key = byKey.get(field.name);
    if (!key) problems.push(`never sends required ${prefix}${field.name}`);
    else if (key.mayBeOmitted) problems.push(`may omit required ${prefix}${field.name}`);
  }
  return problems;
}

/** Each call whose method or payload keys do not fit its Kotlin command, and
 *  each Kotlin command no Rust code calls, as `Plugin.method: problem`. */
export function pluginArgumentDrift(
  calls: readonly PluginCall[],
  plugins: ReadonlyMap<string, KotlinPlugin>,
  classes: ReadonlyMap<string, KotlinArgClass>,
  structs: readonly SerdeStruct[],
): string[] {
  const drift: string[] = [];
  for (const call of calls) {
    const where = `${call.plugin}.${call.method}`;
    const command = plugins.get(call.plugin)?.commands.get(call.method);
    if (!command) {
      drift.push(`${where}: no such @Command`);
      continue;
    }
    const sent = call.payload.kind === "struct" ? call.payload.struct : undefined;
    if (!command.argsClass) {
      if (sent && sent.fields.some((f) => !f.skipSerializing)) {
        drift.push(`${where}: sends ${sent.name}, but the command reads no arguments`);
      }
      continue;
    }
    const argClass = classes.get(command.argsClass);
    if (!argClass) {
      drift.push(`${where}: ${command.argsClass} is not an @InvokeArg class`);
      continue;
    }
    const problems = payloadMismatches(sent, argClass, classes, structs, "");
    drift.push(...problems.map((p) => `${where}: ${p}`));
  }
  const called = new Set(calls.map((c) => `${c.plugin}.${c.method}`));
  for (const plugin of plugins.values()) {
    for (const command of plugin.commands.values()) {
      const where = `${plugin.name}.${command.name}`;
      if (!command.inherited && !called.has(where)) drift.push(`${where}: never called from Rust`);
    }
  }
  return drift.toSorted();
}
