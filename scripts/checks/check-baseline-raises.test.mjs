import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INVENTORY, parseTomlSubset, parseYamlSubset } from "./baseline-inventory.mjs";
import {
  INVENTORY_FILE,
  RAISE_LABEL,
  findLoosened,
  looserFacts,
  parseRenames,
  report,
  watchedFiles,
} from "./check-baseline-raises.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const real = (p) => readFileSync(join(ROOT, p), "utf8");
const entryFor = (file) => INVENTORY.find((e) => e.file === file);

// Two trees as { path: text }; files not named are absent. The inventory
// module's own text is compared only when a test puts it in the base tree.
const inventoryText = real(INVENTORY_FILE);
function compare(base, head, { renames, inventory } = {}) {
  const tree = (t) => (p) => (p in t ? t[p] : null);
  return findLoosened({
    readBase: tree(base),
    readHead: tree(head),
    renames: new Map(Object.entries(renames ?? {})),
    inventory: inventory ?? INVENTORY.filter((e) => e.file in head),
  });
}
const keys = (r) => r.loosened.map((l) => `${l.file} ${l.key}: ${l.old} -> ${l.new}`);
const edit = (file, fn) => {
  const d = JSON.parse(real(file));
  fn(d);
  return JSON.stringify(d, null, 2);
};

// ── each kind of baseline, both directions ──────────────────────────────────

test("a raised bundle budget or growth limit is loosened, a lowered one is not", () => {
  const f = "Client/bundle-budgets.json";
  const { startup, growth } = JSON.parse(real(f));
  const up = edit(f, (d) => {
    d.startup.budget += 500;
    d.growth.limit += 1;
  });
  const down = edit(f, (d) => {
    d.chunks.MainPage.budget -= 500;
    d.growth.limit -= 1;
  });
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: up })), [
    `${f} startup.budget: ${startup.budget} -> ${startup.budget + 500}`,
    `${f} growth.limit: ${growth.limit} -> ${growth.limit + 1}`,
  ]);
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: down })), []);
});

test("a removed chunk budget and a chunk that stops being lazy are loosened; a new chunk is not", () => {
  const f = "Client/bundle-budgets.json";
  const screenShare = JSON.parse(real(f)).chunks.screenShare.budget;
  const head = edit(f, (d) => {
    delete d.chunks.screenShare;
    delete d.chunks.window.lazy;
    d.chunks.brandNew = { budget: 1000, note: "x" };
  });
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: head })).sort(), [
    `${f} chunks.screenShare must stay lazy: present -> absent`,
    `${f} chunks.screenShare.budget: ${screenShare} -> absent`,
    `${f} chunks.window must stay lazy: present -> absent`,
  ]);
});

test("a lowered coverage floor is loosened, a raised one and a new glob floor are not", () => {
  const f = "Server/coverage-floor.json";
  const head = edit(f, (d) => {
    d.packages.api = 80;
    d.packages.auth = 99;
    d.packages.newpkg = 90;
  });
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: head })), [
    `${f} packages.api: 87.1 -> 80`,
  ]);
  const c = "Client/coverage-floor.json";
  const clientHead = edit(c, (d) => {
    d.branches = 89;
    delete d.globs["src/lib/ws.ts"];
  });
  assert.equal(compare({ [c]: real(c) }, { [c]: clientHead }).loosened.length, 5);
});

