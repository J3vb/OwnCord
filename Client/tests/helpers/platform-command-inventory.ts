import ts from "typescript";

/** Tokenize Rust, ignoring comments (including nested block comments) and strings.
 * This is a registration-list parser, not a count of command declarations. */
function rustTokens(source: string): string[] {
  const tokens: string[] = [];
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    if (rest.startsWith("//")) {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end;
    } else if (rest.startsWith("/*")) {
      let depth = 1;
      i += 2;
      while (depth && i < source.length) {
        if (source.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (source.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth) throw new Error("Unclosed Rust comment");
    } else {
      const raw = /^(?:br|r)(#*)"/.exec(rest);
      const quoted = /^(?:b|c)?"(?:\\[\s\S]|[^"\\])*"/.exec(rest);
      const char = /^(?:b)?'(?:\\(?:u\{[\da-fA-F]+\}|x[\da-fA-F]{2}|.)|[^'\\])'/.exec(rest);
      if (raw) {
        const end = source.indexOf(`"${raw[1]}`, i + raw[0].length);
        if (end < 0) throw new Error("Unclosed Rust raw string");
        i = end + 1 + raw[1]!.length;
      } else if (quoted || char) {
        i += (quoted ?? char)![0].length;
      } else {
        const token = /^(?:r#)?[A-Za-z_][A-Za-z_0-9]*|^::|^\S/.exec(rest);
        if (token) {
          tokens.push(token[0]);
          i += token[0].length;
        } else i++;
      }
    }
  }
  return tokens;
}

/** Union across all lists/configurations: Linux and devtools are documented too. */
export function registeredCommands(sources: string[]): Set<string> {
  const names = new Set<string>();
  for (const source of sources) {
    const tokens = rustTokens(source);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] !== "generate_handler" || tokens[i + 1] !== "!") continue;
      if (tokens[i + 2] !== "[") throw new Error("Expected generate_handler![...]");
      i += 3;
      while (tokens[i] !== "]") {
        // Attributes can contain brackets themselves; never interpret cfg as a command.
        while (tokens[i] === "#" && tokens[i + 1] === "[") {
          i += 2;
          let depth = 1;
          while (depth && i < tokens.length) {
            if (tokens[i] === "[") depth++;
            if (tokens[i] === "]") depth--;
            i++;
          }
        }
        let name = tokens[i++];
        if (!name || !/^(?:r#)?[A-Za-z_]\w*$/.test(name)) {
          throw new Error("Expected command path in generate_handler!");
        }
        while (tokens[i] === "::") {
          name = tokens[i + 1];
          i += 2;
        }
        if (!name || !/^(?:r#)?[A-Za-z_]\w*$/.test(name)) throw new Error("Invalid command path");
        names.add(name.replace(/^r#/, ""));
        if (tokens[i] === ",") i++;
        else if (tokens[i] !== "]") throw new Error("Expected comma in generate_handler!");
      }
    }
  }
  return names;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** Follow the platform service bindings to the SDK, rather than spelling a
 * wrapper name. The checker handles aliases, generics and typed callbacks;
 * declarations/assignments/returns cover the lazy getInvoke and socket bindings. */
const INVOKE_HELPERS = new Set(["tryInvoke", "invokeOrThrow"]);

function isHelperFile(file: ts.SourceFile): boolean {
  return file.fileName.replaceAll("\\", "/").endsWith("src/platform/desktop/nativeInvoke.ts");
}

/** One platform `invoke` call: the command it names and its argument object. */
export interface PlatformInvokeCall {
  readonly command: string;
  readonly file: ts.SourceFile;
  /** The second argument, if the call passes one. */
  readonly args: ts.Expression | undefined;
}

export function platformInvokes(
  program: ts.Program,
  files: ts.SourceFile[],
): {
  commands: Set<string>;
  importers: number;
} {
  const { calls, importers } = platformInvokeCalls(program, files);
  return { commands: new Set(calls.map((call) => call.command)), importers };
}

export function platformInvokeCalls(
  program: ts.Program,
  files: ts.SourceFile[],
): {
  calls: PlatformInvokeCall[];
  importers: number;
} {
  const checker = program.getTypeChecker();
  const calls: PlatformInvokeCall[] = [];
  const assignments = new Map<ts.Symbol, ts.Expression[]>();
  for (const file of files)
    walk(file, (node) => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const symbol = checker.getSymbolAtLocation(node.left);
        if (symbol) assignments.set(symbol, [...(assignments.get(symbol) ?? []), node.right]);
      }
    });
  function isInvoke(expr: ts.Expression, seen = new Set<ts.Node>()): boolean {
    if (seen.has(expr)) return false;
    seen.add(expr);
    if (
      ts.isAwaitExpression(expr) ||
      ts.isParenthesizedExpression(expr) ||
      ts.isNonNullExpression(expr)
    ) {
      return isInvoke(expr.expression, seen);
    }
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expr));
    if (
      type.getCallSignatures().some((sig) => {
        const decl = sig.getDeclaration();
        return (
          decl &&
          decl
            .getSourceFile()
            .fileName.replaceAll("\\", "/")
            .endsWith("@tauri-apps/api/core.d.ts") &&
          decl.name?.getText() === "invoke"
        );
      })
    )
      return true;
    const symbol = checker.getSymbolAtLocation(expr);
    for (const rhs of (symbol && assignments.get(symbol)) ?? []) {
      if (isInvoke(rhs, new Set(seen))) return true;
    }
    for (const decl of symbol?.declarations ?? []) {
      if (
        ts.isVariableDeclaration(decl) &&
        decl.initializer &&
        isInvoke(decl.initializer, new Set(seen))
      )
        return true;
    }
    if (ts.isCallExpression(expr)) {
      const decl = checker.getResolvedSignature(expr)?.getDeclaration();
      if (decl && ts.isFunctionLike(decl) && "body" in decl && decl.body) {
        if (!ts.isBlock(decl.body)) return isInvoke(decl.body, new Set(seen));
        let found = false;
        // Returns of nested functions belong to those functions, not this factory.
        const scan = (node: ts.Node): void => {
          if (ts.isFunctionLike(node)) return;
          if (
            ts.isReturnStatement(node) &&
            node.expression &&
            isInvoke(node.expression, new Set(seen))
          )
            found = true;
          ts.forEachChild(node, scan);
        };
        ts.forEachChild(decl.body, scan);
        return found;
      }
    }
    return false;
  }
  function isInvokeHelper(call: ts.CallExpression): boolean {
    const decl = checker.getResolvedSignature(call)?.getDeclaration();
    return (
      decl !== undefined &&
      ts.isFunctionDeclaration(decl) &&
      isHelperFile(decl.getSourceFile()) &&
      INVOKE_HELPERS.has(decl.name?.text ?? "")
    );
  }
  let importers = 0;
  for (const file of files) {
    let importsTauri = false;
    walk(file, (node) => {
      const specifier = ts.isImportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
      if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith("@tauri-apps/"))
        importsTauri = true;
      if (!ts.isCallExpression(node)) return;
      // `nativeInvoke.ts` is the shared door: its own `invoke` forwards a
      // variable, and each call through its helpers names the command.
      if (isHelperFile(file)) return;
      if (!isInvoke(node.expression) && !isInvokeHelper(node)) return;
      const command = node.arguments[0];
      if (!command || !ts.isStringLiteralLike(command)) {
        throw new Error(`Nonliteral platform command in ${file.fileName}: ${node.getText()}`);
      }
      calls.push({ command: command.text, file, args: node.arguments[1] });
    });
    if (importsTauri) importers++;
  }
  return { calls, importers };
}

