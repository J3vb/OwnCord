// The growth half of the bundle budget gate: a pull request is judged on its
// own growth against its base, ceilings stay absolute, and the label
// raise-baseline excuses growth but never a ceiling or a lazy chunk.
//
//   node --test scripts/bundle-budget.test.mjs

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { RAISE_LABEL } from "../../scripts/checks/workflow-output.mjs";
import { fetchLabels, judge, measure, report, validateBudgets } from "./bundle-budget.mjs";

const LIMIT = 1024;

/** Budgets with one eager page and one lazy chunk. */
const budgets = (chunks = {}) => ({
  startup: { budget: 100_000 },
  css: { budget: 50_000 },
  growth: { limit: LIMIT },
  chunks: {
    Page: { budget: 60_000 },
    Lazy: { budget: 20_000, lazy: true },
    ...chunks,
  },
  forbidEmbeddedWasm: { marker: "AGFzbQ" },
});

/** A measured build: label -> { size, eager }. */
const build = (sizes, eager = []) =>
  new Map(
    Object.entries(sizes).map(([label, size]) => [
      label,
      size === null
        ? null
        : { size, detail: "", eager: ["startup-closure", "css-total", ...eager].includes(label) },
    ]),
  );

const BASE = { "startup-closure": 90_000, "css-total": 40_000, Page: 50_000, Lazy: 10_000 };
const at = (sizes, eager = ["Page"]) => build({ ...BASE, ...sizes }, eager);

const pr = (b, head, base, labelled = false) =>
  report(judge({ budgets: b, head, base }), { mode: "pr", limit: LIMIT, labelled });

const errors = (out) => out.lines.filter((l) => l.startsWith("::error"));
const notices = (out) => out.lines.filter((l) => l.startsWith("::notice"));

test("the base equal to the head grows nothing and passes", () => {
  const out = pr(budgets(), at({}), at({}));
  assert.equal(out.code, 0);
  assert.deepEqual(errors(out), []);
  assert.equal(out.summary.length, 0);
  assert.ok(out.lines.some((l) => l.includes("ok Page 50000 B (ceiling 60000 B) growth +0 B")));
});

test("growth up to the limit passes without the label", () => {
  const out = pr(budgets(), at({ Page: 50_000 + LIMIT }), at({}));
  assert.equal(out.code, 0);
  assert.deepEqual(errors(out), []);
});

test("growth past the limit fails without the label and names the numbers", () => {
  const out = pr(budgets(), at({ Page: 51_500 }), at({}));
  assert.equal(out.code, 1);
  assert.deepEqual(errors(out), [
    "::error title=Bundle growth::Page: 50000 B at the base, 51500 B on this pull request, +1500 B; the limit is +1024 B per chunk",
  ]);
  const last = out.lines.at(-1);
  assert.match(last, new RegExp(`add the label ${RAISE_LABEL}`));
  assert.match(last, /re-run this job; no new push is needed/);
  assert.ok(out.summary.includes("| Page | 50000 | 51500 | +1500 | +1024 |"));
});

test("with the label the same growth passes and is listed as notices and a summary", () => {
  const out = pr(budgets(), at({ Page: 51_500 }), at({}), true);
  assert.equal(out.code, 0);
  assert.deepEqual(errors(out), []);
  assert.equal(notices(out).length, 1);
  assert.match(
    notices(out)[0],
    /^::notice title=Bundle growth \(label raise-baseline\)::Page: 50000 B/,
  );
  assert.ok(out.summary.some((l) => l.includes(`\`${RAISE_LABEL}\` is set`)));
});

test("a new chunk counts its whole size as growth, a small one does not", () => {
  const b = budgets({ Fresh: { budget: 9_000, lazy: true }, Tiny: { budget: 900, lazy: true } });
  const out = pr(b, at({ Fresh: 4_000, Tiny: 800 }), at({ Fresh: null, Tiny: null }));
  assert.equal(out.code, 1);
  assert.equal(errors(out).length, 1);
  assert.match(errors(out)[0], /Fresh: not in the base build \(a new or renamed chunk\), 4000 B/);
  assert.ok(
    out.lines.some((l) =>
      l.includes("ok Tiny 800 B (ceiling 900 B) [lazy] (not in the base build)"),
    ),
  );
});

test("a chunk dropped from the budgets is not judged", () => {
  const base = build({ ...BASE, Gone: 30_000 }, ["Page"]);
  const out = pr(budgets(), at({}), base);
  assert.equal(out.code, 0);
  assert.ok(!out.lines.some((l) => l.includes("Gone")));
});

test("a chunk that drops its lazy flag and loads at startup needs the label", () => {
  const b = budgets({ Lazy: { budget: 20_000 } });
  const head = at({ Lazy: 10_010 }, ["Page", "Lazy"]);
  const out = pr(b, head, at({}));
  assert.equal(out.code, 1);
  assert.match(errors(out)[0], /Lazy: lazy at the base, loaded at startup on this pull request/);
  assert.equal(pr(b, head, at({}), true).code, 0);
});