test("a longer coverage exclude list is loosened, a shorter one is not", () => {
  const f = "Server/coverage-floor.json";
  const longer = edit(f, (d) => d.exclude.push("ws"));
  const shorter = edit(f, (d) => d.exclude.pop());
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: longer })), [
    `${f} exclude: ws: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: shorter })), []);
});

test("duplication baselines: a rise in either number is loosened", () => {
  const f = "scripts/checks/rust-duplication-baseline.json";
  const base = JSON.stringify({ percentage: 0.9, duplicatedLines: 500, clones: 40 });
  const up = JSON.stringify({ percentage: 0.8, duplicatedLines: 510, clones: 30 });
  const down = JSON.stringify({ percentage: 0.8, duplicatedLines: 490, clones: 50 });
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: up })), [`${f} duplicatedLines: 500 -> 510`]);
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: down })), []);
});

test("quarantine: a new entry and a later expiry are loosened, an earlier expiry is not", () => {
  const f = "Client/tests/e2e/quarantine.json";
  const q = (entries) => JSON.stringify({ quarantine: entries });
  const e = (title, expires) => ({
    file: "a.spec.ts",
    title,
    reason: "r",
    owner: "ci",
    added: "2026-12-01",
    expires,
  });
  const base = q([e("one", "2027-01-01")]);
  assert.deepEqual(
    keys(compare({ [f]: base }, { [f]: q([e("one", "2027-01-01"), e("two", "2027-01-01")]) })),
    [`${f} a.spec.ts :: two: absent -> present`],
  );
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: q([e("one", "2027-02-01")]) })), [
    `${f} a.spec.ts :: one expires: 2027-01-01 -> 2027-02-01`,
  ]);
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: q([e("one", "2026-12-20")]) })), []);
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: q([]) })), []);
});

test("allowance counts: a higher or new count is loosened, a removed one is not", () => {
  const f = "Client/tests/e2e/a11y-baseline.json";
  const base = JSON.stringify({ main: { "color-contrast": 3 }, call: { "color-contrast": 1 } });
  const head = JSON.stringify({ main: { "color-contrast": 4 }, invite: { "button-name": 1 } });
  assert.deepEqual(keys(compare({ [f]: base }, { [f]: head })), [
    `${f} main.color-contrast: 3 -> 4`,
    `${f} invite.button-name: 0 -> 1`,
  ]);
});

test("allow lists: a new entry is loosened, a removed one is not", () => {
  const f = "Client/tests/session-state-allowlist.json";
  const head = edit(f, (d) =>
    d.entries.push({ file: "x.ts", binding: "y", category: "c", reason: "r" }),
  );
  const shorter = edit(f, (d) => d.entries.shift());
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: head })), [
    `${f} x.ts :: y: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: real(f) }, { [f]: shorter })), []);
});

test("cap constants and map literals in code: a raise is loosened, a cut is not", () => {
  const f = "Server/comment_share_test.go";
  const src = real(f);
  const raised = src
    .replace(/("auth":\s*)19\.0/, "$119.5")
    .replace(/commentShareTotalCeiling = 16\.0/, "commentShareTotalCeiling = 15.0");
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: raised })), [
    `${f} commentShareCeilings.auth: 19 -> 19.5`,
  ]);
  const t = "Client/tests/unit/pages-size-ratchet.test.ts";
  const pages = real(t);
  assert.deepEqual(
    keys(
      compare(
        { [t]: pages },
        { [t]: pages.replace(/PAGES_LINE_CAP = \d+/, "PAGES_LINE_CAP = 99999") },
      ),
    ),
    [`${t} PAGES_LINE_CAP: 8700 -> 99999`],
  );
});

test("e2e skip budgets and mutation break thresholds are read from the configs", () => {
  const p = "Client/tests/e2e/config/playwright.config.prod.ts";
  const prod = real(p);
  assert.deepEqual(keys(compare({ [p]: prod }, { [p]: prod.replace(/max: 8/, "max: 9") })), [
    `${p} skip budget max: 8 -> 9`,
  ]);
  const s = "Client/tests/mutation/stryker.ci.config.mjs";
  const stryker = real(s);
  assert.deepEqual(
    keys(compare({ [s]: stryker }, { [s]: stryker.replace("break: 90", "break: 85") })),
    [`${s} thresholds.break: 90 -> 85`],
  );
  assert.deepEqual(
    keys(compare({ [s]: stryker }, { [s]: stryker.replace("break: 90", "break: 95") })),
    [],
  );
});

test("golangci-lint: a dropped linter, a new exclusion or a higher limit is loosened", () => {
  const f = "Server/.golangci.yml";
  const src = real(f);
  const head = src
    .replace("    - nakedret #", "    - unconvert2 #")
    .replace("        - G706 #", "        - G706\n        - G101 #")
    .replace("max-complexity: 20", "max-complexity: 25")
    .replace("lines: 100", "lines: 90");
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: head })).sort(), [
    `${f} cyclop.max-complexity: 20 -> 25`,
    `${f} gosec.excludes: G101: absent -> present`,
    `${f} linters.enable: nakedret: present -> absent`,
  ]);
});

