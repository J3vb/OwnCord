import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, classify } from "../ci-select.mjs";
import { CI_PATH } from "./ci-rerun.mjs";
import {
  SELECTION_FILE,
  artifactName,
  cacheKeyFile,
  decide,
  findRun,
  remaining,
  renderSummary,
} from "./passed-tree.mjs";

const REPO = "o/r";
const TREE = "c".repeat(40);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CI_YML = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");

const text = (selection) => CAPABILITIES.map((c) => `${c}=${selection[c]}\n`).join("");
const clientOnly = text(classify(["Client/src/lib/a.ts"]));

const prRun = (over = {}) => ({
  id: 7,
  path: CI_PATH,
  event: "pull_request",
  status: "completed",
  conclusion: "success",
  html_url: "https://example.test/7",
  head_repository: { full_name: REPO },
  ...over,
});

// runs maps a run id to its answers, one per read; the last one repeats.
function fakeApi(runs, artifacts) {
  const reads = {};
  return {
    reads,
    get: async (path) => {
      const id = /\/actions\/runs\/(\d+)$/.exec(path)?.[1];
      if (!id) {
        assert.match(path, new RegExp(`/artifacts\\?name=${artifactName(TREE)}&`));
        return {
          artifacts:
            artifacts ??
            Object.keys(runs).map((k) => ({
              name: artifactName(TREE),
              expired: false,
              workflow_run: { id: Number(k) },
            })),
        };
      }
      reads[id] = (reads[id] ?? 0) + 1;
      const answers = [runs[id]].flat();
      return answers[Math.min(reads[id], answers.length) - 1];
    },
  };
}
const wait = async () => {};
const find = (runs, artifacts) =>
  findRun({ api: fakeApi(runs, artifacts), repo: REPO, tree: TREE, wait });

test("the pull request's selection is turned around, so both runs cover everything", () => {
  const rest = remaining(clientOnly);
  assert.equal(rest.client, false);
  assert.equal(rest.browser, false);
  assert.equal(rest.server, true);
  assert.equal(rest.deps, true);
  for (const c of CAPABILITIES) assert.equal(rest[c], !classify(["Client/src/lib/a.ts"])[c], c);
});

test("a selection that is not complete is refused", () => {
  assert.equal(remaining(""), null);
  assert.equal(remaining(clientOnly.replace(/^server=.*\n/m, "")), null, "one missing");
  assert.equal(remaining(`${clientOnly}server=true\n`), null, "one twice");
  assert.equal(remaining(clientOnly.replace("server=false", "server=")), null, "undecided");
  assert.equal(remaining(`${clientOnly}other=true\n`), null, "one unknown");
});

test("a green pull request run on this tree is found", async () => {
  assert.equal((await find({ 7: prRun() }))?.id, 7);
});

test("a run that proves nothing is passed over", async () => {
  assert.equal(await find({}), null, "no artifact");
  assert.equal(await find({ 7: prRun({ conclusion: "failure" }) }), null, "red");
  assert.equal(await find({ 7: prRun({ conclusion: "cancelled" }) }), null, "cancelled");
  assert.equal(await find({ 7: prRun({ event: "push" }) }), null, "not a pull request");
  assert.equal(await find({ 7: prRun({ path: ".github/workflows/x.yml" }) }), null, "not ci.yml");
  assert.equal(
    await find({ 7: prRun({ head_repository: { full_name: "someone/r" } }) }),
    null,
    "a fork",
  );
  assert.equal(await find({ 7: prRun({ head_repository: null }) }), null, "a deleted fork");
  const expired = [{ name: artifactName(TREE), expired: true, workflow_run: { id: 7 } }];
  assert.equal(await find({ 7: prRun() }, expired), null, "expired");
});

test("a red run does not hide a green one on the same tree", async () => {
  assert.equal((await find({ 7: prRun({ conclusion: "failure" }), 8: prRun({ id: 8 }) }))?.id, 8);
});

test("a merge that lands before its run is marked finished waits for it, but not for ever", async () => {
  const busy = prRun({ status: "in_progress", conclusion: null });
  assert.equal((await find({ 7: [busy, busy, prRun()] }))?.id, 7);
  const api = fakeApi({ 7: busy });
  assert.equal(await findRun({ api, repo: REPO, tree: TREE, wait, tries: 3 }), null);
  assert.equal(api.reads[7], 3);
});

const run = (over = {}) =>
  decide({
    api: fakeApi({ 7: prRun() }),
    repo: REPO,
    tree: TREE,
    paths: ["Client/src/lib/a.ts"],
    fetchSelection: () => clientOnly,
    wait,
    ...over,
  });

test("a tree that passed on its pull request runs only the rest", async () => {
  const result = await run();
  assert.equal(result.why, undefined);
  assert.equal(result.selection.client, false);
  assert.equal(result.selection.server, true);
  const summary = renderSummary(result);
  assert.match(summary, /not run again: client, browser, /);
  assert.match(summary, /run now: server, /);
});