test("a chunk still marked lazy that loads at startup fails even with the label", () => {
  const out = pr(budgets(), at({}, ["Page", "Lazy"]), at({}), true);
  assert.equal(out.code, 1);
  assert.match(errors(out)[0], /Lazy must be lazy/);
});

test("growing past an unchanged ceiling fails even with the label", () => {
  const out = pr(budgets(), at({ Page: 60_100 }), at({ Page: 59_900 }), true);
  assert.equal(out.code, 1);
  assert.match(
    errors(out)[0],
    /Page is 60100 B, over its ceiling of 60000 B\. The label raise-baseline does not lift a ceiling/,
  );
});

test("merging dev cannot fail a pull request that does not grow the chunk", () => {
  // (a) dev grew Page past the ceiling, the PR did not touch it.
  const a = pr(budgets(), at({ Page: 61_000 }), at({ Page: 61_000 }));
  assert.equal(a.code, 0);
  assert.match(
    a.lines.find((l) => l.startsWith("::warning")),
    /already at the base/,
  );
  // (c) the PR shrinks it.
  assert.equal(pr(budgets(), at({ Page: 60_500 }), at({ Page: 61_000 })).code, 0);
  // (b) both grew: only the PR's own growth counts against the limit.
  const b = pr(budgets(), at({ Page: 58_000 }), at({ Page: 57_500 }));
  assert.equal(b.code, 0);
});

test("without a base only the ceilings count", () => {
  const head = at({ Page: 59_000 });
  const ceilings = report(judge({ budgets: budgets(), head }), { mode: "ceilings", limit: LIMIT });
  assert.equal(ceilings.code, 0);
  const over = report(judge({ budgets: budgets(), head: at({ Page: 60_001 }) }), {
    mode: "ceilings",
    limit: LIMIT,
  });
  assert.equal(over.code, 1);
  assert.match(
    over.lines.find((l) => l.includes("FAIL")),
    /FAIL Page 60001 B/,
  );
});

test("a local run only warns about growth", () => {
  const out = report(judge({ budgets: budgets(), head: at({ Page: 52_000 }), base: at({}) }), {
    mode: "local",
    limit: LIMIT,
  });
  assert.equal(out.code, 0);
  assert.ok(out.lines.some((l) => l.startsWith("  Page: 50000 B at the base, 52000 B")));
});

test("a budgeted chunk missing from the head manifest is a setup error", () => {
  const out = pr(budgets(), at({ Lazy: null }), at({}));
  assert.equal(out.code, 2);
});

test("chunk names from the pull request are escaped in commands and the summary", () => {
  const name = "Evil\n::error::x|y`";
  const b = budgets({ [name]: { budget: 9_000, lazy: true } });
  const out = pr(b, at({ [name]: 5_000 }), at({ [name]: null }));
  const err = errors(out)[0];
  assert.ok(err.startsWith("::error title=Bundle growth::Evil ::error::x|y`: not in"), err);
  assert.equal(err.split("\n").length, 1);
  assert.ok(out.summary.some((l) => l.startsWith("| Evil ::error::x\\|y&#96; |")));
});

test("measure reads the startup closure, chunk CSS and lazy chunks from the manifest", () => {
  const manifest = {
    "index.html": { file: "a/index.js", imports: ["_page.js"] },
    "_page.js": { file: "a/page.js", name: "Page", css: ["a/page.css"] },
    "src/lazy.ts": { file: "a/lazy.js", name: "Lazy" },
  };
  const sizes = { "a/index.js": 10, "a/page.js": 20, "a/page.css": 5, "a/lazy.js": 7 };
  const got = measure(manifest, budgets(), (f) => sizes[f]);
  assert.equal(got.get("startup-closure").size, 30);
  assert.equal(got.get("css-total").size, 5);
  assert.deepEqual(
    { size: got.get("Page").size, eager: got.get("Page").eager },
    { size: 25, eager: true },
  );
  assert.equal(got.get("Lazy").eager, false);
  assert.equal(
    measure(manifest, budgets({ Other: { budget: 1 } }), (f) => sizes[f]).get("Other"),
    null,
  );
});

test("the growth limit is required and must be a positive integer", () => {
  const { growth, ...rest } = budgets();
  assert.ok(growth);
  assert.deepEqual(validateBudgets(rest), ["growth must be an object"]);
  assert.deepEqual(validateBudgets({ ...rest, growth: { limit: 0 } }), [
    "growth: limit must be a positive integer",
  ]);
});

test("labels are read from the pull request's REST reply", async () => {
  const env = { PR_NUMBER: "42", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" };
  let seen;
  const ok = async (url, init) => {
    seen = { url, auth: init.headers.authorization };
    return { ok: true, json: async () => ({ labels: [{ name: RAISE_LABEL }, { name: "ci" }] }) };
  };
  assert.deepEqual(await fetchLabels(env, ok), [RAISE_LABEL, "ci"]);
  assert.deepEqual(seen, { url: "https://api.github.com/repos/o/r/pulls/42", auth: "Bearer t" });
  await assert.rejects(
    fetchLabels(env, async () => ({ ok: false, status: 403 })),
    /HTTP 403/,
  );
  await assert.rejects(fetchLabels({ ...env, PR_NUMBER: "1;x" }, ok), /must be set/);
});