test("gitleaks: a new allowed path or a rule added to an allow list is loosened", () => {
  const f = ".gitleaks.toml";
  const src = real(f);
  const head = src
    .replace(`  '''^protocol/fixtures/''',\n`, `  '''^protocol/fixtures/''',\n  '''^scratch/''',\n`)
    .replace(`targetRules = ["gcp-api-key"]`, `targetRules = ["gcp-api-key", "jwt"]`);
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: head })).sort(), [
    `${f} generic-api-key allows paths ^scratch/: absent -> present`,
    `${f} jwt allows paths ^Client/tauri-client/src/lib/tenor\\.ts$: absent -> present`,
  ]);
});

test("scanner ignore lists: a new ignored advisory is loosened, a dropped one is not", () => {
  const f = "osv-scanner.toml";
  const src = real(f);
  const more = `${src}\n[[IgnoredVulns]]\nid = "GHSA-xxxx"\nreason = "r"\n`;
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: more })), [
    `${f} GHSA-xxxx: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: more }, { [f]: src })), []);
  const c = "Client/src-tauri/clippy.toml";
  const clippy = real(c);
  const fewer = clippy.replace(/\s*\{ path = "tokio::fs::write"[^\n]*/, "");
  assert.deepEqual(keys(compare({ [c]: clippy }, { [c]: fewer })), [
    `${c} tokio::fs::write: present -> absent`,
  ]);
});

test("Android Lint baseline: a new accepted issue is loosened; a removed one or a moved line is not", () => {
  const f = "Client/src-tauri/gen/android/app/lint-baseline.xml";
  // The real baseline may be empty; one accepted issue is added on top of it.
  const empty = real(f);
  const issue = (id, file, line = 9) =>
    `    <issue id="${id}" message="m">\n        <location file="${file}" line="${line}"/>\n    </issue>\n`;
  const add = (text, ...issues) => text.replace("</issues>", `${issues.join("")}</issues>`);
  const src = add(empty, issue("UnusedResources", "src/main/res/values/strings.xml", 46));
  const more = add(src, issue("NewApi", "src/main/java/X.kt"));
  const again = add(src, issue("UnusedResources", "src/main/res/values/strings.xml"));
  assert.deepEqual(keys(compare({ [f]: empty }, { [f]: src })), [
    `${f} UnusedResources in src/main/res/values/strings.xml: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: more })), [
    `${f} NewApi in src/main/java/X.kt: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: again })), [
    `${f} UnusedResources in src/main/res/values/strings.xml #2: absent -> present`,
  ]);
  assert.deepEqual(keys(compare({ [f]: more }, { [f]: src })), []);
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: empty })), []);
  assert.deepEqual(keys(compare({ [f]: src }, { [f]: src.replace('line="46"', 'line="60"') })), []);
});

// ── files that move, appear, vanish or change shape ─────────────────────────

test("a renamed baseline is compared with its old path, not read as new", () => {
  const f = "Client/tests/e2e/quarantine.json";
  const inventory = [{ ...entryFor(f), file: "Client/tests/e2e/quarantine-list.json" }];
  const same = compare(
    { [f]: real(f) },
    { "Client/tests/e2e/quarantine-list.json": real(f) },
    { renames: { "Client/tests/e2e/quarantine-list.json": f }, inventory },
  );
  assert.deepEqual(keys(same), []);
  const grown = edit(f, (d) =>
    d.quarantine.push({ file: "b.spec.ts", title: "t", expires: "2027-01-01" }),
  );
  const moved = compare(
    { [f]: real(f) },
    { "Client/tests/e2e/quarantine-list.json": grown },
    { renames: { "Client/tests/e2e/quarantine-list.json": f }, inventory },
  );
  assert.equal(moved.loosened.length, 1);
  assert.equal(moved.loosened[0].file, "Client/tests/e2e/quarantine-list.json");
});

test("a new baseline file: its list entries are loosened, its new limits are not", () => {
  const q = "Client/tests/e2e/quarantine.json";
  const d = "scripts/checks/rust-duplication-baseline.json";
  // The real list may be empty, so the new file brings an entry of its own.
  const list = edit(q, (doc) =>
    doc.quarantine.push({ file: "b.spec.ts", title: "t", expires: "2027-01-01" }),
  );
  const r = compare({}, { [q]: list, [d]: real(d) });
  assert.ok(keys(r).every((k) => k.startsWith(q)));
  assert.ok(r.loosened.length >= 1);
});

test("dropping a file from the inventory is itself a loosened baseline", () => {
  const f = "Client/knip.json";
  const r = compare(
    { [f]: real(f), [INVENTORY_FILE]: inventoryText },
    { [f]: real(f) },
    { inventory: [] },
  );
  assert.ok(keys(r).includes(`${INVENTORY_FILE} ${f}: watched -> not watched`));
});

