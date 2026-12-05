import ts from "typescript";

/** One `defineCatalog(ns, {...})` result: the accessor it is exported as and every key it holds. */
export interface CatalogKeys {
  readonly ns: string;
  readonly accessor: string;
  readonly keys: readonly string[];
}

interface KeyPattern {
  readonly prefix: string;
  readonly suffix: string;
}

/** Key text a source file hands to something, tagged with the catalog accessor that consumes it. */
interface KeyUse {
  readonly accessor: string | undefined;
  /** Catalog accessors the using file mentions. */
  readonly near: ReadonlySet<string>;
  readonly literal?: string;
  readonly pattern?: KeyPattern;
}

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.ES2023, true);
}

function isKeyLiteral(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** The prefix and suffix a template (or `"a." + x` concatenation) pins down; null when it pins nothing. */
function patternOf(node: ts.Node): KeyPattern | null {
  if (ts.isTemplateExpression(node)) {
    const last = node.templateSpans[node.templateSpans.length - 1];
    const suffix = last === undefined ? "" : last.literal.text;
    return node.head.text === "" && suffix === "" ? null : { prefix: node.head.text, suffix };
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    isKeyLiteral(node.left)
  ) {
    return node.left.text === "" ? null : { prefix: node.left.text, suffix: "" };
  }
  return null;
}

/**
 * Whether `key` is covered by `pattern`. The dynamic middle stands for one
 * value, so it never contains a dot: `status.${s}` covers `status.idle` but not
 * `status.duration.15m`, which has to be named somewhere on its own.
 */
export function patternCovers(pattern: KeyPattern, key: string): boolean {
  const { prefix, suffix } = pattern;
  if (key.length < prefix.length + suffix.length) return false;
  if (!key.startsWith(prefix) || !key.endsWith(suffix)) return false;
  return !key.slice(prefix.length, key.length - suffix.length).includes(".");
}

function objectKeys(
  obj: ts.ObjectLiteralExpression,
  spreads: ReadonlyMap<string, ts.ObjectLiteralExpression>,
): string[] {
  const out: string[] = [];
  for (const prop of obj.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const target = spreads.get(prop.expression.getText());
      if (target === undefined)
        throw new Error(`catalog spreads unknown object ${prop.expression.getText()}`);
      out.push(...objectKeys(target, spreads));
    } else if (
      ts.isPropertyAssignment(prop) &&
      (isKeyLiteral(prop.name) || ts.isIdentifier(prop.name))
    ) {
      out.push(prop.name.text);
    } else {
      throw new Error(`catalog entry is not a plain key: ${prop.getText()}`);
    }
  }
  return out;
}