test("any doubt gives a reason to run everything", async () => {
  assert.match((await run({ tree: "" })).why, /not a git tree id/);
  assert.match((await run({ tree: "main" })).why, /not a git tree id/);
  assert.match((await run({ paths: [] })).why, /no readable list/);
  assert.match((await run({ api: fakeApi({}) })).why, /no green pull request run/);
  assert.match((await run({ fetchSelection: () => "server=true\n" })).why, /not complete/);
  assert.match((await run({ paths: ["Server/go.sum"] })).why, /Server\/go\.sum is part of a cache/);
  await assert.rejects(run({ api: { get: async () => assert.fail("offline") } }), /offline/);
});

test("every file ci.yml puts in a cache key makes dev run everything", () => {
  const patterns = [
    ...[...CI_YML.matchAll(/hashFiles\(([^)]*)\)/g)].flatMap((m) =>
      [...m[1].matchAll(/'([^']+)'/g)].map((q) => q[1]),
    ),
    ...[...CI_YML.matchAll(/cache-dependency-path: (\S+)/g)].map((m) => m[1]),
  ];
  assert.ok(patterns.length > 10, `found only ${patterns.length} cache key patterns`);
  for (const p of new Set(patterns)) {
    const sample = p.replaceAll("**/", "app/").replaceAll("*", "x");
    assert.equal(cacheKeyFile([sample]), sample, `add ${p} to CACHE_KEY_FILES`);
  }
  // rust-cache hashes these itself.
  for (const p of [
    "Client/src-tauri/Cargo.lock",
    "Client/src-tauri/crates/owncord-parse/Cargo.toml",
  ])
    assert.equal(cacheKeyFile([p]), p);
  assert.equal(cacheKeyFile([CI_PATH]), CI_PATH);
  assert.equal(cacheKeyFile(["Client/src/lib/a.ts", "Server/ws/hub.go", "docs/api.md"]), null);
});

// ─── ci.yml's side: the step that asks, and the one that leaves the answer.

const step = (() => {
  const from = CI_YML.indexOf("      - name: Select the jobs this change needs\n");
  const block = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(CI_YML.slice(from));
  assert.ok(from > 0 && block, "ci.yml has no selection step");
  return block[1].replace(/^ {10}/gm, "");
})();

// Runs the real step on a push, with a stand-in for passed-tree.mjs only.
function selectOnPush(ref, standIn) {
  const dir = mkdtempSync(join(tmpdir(), "passed-tree-"));
  const node = join(dir, "node");
  writeFileSync(
    node,
    `#!/bin/bash\ncase "$1" in\n*passed-tree.mjs) while [ "$1" != --out ]; do shift; done; out="$2"\n${standIn} ;;\n*) exec "${process.execPath}" "$@" ;;\nesac\n`,
  );
  chmodSync(node, 0o755);
  const output = join(dir, "output");
  execFileSync("bash", ["-c", step], {
    cwd: ROOT,
    stdio: "pipe",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: output,
      EVENT_NAME: "push",
      GITHUB_REF: ref,
      BASE_REF: "",
      BEFORE: "HEAD",
    },
  });
  return readFileSync(output, "utf8").replace(/^tree=[0-9a-f]{40}\n/m, "");
}
const everything = text(classify([]));
const rest = text(remaining(clientOnly));
const posix = { skip: process.platform === "win32" };

test("a push to dev takes the answer, and everything when there is none", posix, () => {
  const answer = `printf '%s' '${rest}' >> "$out"; exit 0`;
  assert.equal(selectOnPush("refs/heads/dev", answer), rest);
  assert.equal(selectOnPush("refs/heads/dev", "exit 1"), everything);
  const half = `echo server=false >> "$out"; exit 1`;
  assert.equal(selectOnPush("refs/heads/dev", half), everything, "a half answer is dropped");
});

test("a push to main never asks: a release needs every check on its own commit", posix, () => {
  assert.equal(selectOnPush("refs/heads/main", "echo asked >&2; exit 0"), everything);
});

test("a ready pull request into dev leaves its selection under the tree it tested", () => {
  const upload = /^ {6}- name: Keep the selection under the tested tree\n((?: {8}.*\n)+)/m.exec(
    CI_YML,
  )?.[1];
  assert.ok(upload, "ci.yml has no upload step");
  assert.match(
    upload,
    /if: \$\{\{ github\.event_name == 'pull_request' && github\.base_ref == 'dev' && github\.event\.pull_request\.draft != true \}\}/,
  );
  const name = artifactName("${{ steps.select.outputs.tree }}");
  assert.ok(upload.includes(`name: ${name}\n`), "the name passed-tree.mjs looks for");
  assert.ok(upload.includes(`path: \${{ runner.temp }}/${SELECTION_FILE}\n`), "the file it reads");
  assert.ok(step.includes(`answer="$RUNNER_TEMP/${SELECTION_FILE}"`), "the file the step writes");
});