test("a listed file that is missing or unreadable at the head is an error, not a pass", () => {
  const f = "Client/knip.json";
  const missing = findLoosened({
    readBase: () => null,
    readHead: () => null,
    inventory: [entryFor(f)],
  });
  assert.equal(missing.errors.length, 1);
  const broken = compare({ [f]: real(f) }, { [f]: "{ not json" });
  assert.equal(broken.errors.length, 1);
});

test("a base the reader cannot parse is reported for review", () => {
  const f = "Client/knip.json";
  const r = compare({ [f]: "{ not json" }, { [f]: real(f) });
  assert.deepEqual(r.errors, []);
  assert.equal(r.loosened[0].key, "(whole file)");
});

test("an unchanged tree loosens nothing", () => {
  const tree = Object.fromEntries(INVENTORY.map((e) => [e.file, real(e.file)]));
  tree[INVENTORY_FILE] = inventoryText;
  assert.deepEqual(compare(tree, tree, { inventory: INVENTORY }), { loosened: [], errors: [] });
});

test("git rename lines map the new path to the old one", () => {
  const m = parseRenames("R100\told/a.json\tnew/a.json\nM\tx\n");
  assert.deepEqual([...m], [["new/a.json", "old/a.json"]]);
});

// ── the fact rules themselves ───────────────────────────────────────────────

test("each fact kind loosens in one direction only", () => {
  const f = (key, value, kind) => ({ key, value, kind });
  const loose = (kind, b, h) =>
    looserFacts(b === undefined ? [] : [f("k", b, kind)], h === undefined ? [] : [f("k", h, kind)])
      .length > 0;
  assert.deepEqual(
    [
      loose("max", 1, 2),
      loose("max", 2, 1),
      loose("max", 1, undefined),
      loose("max", undefined, 1),
    ],
    [true, false, true, false],
  );
  assert.deepEqual(
    [
      loose("min", 2, 1),
      loose("min", 1, 2),
      loose("min", 1, undefined),
      loose("min", undefined, 1),
    ],
    [true, false, true, false],
  );
  assert.deepEqual(
    [
      loose("allow", 1, 2),
      loose("allow", 2, 1),
      loose("allow", 1, undefined),
      loose("allow", undefined, 1),
    ],
    [true, false, false, true],
  );
  assert.deepEqual(
    [loose("entry", true, undefined), loose("entry", undefined, true)],
    [false, true],
  );
  assert.deepEqual(
    [loose("required", true, undefined), loose("required", undefined, true)],
    [true, false],
  );
  assert.deepEqual(
    [loose("later", "2027-01-01", "2027-02-01"), loose("later", "2027-02-01", "2027-01-01")],
    [true, false],
  );
});

// ── the report ──────────────────────────────────────────────────────────────

const one = {
  loosened: [{ file: "a.json", what: "a budget", key: "x", old: "1", new: "2" }],
  errors: [],
};

test("pr mode without the label fails and names file, old and new value", () => {
  const r = report(one, { mode: "pr", labels: ["other"] });
  assert.equal(r.code, 1);
  assert.match(
    r.lines[0],
    /^::error file=a\.json,.*a budget, x: 1 -> 2\. Add the label raise-baseline if this is intended\./,
  );
  assert.ok(r.summary.join("\n").includes("| a.json | a budget | x | 1 | 2 |"));
});

test("pr mode with the label passes and still lists the raise", () => {
  const r = report(one, { mode: "pr", labels: [RAISE_LABEL] });
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^::notice file=a\.json,/);
  assert.ok(r.summary.length > 0);
});

test("local mode warns and passes; errors fail in every mode; nothing loosened passes", () => {
  const local = report(one, { mode: "local" });
  assert.equal(local.code, 0);
  assert.match(local.lines.at(-1), /the PR will need the label raise-baseline/);
  assert.equal(
    report({ loosened: [], errors: ["x"] }, { mode: "pr", labels: [RAISE_LABEL] }).code,
    2,
  );
  assert.equal(report({ loosened: [], errors: [] }, { mode: "pr" }).code, 0);
});

test("workflow command values are escaped", () => {
  const r = report(
    { loosened: [{ file: "a,b:c", what: "w", key: "k%\n", old: "1", new: "2" }], errors: [] },
    { mode: "pr" },
  );
  assert.match(r.lines[0], /file=a%2Cb%3Ac,/);
  assert.match(r.lines[0], /k%25%0A/);
});

