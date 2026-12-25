// The baselines a pull request can loosen to make a check pass, and how to read
// each one. scripts/checks/check-baseline-raises.mjs compares them between the
// merge base and the head; this file only says what to read and which way is
// looser.
//
// Each entry reads one file into facts. A fact is { key, value, kind }:
//
//   max       a ceiling: higher is looser, and dropping the key drops the limit
//   min       a floor: lower is looser, and dropping the key drops the floor
//   allow     an allowance whose absence means zero: higher, or a new key, is looser
//   entry     a member of an allow or ignore list: a new member is looser
//   required  a member of a list that switches something on: removing it is looser
//   later     a date: later is looser (compared only when both sides have it)
//
// Dependency-free, like the other scripts in this folder, so the label job
// needs no npm install. The YAML and TOML readers take only the subset these
// files use and throw on anything else, so a format change fails loudly.

// ── Small readers ───────────────────────────────────────────────────────────

const fact = (key, value, kind) => ({ key, value, kind });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Every numeric leaf under `obj`, keyed by its dotted path from `prefix`. */
function numericLeaves(obj, prefix, kind) {
  const out = [];
  const walk = (o, path) => {
    if (isNum(o)) out.push(fact(path, o, kind));
    else if (o && typeof o === "object" && !Array.isArray(o)) {
      for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
    }
  };
  walk(obj, prefix);
  return out;
}

function need(cond, what) {
  if (!cond) throw new Error(what);
}

const json = (read) => (text) => read(JSON.parse(text));

/** One numeric match of `re` (its first group) in `text`; throws unless exactly one. */
function single(text, re, what) {
  const hits = [
    ...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)),
  ];
  need(hits.length === 1, `expected one ${what}, found ${hits.length}`);
  return Number(hits[0][1].replaceAll("_", ""));
}

const NUMBER = String.raw`([0-9][0-9_]*(?:\.[0-9]+)?)`;

/** `const NAME = 12` (TypeScript, JavaScript or Go), as a ceiling. */
const constant = (name) => (text) => [
  fact(
    name,
    single(text, new RegExp(String.raw`\b(?:const|let|var)\s+${name}\b[^=\n]*=\s*${NUMBER}`), name),
    "max",
  ),
];

/** The balanced `open`…`close` block that follows `NAME … =`. */
function literalAfter(text, name, open, close) {
  const decl = new RegExp(String.raw`\b(?:const|let|var)\s+${name}\b[^=\n]*=`).exec(text);
  need(decl, `no declaration of ${name}`);
  const start = text.indexOf(open, decl.index + decl[0].length);
  need(start >= 0, `no ${open} after ${name}`);
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return text.slice(start + 1, i);
  }
  throw new Error(`unbalanced ${open}${close} after ${name}`);
}

/** A `NAME = { "key": number, … }` map literal (TypeScript or Go), as ceilings. */
const mapLiteral = (name) => (text) => {
  const body = literalAfter(text, name, "{", "}");
  const pairs = [...body.matchAll(new RegExp(String.raw`"([^"]+)"\s*:\s*${NUMBER}`, "g"))];
  need(pairs.length > 0, `${name} has no "key": number pairs`);
  return pairs.map((m) => fact(`${name}.${m[1]}`, Number(m[2].replaceAll("_", "")), "max"));
};

/** A `NAME = [ "a", "b" ]` array literal of strings, as list entries. */
const arrayLiteral = (name) => (text) =>
  [...literalAfter(text, name, "[", "]").matchAll(/"([^"\\]*)"/g)].map((m) =>
    fact(`${name}: ${m[1]}`, true, "entry"),
  );