/** A key of an invoke call's argument object, and whether the type lets it be absent. */
export interface SentKey {
  readonly name: string;
  readonly optional: boolean;
}

/** The keys a call's argument object carries, read from its type, so a
 *  variable, a spread or a shorthand property counts like a literal key. */
export function sentKeys(program: ts.Program, call: PlatformInvokeCall): SentKey[] {
  if (call.args === undefined) return [];
  const checker = program.getTypeChecker();
  const type = checker.getNonNullableType(checker.getTypeAtLocation(call.args));
  // A conditional object (`cond ? { a } : { a, b }`) is a union: a key in only
  // some members may be absent, so it counts as optional.
  const members = type.isUnion() ? type.types : [type];
  const keys = new Map<string, SentKey>();
  for (const member of members) {
    for (const symbol of checker.getPropertiesOfType(member)) {
      const optional = (symbol.flags & ts.SymbolFlags.Optional) !== 0;
      const seen = keys.get(symbol.name);
      keys.set(symbol.name, { name: symbol.name, optional: optional || (seen?.optional ?? false) });
    }
  }
  for (const [name, key] of keys) {
    const inEvery = members.every((m) => checker.getPropertyOfType(m, name) !== undefined);
    if (!inEvery) keys.set(name, { ...key, optional: true });
  }
  return [...keys.values()];
}

/** A `#[tauri::command]` parameter the webview passes, by its IPC key. */
export interface CommandParam {
  /** The camelCase key Tauri reads the argument from. */
  readonly key: string;
  /** An `Option<_>` parameter reads a missing key as `None`. */
  readonly optional: boolean;
}

export interface CommandSignature {
  readonly name: string;
  readonly params: readonly CommandParam[];
  /** A command that reads the raw request body takes no named arguments. */
  readonly rawBody: boolean;
}

// Arguments Tauri injects from the runtime, never from the webview's object.
const INJECTED_TYPES = new Set(["AppHandle", "State", "Window", "WebviewWindow", "Webview"]);