// A table row's cells as GitHub splits them: a backslash escapes the next
// character, an unescaped pipe ends a cell.
const cells = (row) => {
  const out = [""];
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\") out[out.length - 1] += row[i] + (row[++i] ?? "");
    else if (row[i] === "|") out.push("");
    else out[out.length - 1] += row[i];
  }
  return out.slice(1, -1).map((c) => c.trim());
};

test("values from the change cannot break a table row or a workflow command", () => {
  const hostile = {
    loosened: [
      { file: "a|b.json", what: "w", key: "back\\|pipe", old: "1", new: "2" },
      { file: "c.json", what: "w", key: "k\n::error::x", old: "1", new: "2\r\n" },
      { file: "d.json", what: "w", key: "k", old: "`x`", new: "<img src=y>&" },
    ],
    errors: [],
  };
  for (const labels of [[], [RAISE_LABEL]]) {
    const r = report(hostile, { mode: "pr", labels });
    const rows = r.summary.filter((l) => l.startsWith("| ") && !l.startsWith("| ---"));
    assert.equal(rows.length, 1 + hostile.loosened.length, "one row per value plus the header");
    for (const row of rows) assert.equal(cells(row).length, 5, row);
    assert.deepEqual(cells(rows[1]), ["a\\|b.json", "w", "back\\\\\\|pipe", "1", "2"]);
    assert.equal(cells(rows[2])[2], "k ::error::x");
    assert.deepEqual(cells(rows[3]).slice(3), ["&#96;x&#96;", "&lt;img src=y&gt;&amp;"]);
    const commands = r.lines.filter((l) => l.startsWith("::"));
    assert.equal(commands.length, hostile.loosened.length, "one command per value");
    for (const l of r.lines) assert.doesNotMatch(l, /[\r\n]/);
    // the newline is encoded, so ::error::x stays inside the first command's message
    assert.match(commands[1], /k%0A::error::x: 1 -> 2%0D%0A\./);
  }
  const local = report(hostile, { mode: "local" });
  for (const l of local.lines) assert.doesNotMatch(l, /[\r\n]/);
  const err = report({ loosened: [], errors: ["x\n::error::y"] }, { mode: "pr" });
  assert.deepEqual(err.lines, ["::error title=Baseline check::x%0A::error::y"]);
  assert.doesNotMatch(report({ loosened: [], errors: ["x\ny"] }, { mode: "local" }).lines[0], /\n/);
});

// ── the readers and the real tree ───────────────────────────────────────────

test("every inventory file exists and reads", () => {
  for (const e of INVENTORY) {
    assert.ok(existsSync(join(ROOT, e.file)), `${e.file} is missing`);
    const facts = e.read(real(e.file));
    assert.ok(
      facts.every((f) => f.value !== undefined && f.value !== null),
      e.file,
    );
  }
});

test("the inventory names each file once, and the self-watch sees every entry", () => {
  const files = INVENTORY.map((e) => e.file);
  assert.deepEqual(
    files.filter((f, i) => files.indexOf(f) !== i),
    [],
  );
  assert.deepEqual(new Set(watchedFiles(inventoryText)), new Set(files));
});

test("the YAML reader handles the subset and refuses the rest", () => {
  assert.deepEqual(
    parseYamlSubset("a:\n  - x # c\n  - 'y''s'\nb:\n- k: [1, \"two\"]\n  v: true\n"),
    {
      a: ["x", "y's"],
      b: [{ k: [1, "two"], v: true }],
    },
  );
  assert.throws(() => parseYamlSubset("a: &anchor 1\n"));
  assert.throws(() => parseYamlSubset("a: |\n  text\n"));
});

test("the TOML reader handles the subset and refuses the rest", () => {
  assert.deepEqual(
    parseTomlSubset(
      `[a]\nx = [\n  { id = "1" }, # c\n  '''lit'''\n]\n[[b]]\ny = true\n[[b]]\ny = 2_000\n`,
    ),
    {
      a: { x: [{ id: "1" }, "lit"] },
      b: [{ y: true }, { y: 2000 }],
    },
  );
  assert.throws(() => parseTomlSubset(`a = """\nmulti\n"""\n`));
  assert.throws(() => parseTomlSubset(`a = 1979-05-27\n`));
});