// Comments start at a `#` outside quotes that opens the line or follows a space.
function stripHash(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/**
 * A block-style YAML subset: mappings, sequences of scalars or mappings, flow
 * sequences of scalars, plain and quoted scalars, comments. Anchors, tags,
 * block scalars and flow mappings throw.
 */
export function parseYamlSubset(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const body = stripHash(raw).trimEnd();
    if (!body.trim() || body.trim() === "---") continue;
    if (/\t/.test(body.match(/^\s*/)[0])) throw new Error("YAML: tab indentation");
    const indent = body.length - body.trimStart().length;
    lines.push({ indent, text: body.trimStart() });
  }
  const scalar = (s) => {
    s = s.trim();
    if (/^[&*!|>{]/.test(s)) throw new Error(`YAML: unsupported value ${s}`);
    if (s.startsWith("[")) {
      need(s.endsWith("]"), `YAML: unterminated flow sequence ${s}`);
      const inner = s.slice(1, -1).trim();
      if (!inner) return [];
      need(!/[[\]{}]/.test(inner), `YAML: nested flow value ${s}`);
      return splitOutsideQuotes(inner, ",").map(scalar);
    }
    if (s.startsWith("'")) {
      need(s.endsWith("'") && s.length > 1, `YAML: unterminated quote ${s}`);
      return s.slice(1, -1).replaceAll("''", "'");
    }
    if (s.startsWith('"')) return JSON.parse(s);
    if (s === "true" || s === "false") return s === "true";
    if (s === "null" || s === "~" || s === "") return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  };
  // "key: rest" at the top of a line, or null when the line is a scalar.
  const splitKey = (t) => {
    let end;
    if (t[0] === "'" || t[0] === '"') {
      end = t.indexOf(t[0], 1);
      if (end < 0) return null;
      end++;
    } else {
      const m = /:(\s|$)/.exec(t);
      if (!m) return null;
      end = m.index;
    }
    if (t[end] !== ":" || !(end + 1 === t.length || /\s/.test(t[end + 1]))) return null;
    const rawKey = t.slice(0, end);
    return { key: String(scalar(rawKey)), rest: t.slice(end + 1).trim() };
  };
  let i = 0;
  const block = (indent) => {
    const first = lines[i];
    if (first.text === "-" || first.text.startsWith("- ")) {
      const seq = [];
      while (i < lines.length && lines[i].indent === indent && /^-( |$)/.test(lines[i].text)) {
        const rest = lines[i].text.slice(1).trim();
        if (!rest) {
          i++;
          seq.push(i < lines.length && lines[i].indent > indent ? block(lines[i].indent) : null);
        } else if (splitKey(rest)) {
          // "- key: value" starts a mapping indented under the dash.
          lines[i] = { indent: indent + 2, text: rest };
          seq.push(block(indent + 2));
        } else {
          seq.push(scalar(rest));
          i++;
        }
      }
      return seq;
    }
    const map = {};
    while (i < lines.length && lines[i].indent === indent) {
      const kv = splitKey(lines[i].text);
      need(kv, `YAML: expected "key:" at "${lines[i].text}"`);
      i++;
      if (kv.rest) map[kv.key] = scalar(kv.rest);
      else if (i < lines.length && lines[i].indent > indent) map[kv.key] = block(lines[i].indent);
      else if (i < lines.length && lines[i].indent === indent && /^-( |$)/.test(lines[i].text))
        map[kv.key] = block(indent);
      else map[kv.key] = null;
    }
    need(
      i >= lines.length || lines[i].indent < indent,
      `YAML: bad indentation at "${lines[i]?.text}"`,
    );
    return map;
  };
  if (!lines.length) return {};
  const out = block(lines[0].indent);
  need(i === lines.length, `YAML: unread line "${lines[i]?.text}"`);
  return out;
}

function splitOutsideQuotes(s, sep) {
  const parts = [];
  let quote = null;
  let cur = "";
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === sep) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/**
 * A TOML subset: [table] and [[array.of.tables]] headers, `key = value` with
 * strings (basic, literal and single-line '''literal'''), booleans, numbers,
 * arrays over several lines and inline tables. Dotted keys and dates throw.
 */
export function parseTomlSubset(text) {
  const root = {};
  let table = root;
  let pos = 0;
  const src = text.replace(/\r\n/g, "\n");
  const fail = (what) => {
    const line = src.slice(0, pos).split("\n").length;
    throw new Error(`TOML line ${line}: ${what}`);
  };
  const skip = (newlines) => {
    for (;;) {
      const c = src[pos];
      if (c === " " || c === "\t" || (newlines && c === "\n")) pos++;
      else if (c === "#") while (pos < src.length && src[pos] !== "\n") pos++;
      else return;
    }
  };
  const key = () => {
    if (src[pos] === '"' || src[pos] === "'") return string();
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(pos));
    if (!m) fail("expected a key");
    pos += m[0].length;
    return m[0];
  };
  const string = () => {
    if (src.startsWith("'''", pos)) {
      const end = src.indexOf("'''", pos + 3);
      if (end < 0 || src.slice(pos + 3, end).includes("\n"))
        fail("multi-line strings are not read");
      const s = src.slice(pos + 3, end);
      pos = end + 3;
      return s;
    }
    if (src.startsWith('"""', pos)) fail("multi-line strings are not read");
    const q = src[pos];
    let end = pos + 1;
    while (end < src.length && src[end] !== q && src[end] !== "\n")
      end += q === '"' && src[end] === "\\" ? 2 : 1;
    if (src[end] !== q) fail("unterminated string");
    const raw = src.slice(pos, end + 1);
    pos = end + 1;
    return q === "'" ? raw.slice(1, -1) : JSON.parse(raw);
  };
  const value = () => {
    const c = src[pos];
    if (c === '"' || c === "'") return string();
    if (c === "[") {
      pos++;
      const arr = [];
      for (;;) {
        skip(true);
        if (src[pos] === "]") {
          pos++;
          return arr;
        }
        arr.push(value());
        skip(true);
        if (src[pos] === ",") pos++;
        else if (src[pos] !== "]") fail("expected , or ] in an array");
      }
    }
    if (c === "{") {
      pos++;
      const obj = {};
      for (;;) {
        skip(false);
        if (src[pos] === "}") {
          pos++;
          return obj;
        }
        const k = key();
        skip(false);
        if (src[pos] !== "=") fail("expected = in an inline table");
        pos++;
        skip(false);
        obj[k] = value();
        skip(false);
        if (src[pos] === ",") pos++;
        else if (src[pos] !== "}") fail("expected , or } in an inline table");
      }
    }
    const m = /^(true|false|[+-]?[0-9][0-9_]*(?:\.[0-9_]+)?)(?=[\s,\]}#]|$)/.exec(src.slice(pos));
    if (!m) fail("unsupported value");
    pos += m[0].length;
    return m[1] === "true" ? true : m[1] === "false" ? false : Number(m[1].replaceAll("_", ""));
  };
  const descend = (path, arrayTable) => {
    let t = root;
    path.forEach((k, idx) => {
      const last = idx === path.length - 1;
      if (last && arrayTable) {
        t[k] ??= [];
        if (!Array.isArray(t[k])) fail(`${k} is not an array of tables`);
        t[k].push({});
        t = t[k].at(-1);
      } else {
        t[k] ??= {};
        t = Array.isArray(t[k]) ? t[k].at(-1) : t[k];
      }
    });
    return t;
  };
  for (;;) {
    skip(true);
    if (pos >= src.length) return root;
    if (src[pos] === "[") {
      const arrayTable = src[pos + 1] === "[";
      pos += arrayTable ? 2 : 1;
      const path = [];
      for (;;) {
        skip(false);
        path.push(key());
        skip(false);
        if (src[pos] === ".") pos++;
        else break;
      }
      if (!src.startsWith(arrayTable ? "]]" : "]", pos)) fail("unterminated table header");
      pos += arrayTable ? 2 : 1;
      table = descend(path, arrayTable);
    } else {
      const k = key();
      skip(false);
      if (src[pos] !== "=") fail(`expected = after ${k}`);
      pos++;
      skip(false);
      table[k] = value();
    }
    skip(false);
    if (pos < src.length && src[pos] !== "\n") fail("trailing text");
  }
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

// ── File readers ────────────────────────────────────────────────────────────

const duplication = json((d) => [
  fact("percentage", d.percentage, "max"),
  fact("duplicatedLines", d.duplicatedLines, "max"),
]);

function bundleBudgets(d) {
  const out = [
    fact("startup.budget", d.startup?.budget, "max"),
    fact("css.budget", d.css?.budget, "max"),
    fact("growth.limit", d.growth?.limit, "max"),
  ];
  for (const [name, spec] of Object.entries(d.chunks ?? {})) {
    out.push(fact(`chunks.${name}.budget`, spec.budget, "max"));
    if (spec.lazy === true) out.push(fact(`chunks.${name} must stay lazy`, true, "required"));
  }
  return out;
}

function coverageFloorClient(d) {
  const out = ["aggregate", "branches", "functions", "lines"].map((k) => fact(k, d[k], "min"));
  for (const [glob, floors] of Object.entries(d.globs ?? {})) {
    for (const [metric, v] of Object.entries(floors))
      out.push(fact(`globs.${glob}.${metric}`, v, "min"));
  }
  return out;
}

const coverageFloorServer = (d) => [
  fact("aggregate", d.aggregate, "min"),
  ...Object.entries(d.packages ?? {}).map(([p, v]) => fact(`packages.${p}`, v, "min")),
  ...strings(d.exclude).map((p) => fact(`exclude: ${p}`, true, "entry")),
];

function quarantine(d) {
  const out = [];
  for (const q of d.quarantine ?? []) {
    const id = `${q.file} :: ${q.title}`;
    out.push(fact(id, true, "entry"));
    if (typeof q.expires === "string") out.push(fact(`${id} expires`, q.expires, "later"));
  }
  return out;
}

const knip = (d) => [
  ...[
    "ignore",
    "ignoreBinaries",
    "ignoreDependencies",
    "ignoreFiles",
    "ignoreMembers",
    "ignoreUnresolved",
  ].flatMap((k) => strings(d[k]).map((v) => fact(`${k}: ${v}`, true, "entry"))),
  fact("ignoreExportsUsedInFile", d.ignoreExportsUsedInFile === true ? 1 : 0, "allow"),
];

function gitleaks(text) {
  const d = parseTomlSubset(text);
  const out = [];
  if (d.extend?.useDefault === true) out.push(fact("extend.useDefault", true, "required"));
  const lists = [...(d.allowlists ?? []), ...(d.allowlist ? [d.allowlist] : [])];
  for (const list of lists) {
    const rules = strings(list.targetRules).length ? strings(list.targetRules) : ["(every rule)"];
    for (const field of ["paths", "regexes", "stopwords", "commits"]) {
      for (const v of strings(list[field])) {
        for (const rule of rules) out.push(fact(`${rule} allows ${field} ${v}`, true, "entry"));
      }
    }
  }
  for (const rule of d.rules ?? []) out.push(fact(`custom rule ${rule.id}`, true, "entry"));
  return out;
}

const ids = (list) => (list ?? []).map((x) => (typeof x === "string" ? x : x?.id)).filter(Boolean);

function cargoDeny(text) {
  const d = parseTomlSubset(text);
  return [
    ...ids(d.advisories?.ignore).map((id) => fact(`advisories.ignore: ${id}`, true, "entry")),
    ...strings(d.licenses?.allow).map((l) => fact(`licenses.allow: ${l}`, true, "entry")),
    ...ids(d.bans?.skip).map((c) => fact(`bans.skip: ${c}`, true, "entry")),
    ...ids(d.bans?.["skip-tree"]).map((c) => fact(`bans.skip-tree: ${c}`, true, "entry")),
  ];
}

function golangci(text) {
  const d = parseYamlSubset(text);
  const s = d.linters?.settings ?? {};
  const out = [
    ...strings(d.linters?.enable).map((l) => fact(`linters.enable: ${l}`, true, "required")),
    ...strings(d.linters?.disable).map((l) => fact(`linters.disable: ${l}`, true, "entry")),
    ...strings(s.errcheck?.["exclude-functions"]).map((f) =>
      fact(`errcheck.exclude-functions: ${f}`, true, "entry"),
    ),
    ...strings(s.gosec?.excludes).map((r) => fact(`gosec.excludes: ${r}`, true, "entry")),
    ...strings(s.gocritic?.["disabled-checks"]).map((c) =>
      fact(`gocritic.disabled-checks: ${c}`, true, "entry"),
    ),
    ...strings(s.gocritic?.["enabled-tags"]).map((t) =>
      fact(`gocritic.enabled-tags: ${t}`, true, "required"),
    ),
    ...strings(s.staticcheck?.checks).map((c) =>
      c.startsWith("-")
        ? fact(`staticcheck.checks: ${c}`, true, "entry")
        : fact(`staticcheck.checks: ${c}`, true, "required"),
    ),
    fact("funlen.lines", s.funlen?.lines, "max"),
    fact("funlen.statements", s.funlen?.statements, "max"),
    fact("cyclop.max-complexity", s.cyclop?.["max-complexity"], "max"),
    fact("nestif.min-complexity", s.nestif?.["min-complexity"], "max"),
    fact("dupl.threshold", s.dupl?.threshold, "max"),
    fact("nakedret.max-func-lines", s.nakedret?.["max-func-lines"], "max"),
    fact("nolintlint.allow-unused", s.nolintlint?.["allow-unused"] === true ? 1 : 0, "allow"),
    ...(s.nolintlint?.["require-specific"] === true
      ? [fact("nolintlint.require-specific", true, "required")]
      : []),
    ...(d.linters?.exclusions?.rules ?? []).map((r) =>
      fact(`exclusions.rules: ${JSON.stringify(r)}`, true, "entry"),
    ),
    ...strings(d.linters?.exclusions?.paths).map((p) =>
      fact(`exclusions.paths: ${p}`, true, "entry"),
    ),
    ...strings(d.formatters?.exclusions?.paths).map((p) =>
      fact(`formatters.exclusions.paths: ${p}`, true, "entry"),
    ),
  ];
  return out.filter((f) => f.kind !== "max" || f.value !== undefined);
}

const ignoreLines = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => fact(l, true, "entry"));