function snakeToCamel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

function skipAttribute(tokens: string[], i: number): number {
  let depth = 1;
  i += 2;
  while (depth && i < tokens.length) {
    if (tokens[i] === "[") depth++;
    if (tokens[i] === "]") depth--;
    i++;
  }
  return i;
}

function splitParams(tokens: string[]): string[][] {
  const params: string[][] = [];
  let current: string[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token === "<" || token === "(" || token === "[") depth++;
    if (token === ">" || token === ")" || token === "]") depth--;
    if (token === "," && depth === 0) {
      if (current.length) params.push(current);
      current = [];
    } else current.push(token);
  }
  if (current.length) params.push(current);
  return params;
}

function parseCommandAt(tokens: string[], start: number): CommandSignature {
  let i = start;
  while (tokens[i] === "#" && tokens[i + 1] === "[") i = skipAttribute(tokens, i);
  while (tokens[i] !== "fn") {
    if (i >= tokens.length || tokens[i] === "{" || tokens[i] === ";") {
      throw new Error("Expected fn after #[tauri::command]");
    }
    i++;
  }
  const name = tokens[i + 1]!.replace(/^r#/, "");
  i += 2;
  if (tokens[i] === "<") {
    let depth = 0;
    do {
      if (tokens[i] === "<") depth++;
      if (tokens[i] === ">") depth--;
      i++;
    } while (depth);
  }
  if (tokens[i] !== "(") throw new Error(`Expected parameter list for ${name}`);
  let depth = 1;
  const inner: string[] = [];
  for (i++; depth; i++) {
    if (tokens[i] === "(") depth++;
    if (tokens[i] === ")") depth--;
    if (depth) inner.push(tokens[i]!);
  }
  const params: CommandParam[] = [];
  let rawBody = false;
  for (const param of splitParams(inner)) {
    const colon = param.indexOf(":");
    const binding = param.slice(0, colon).filter((t) => t !== "mut");
    const type = param.slice(colon + 1);
    if (colon < 0 || binding.length !== 1) throw new Error(`Unreadable parameter in ${name}`);
    if (type.includes("Request")) {
      rawBody = true;
      continue;
    }
    if (type.some((t) => INJECTED_TYPES.has(t))) continue;
    params.push({ key: snakeToCamel(binding[0]!), optional: type[0] === "Option" });
  }
  return { name, params, rawBody };
}

/** Every `#[tauri::command]` declaration's IPC parameters. A command declared
 *  more than once (per-platform `cfg` variants) is listed once per declaration. */
export function commandSignatures(sources: string[]): CommandSignature[] {
  const out: CommandSignature[] = [];
  for (const source of sources) {
    const tokens = rustTokens(source);
    for (let i = 0; i < tokens.length; i++) {
      if (
        tokens[i] !== "#" ||
        tokens[i + 1] !== "[" ||
        tokens[i + 2] !== "tauri" ||
        tokens[i + 3] !== "::" ||
        tokens[i + 4] !== "command"
      ) {
        continue;
      }
      const end = skipAttribute(tokens, i);
      // `rename_all` changes the IPC keys; this reader assumes Tauri's camelCase.
      if (tokens.slice(i, end).includes("rename_all")) {
        throw new Error("#[tauri::command(rename_all)] is not read by this inventory");
      }
      out.push(parseCommandAt(tokens, end));
    }
  }
  return out;
}

/** What one call gets wrong against one declaration of its command: a key the
 *  command has no parameter for, or a required parameter the call may omit. */
export function argumentMismatches(
  sent: readonly SentKey[],
  signature: CommandSignature,
): string[] {
  if (signature.rawBody) return [];
  const params = new Map(signature.params.map((p) => [p.key, p]));
  const problems: string[] = [];
  for (const key of sent) {
    if (!params.has(key.name)) problems.push(`sends ${key.name}, which is no parameter`);
  }
  const sentByName = new Map(sent.map((k) => [k.name, k]));
  for (const param of signature.params) {
    if (param.optional) continue;
    const key = sentByName.get(param.key);
    if (key === undefined) problems.push(`never sends required ${param.key}`);
    else if (key.optional) problems.push(`may omit required ${param.key}`);
  }
  return problems;
}

export function documentedCount(doc: string, label: string): number | undefined {
  const row = doc.split("\n").find((line) => line.startsWith("|") && line.includes(label));
  const cell = row?.split("|")[2]?.trim();
  return cell !== undefined && /^\d+$/.test(cell) ? Number(cell) : undefined;
}

export function documentedCommands(doc: string): Set<string> {
  const block = /<!-- registered-commands -->\s*```text\n([\s\S]*?)\n```/.exec(doc);
  if (!block) throw new Error("Missing registered command inventory");
  return new Set(block[1]!.trim().split(/\s+/));
}