/** Every catalog defined in `sources` (a map of path to text), with spread entry objects resolved. */
export function collectCatalogs(sources: Readonly<Record<string, string>>): {
  catalogs: CatalogKeys[];
  definitionNodes: Map<string, ts.Node[]>;
  parsed: ts.SourceFile[];
} {
  const parsed = Object.entries(sources).map(([file, text]) => parse(file, text));
  const objects = new Map<string, ts.ObjectLiteralExpression>();
  const calls: { accessor: string; ns: string; obj: ts.ObjectLiteralExpression; file: string }[] =
    [];
  const definitionNodes = new Map<string, ts.Node[]>();
  for (const sf of parsed) {
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer !== undefined &&
        ts.isIdentifier(node.name)
      ) {
        const init = unwrap(node.initializer);
        if (ts.isObjectLiteralExpression(init)) {
          objects.set(node.name.text, init);
          if (sf.fileName.startsWith("i18n/"))
            definitionNodes.set(sf.fileName, [...(definitionNodes.get(sf.fileName) ?? []), init]);
        } else if (ts.isCallExpression(init) && init.expression.getText() === "defineCatalog") {
          const [nsArg, objArg] = init.arguments;
          const obj = objArg === undefined ? undefined : unwrap(objArg);
          if (
            nsArg !== undefined &&
            isKeyLiteral(nsArg) &&
            obj !== undefined &&
            ts.isObjectLiteralExpression(obj)
          ) {
            calls.push({ accessor: node.name.text, ns: nsArg.text, obj, file: sf.fileName });
            definitionNodes.set(sf.fileName, [...(definitionNodes.get(sf.fileName) ?? []), obj]);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const catalogs = calls.map((c) => ({
    ns: c.ns,
    accessor: c.accessor,
    keys: objectKeys(c.obj, objects),
  }));
  return { catalogs, definitionNodes, parsed };
}

/** Local name to catalog accessor, for `import { fooText as t }` and `const t = fooText`. */
function accessorAliases(sf: ts.SourceFile, accessors: ReadonlySet<string>): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const name of accessors) aliases.set(name, name);
  const visit = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && node.propertyName !== undefined) {
      const orig = node.propertyName.text;
      if (accessors.has(orig)) aliases.set(node.name.text, orig);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isIdentifier(node.initializer) &&
      accessors.has(node.initializer.text)
    ) {
      aliases.set(node.name.text, node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return aliases;
}

function mentionedAccessors(sf: ts.SourceFile, aliases: ReadonlyMap<string, string>): Set<string> {
  const mentioned = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const accessor = aliases.get(node.text);
      if (accessor !== undefined) mentioned.add(accessor);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return mentioned;
}

function collectUses(
  sf: ts.SourceFile,
  accessors: ReadonlySet<string>,
  skip: readonly ts.Node[],
): KeyUse[] {
  const aliases = accessorAliases(sf, accessors);
  const near = mentionedAccessors(sf, aliases);
  const uses: KeyUse[] = [];
  const consumed = new Set<ts.Node>();
  const pushKey = (node: ts.Node, accessor: string | undefined): boolean => {
    if (isKeyLiteral(node)) {
      uses.push({ accessor, near, literal: node.text });
      return true;
    }
    const pattern = patternOf(node);
    if (pattern === null) return false;
    uses.push({ accessor, near, pattern });
    return true;
  };
  // Every key text inside a call's first argument (`t(ok ? "a" : "b")`) belongs to that accessor.
  const consume = (arg: ts.Node, accessor: string): void => {
    if (pushKey(arg, accessor)) consumed.add(arg);
    ts.forEachChild(arg, (child) => consume(child, accessor));
  };
  const visit = (node: ts.Node): void => {
    if (skip.includes(node)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const accessor = aliases.get(node.expression.text);
      const first = node.arguments[0];
      if (accessor !== undefined && first !== undefined) consume(first, accessor);
    }
    if (!consumed.has(node)) pushKey(node, undefined);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return uses;
}

/**
 * `ns:key` for every catalog key that no source reaches.
 *
 * A key is reached when
 * - a call to its catalog's accessor (under any import alias) passes the key
 *   literally, or through a template whose prefix and suffix cover it; or
 * - a dotted key sits as a literal or covering template anywhere else in the
 *   sources, for a key carried through a helper or a lookup table
 *   (`copyWithToast(text, "toast.userIdCopied", ...)`). A literal that another
 *   catalog's accessor consumes does not count for this one, so a same-named
 *   key in two catalogs is judged on its own.
 *
 * Dotless keys ("title", "done") are too common as plain strings to match
 * anywhere else, so they need an accessor call or a literal in a file that
 * mentions their catalog's accessor.
 */
export function findUnusedKeys(sources: Readonly<Record<string, string>>): string[] {
  const { catalogs, definitionNodes, parsed } = collectCatalogs(sources);
  const accessors = new Set(catalogs.map((c) => c.accessor));
  const uses: KeyUse[] = [];
  for (const sf of parsed) {
    uses.push(...collectUses(sf, accessors, definitionNodes.get(sf.fileName) ?? []));
  }
  const unused: string[] = [];
  for (const catalog of catalogs) {
    for (const key of catalog.keys) {
      const reached = uses.some((use) => {
        if (use.accessor !== undefined && use.accessor !== catalog.accessor) return false;
        if (use.accessor === undefined && !key.includes(".") && !use.near.has(catalog.accessor)) {
          return false;
        }
        return (
          use.literal === key || (use.pattern !== undefined && patternCovers(use.pattern, key))
        );
      });
      if (!reached) unused.push(`${catalog.ns}:${key}`);
    }
  }
  return unused;
}