/**
 * An Android Lint baseline: each <issue> is an accepted finding, keyed by its
 * id and file (not its line, which moves with unrelated edits). A repeat of
 * the same key counts up, so a second accepted issue is a new entry.
 */
function lintBaseline(text) {
  need(/<issues\b[^>]*\btype="baseline"/.test(text), 'Lint baseline: no <issues type="baseline">');
  const seen = new Map();
  const out = [];
  for (const [, body] of text.matchAll(/<issue\b([\s\S]*?)<\/issue>/g)) {
    const id = /\bid="([^"]+)"/.exec(body)?.[1];
    const file = /<location\b[^>]*\bfile="([^"]+)"/.exec(body)?.[1];
    need(id && file, "Lint baseline: an <issue> without an id or a location file");
    const key = `${id} in ${file}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    out.push(fact(n === 1 ? key : `${key} #${n}`, true, "entry"));
  }
  return out;
}

// ── The inventory ───────────────────────────────────────────────────────────
// `file` is repository-relative. `looser` is how the hand-off and the docs say
// which way the baseline loosens.

const dup = (file, what) => ({
  file,
  what: `${what} duplication baseline`,
  looser: "higher",
  read: duplication,
});

const cap = (file, name, what) => ({ file, what, looser: "higher", read: constant(name) });

export const INVENTORY = [
  // Sizes and timings
  {
    file: "Client/bundle-budgets.json",
    what: "bundle budgets",
    looser: "a budget higher or removed; a chunk no longer lazy",
    read: json(bundleBudgets),
  },
  {
    file: "Client/artifact-size-budget.json",
    what: "installer size budgets",
    looser: "a budget higher or removed",
    read: json((d) => numericLeaves(d.targets, "targets", "max")),
  },
  {
    file: "Client/main-page-budget.json",
    what: "main page load budget",
    looser: "higher",
    read: json((d) => [fact("budgetMs", d.budgetMs, "max")]),
  },
  {
    file: "Client/voice-join-budget.json",
    what: "voice join budget",
    looser: "higher",
    read: json((d) => [fact("budgetMs", d.budgetMs, "max")]),
  },
  {
    file: "Server/testdata/bench/query-baseline.json",
    what: "query allocation baseline",
    looser: "higher allocsPerOp",
    read: json((d) =>
      Object.entries(d.benchmarks ?? {}).map(([b, v]) =>
        fact(`${b}.allocsPerOp`, v.allocsPerOp, "max"),
      ),
    ),
  },
  // Coverage and mutation floors
  {
    file: "Client/coverage-floor.json",
    what: "client coverage floors",
    looser: "a floor lower or removed",
    read: json(coverageFloorClient),
  },
  {
    file: "Server/coverage-floor.json",
    what: "server coverage floors",
    looser: "a floor lower or removed; a longer exclude list",
    read: json(coverageFloorServer),
  },
  {
    file: "Client/stryker.config.mjs",
    what: "mutation break threshold",
    looser: "lower",
    read: (t) => [
      fact(
        "thresholds.break",
        single(t, new RegExp(String.raw`\bbreak:\s*${NUMBER}`), "break:"),
        "min",
      ),
    ],
  },
  {
    file: "Client/tests/mutation/stryker.ci.config.mjs",
    what: "permissions mutation break threshold",
    looser: "lower",
    read: (t) => [
      fact(
        "thresholds.break",
        single(t, new RegExp(String.raw`\bbreak:\s*${NUMBER}`), "break:"),
        "min",
      ),
    ],
  },
  // Duplication
  dup("scripts/checks/test-duplication-baseline.json", "client test"),
  dup("scripts/checks/server-test-duplication-baseline.json", "server test"),
  dup("scripts/checks/client-colocated-test-duplication-baseline.json", "client colocated test"),
  dup("scripts/checks/client-src-duplication-baseline.json", "client source"),
  dup("scripts/checks/server-src-duplication-baseline.json", "server source"),
  dup("scripts/checks/rust-duplication-baseline.json", "Rust"),
  // End-to-end skips, quarantine and accessibility
  {
    file: "Client/tests/e2e/config/playwright.config.prod.ts",
    what: "e2e skip budget (parity)",
    looser: "higher",
    read: (t) => [
      fact(
        "skip budget max",
        single(t, /skipBudget\.ts"\),\s*\{\s*max:\s*(\d+)/, "skip budget"),
        "max",
      ),
    ],
  },
  {
    file: "Client/tests/e2e/config/playwright.config.smoke.ts",
    what: "e2e skip budget (smoke)",
    looser: "higher",
    read: (t) => [
      fact(
        "skip budget max",
        single(t, /skipBudget\.ts"\),\s*\{\s*max:\s*(\d+)/, "skip budget"),
        "max",
      ),
    ],
  },
  {
    file: "Client/tests/e2e/quarantine.json",
    what: "e2e quarantine list",
    looser: "a new entry; a later expiry",
    read: json(quarantine),
  },
  cap("Client/scripts/check-quarantine.mjs", "MAX_QUARANTINE_DAYS", "longest quarantine"),
  {
    file: "Client/tests/e2e/a11y-baseline.json",
    what: "accessibility violation baseline",
    looser: "a higher or new count",
    read: json((d) => numericLeaves(d, "", "allow")),
  },
  // Shrink-only allow lists
  {
    file: "Client/tests/session-state-allowlist.json",
    what: "session-state allow list",
    looser: "a new entry",
    read: json((d) =>
      (d.entries ?? []).map((e) => fact(`${e.file} :: ${e.binding}`, true, "entry")),
    ),
  },
  {
    file: "Client/tests/lifecycle-guard-baseline.json",
    what: "lifecycle guard baseline",
    looser: "a new entry",
    read: json((d) => strings(d.files).map((f) => fact(f, true, "entry"))),
  },
  {
    file: "Client/vitest.config.ts",
    what: "node-process test list",
    looser: "a new entry",
    read: arrayLiteral("NODE_PROCESS_FILES"),
  },
  {
    file: "Client/scripts/admin-types-baseline.json",
    what: "admin panel type-error baseline",
    looser: "a higher or new count",
    read: json((d) => numericLeaves(d.files, "", "allow")),
  },
  {
    file: "Client/scripts/ui-strings-baseline.json",
    what: "UI string baseline",
    looser: "a higher or new count",
    read: json((d) => numericLeaves(d, "", "allow")),
  },
  {
    file: "Client/scripts/layer-baseline.json",
    what: "layer import baseline",
    looser: "a higher or new count",
    read: json((d) => [
      ...numericLeaves(d.sanctioned, "sanctioned", "allow"),
      ...numericLeaves(d.debt, "debt", "allow"),
    ]),
  },
  {
    file: "scripts/checks/comment-id-baseline.json",
    what: "comment-id baseline",
    looser: "a higher or new count",
    read: json((d) => numericLeaves(d, "", "allow")),
  },
  // Cap constants in checks
  cap("scripts/checks/check-comment-ids.mjs", "TOTAL_CAP", "comment-id total cap"),
  cap("Client/tests/unit/layer-baseline.test.ts", "DEBT_SITE_CAP", "layer debt cap"),
  {
    file: "Client/tests/unit/source-file-size.test.ts",
    what: "source file size caps",
    looser: "higher",
    read: (t) => [...constant("MAX_LINES")(t), ...constant("OVER_LIMIT_CAP")(t)],
  },
  cap("Client/tests/unit/test-file-size.test.ts", "MAX_LINES", "test file size cap"),
  cap("Client/tests/unit/rust-source-limits.test.ts", "MAX_LINES", "Rust file size cap"),
  cap("Client/tests/unit/pages-size-ratchet.test.ts", "PAGES_LINE_CAP", "pages line cap"),
  {
    file: "Client/tests/unit/registration-points.test.ts",
    what: "registration point caps",
    looser: "higher",
    read: (t) => [...mapLiteral("lineCaps")(t), ...constant("dispatcherOnCap")(t)],
  },
  {
    file: "Client/tests/unit/fuzz-entry-points.test.ts",
    what: "client fuzz gap ceilings",
    looser: "higher",
    read: (t) => [...constant("clientGapCeiling")(t), ...constant("commandGapCeiling")(t)],
  },
  cap("Server/invariants/fuzz_entry_table.go", "fuzzGapCeiling", "server fuzz gap ceiling"),
  cap(
    "Server/invariants/unused_exports_test.go",
    "unusedExportAllowCeiling",
    "unused export allow ceiling",
  ),
  {
    file: "Server/comment_share_test.go",
    what: "Go comment share ceilings",
    looser: "higher",
    read: (t) => [
      ...constant("commentShareTotalCeiling")(t),
      ...constant("commentShareDefault")(t),
      ...constant("commentShareMinLines")(t),
      ...mapLiteral("commentShareCeilings")(t),
    ],
  },
  // Lint, scanner and policy lists
  {
    file: "Server/.golangci.yml",
    what: "golangci-lint configuration",
    looser: "a linter or check removed; a longer exclude list; a higher limit",
    read: golangci,
  },
  {
    file: "Client/knip.json",
    what: "knip ignore lists",
    looser: "a new ignore entry",
    read: json(knip),
  },
  {
    file: ".gitleaks.toml",
    what: "gitleaks allow lists",
    looser: "a new allowed path, regex or rule",
    read: gitleaks,
  },
  {
    file: "osv-scanner.toml",
    what: "osv-scanner ignored advisories",
    looser: "a new entry",
    read: (t) => ids(parseTomlSubset(t).IgnoredVulns).map((id) => fact(id, true, "entry")),
  },
  {
    file: "Client/src-tauri/deny.toml",
    what: "cargo-deny exceptions",
    looser: "a new ignored advisory, allowed license or skipped crate",
    read: cargoDeny,
  },
  {
    file: "Client/src-tauri/.cargo/audit.toml",
    what: "cargo-audit ignored advisories",
    looser: "a new entry",
    read: (t) => ids(parseTomlSubset(t).advisories?.ignore).map((id) => fact(id, true, "entry")),
  },
  {
    file: "Client/src-tauri/clippy.toml",
    what: "clippy disallowed methods",
    looser: "a method removed",
    read: (t) =>
      (parseTomlSubset(t)["disallowed-methods"] ?? []).map((m) =>
        fact(m.path ?? String(m), true, "required"),
      ),
  },
  {
    file: "Client/src-tauri/gen/android/app/lint-baseline.xml",
    what: "Android Lint baseline",
    looser: "a new accepted issue",
    read: lintBaseline,
  },
  {
    file: ".prettierignore",
    what: "Prettier ignore list",
    looser: "a new line",
    read: ignoreLines,
  },
];
