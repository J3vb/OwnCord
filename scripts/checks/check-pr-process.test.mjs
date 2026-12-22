import { test } from "node:test";
import assert from "node:assert/strict";
import {
  reviewLine,
  reviewerProblem,
  riskyFiles,
  screenshotsProblem,
  verdict,
} from "./check-pr-process.mjs";

const template = `## Process

<!-- One line each. -->

- Built by: <!-- Sonnet worker / main session / person -->
- Review: <!-- opus-reviewer / Sonnet reviewer / fable-reviewer / skipped (low-risk, say why).
     more help text -->
- Reviewed at: <!-- the commit -->`;

test("an untouched template has no review line", () => {
  assert.equal(reviewLine(template), "");
});

test("a filled review line is read past the template comment", () => {
  assert.equal(
    reviewLine(template.replace("- Review: <!--", "- Review: opus-reviewer (voice) <!--")),
    "opus-reviewer (voice)",
  );
});

test("pending does not count, bold labels do", () => {
  assert.equal(reviewLine("- Review: pending"), "");
  assert.equal(reviewLine("**Review:** fable-reviewer, two rounds"), "fable-reviewer, two rounds");
  assert.equal(reviewLine(""), "");
  assert.equal(reviewLine(null), "");
});

test("an unclosed or nested comment hides the rest of the body", () => {
  assert.equal(reviewLine("<!-- open\n- Review: opus-reviewer"), "");
  assert.equal(reviewLine("<!<!-- x -->-- y -->\n- Review: fable-reviewer"), "fable-reviewer");
});

test("tests, docs and client UI are not risky; ws, db, voice and crypto are", () => {
  assert.deepEqual(
    riskyFiles([
      "Server/ws/voice_join.go",
      "Server/ws/voice_join_test.go",
      "Server/db/queries/sqlite/users.sql",
      "Server/migrations/101_x.sql",
      "Server/service/voice.go",
      "Server/service/webhook.go",
      "Client/src/lib/voice/session.ts",
      "Client/src-tauri/src/fallback_crypto.rs",
      "Client/src/features/chat/Composer.ts",
      "Client/tests/unit/voice.test.ts",
      "docs/protocol.md",
    ]),
    [
      "Server/ws/voice_join.go",
      "Server/db/queries/sqlite/users.sql",
      "Server/migrations/101_x.sql",
      "Server/service/voice.go",
      "Client/src/lib/voice/session.ts",
      "Client/src-tauri/src/fallback_crypto.rs",
    ],
  );
});

test("a risky PR without a review line fails and lists the files", () => {
  const r = verdict({
    body: template,
    files: ["Server/ws/hub.go"],
    author: "J3vb",
    title: "fix(server): x",
    headRef: "claude/x",
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /Server\/ws\/hub\.go/);
});

test("a risky PR with a review line passes", () => {
  const r = verdict({
    body: "- Review: opus-reviewer",
    files: ["Server/ws/hub.go"],
    author: "J3vb",
    title: "fix",
    headRef: "b",
  });
  assert.equal(r.ok, true);
});

test("a PR with no risky files passes without a review line", () => {
  assert.equal(
    verdict({ body: "", files: ["docs/a.md"], author: "J3vb", title: "docs", headRef: "b" }).ok,
    true,
  );
});

test("bots and merge-backs from main are skipped", () => {
  assert.equal(
    verdict({
      body: "",
      files: ["Server/ws/hub.go"],
      author: "dependabot[bot]",
      title: "x",
      headRef: "b",
    }).ok,
    true,
  );
  assert.equal(
    verdict({
      body: "",
      files: ["Server/ws/hub.go"],
      author: "J3vb",
      title: "chore: merge v3.0.0 back from main into dev",
      headRef: "x",
    }).ok,
    true,
  );
  assert.equal(
    verdict({ body: "", files: ["Server/ws/hub.go"], author: "J3vb", title: "x", headRef: "main" })
      .ok,
    true,
  );
});

test("risky paths need opus-reviewer or fable-reviewer on the review line", () => {
  for (const ok of [
    "opus-reviewer (voice/ws)",
    "Opus reviewer. Its findings were fixed",
    "fable-reviewer (certificate trust), four passes",
    "opus-reviewer and fable-reviewer (create/delete race)",
  ])
    assert.equal(reviewerProblem(ok), "", ok);
  for (const bad of [
    "Sonnet reviewer (opus-reviewer brief). Findings fixed",
    "skipped (low-risk: tests only)",
    "main session (Opus) read the full diff",
    "lead session checked the diff",
    "Sonnet reviewer",
  ])
    assert.match(reviewerProblem(bad), /Review/, bad);
  assert.match(reviewerProblem(""), /no filled/);
});

test("a risky PR reviewed only by a Sonnet reviewer fails", () => {
  const r = verdict({
    body: "- Review: Sonnet reviewer (opus-reviewer brief)",
    files: ["Server/migrations/103_x.sql", "Server/ws/hub.go"],
    author: "J3vb",
    title: "feat: x",
    headRef: "claude/x",
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /Sonnet reviewer/);
  assert.match(r.message, /Server\/migrations\/103_x\.sql/);
});

test("a Sonnet review is fine when no risky file changed", () => {
  const r = verdict({
    body: "- Review: Sonnet reviewer",
    files: ["Client/src/features/chat/Composer.ts"],
    author: "J3vb",
    title: "feat: x",
    headRef: "claude/x",
  });
  assert.equal(r.ok, true);
});

test("the Screenshots section needs a link or a reason for none", () => {
  for (const ok of [
    "## Screenshots\n\nAfter: https://claude.ai/artifact/abc\n\n## Related Issues",
    "## Screenshots\r\n\r\n![after](https://example.com/a.png)\r\n",
    "## Screenshots\n\nnone: only the print stylesheet changed",
    "## Screenshots\n\nNone (dead rule removed)",
    "## Screenshots\n\n### Before\n\nhttps://example.com/b.png\n\n### After\n\nhttps://example.com/a.png",
  ])
    assert.equal(screenshotsProblem(ok), "", ok);
  for (const bad of [
    "",
    "## Scope\n\nhttps://example.com",
    "## Screenshots\n\n<!-- https://example.com -->\n\n## Related Issues\n\nhttps://example.com",
    "## Screenshots\n\nCSS-only size fix.",
    "## Screenshots\n\nnone\n",
    "## Screenshots\n\n_Requested by **@J3vb** · [project thread](https://claude.ai/x)_",
  ])
    assert.notEqual(screenshotsProblem(bad), "", bad);
});

test("a PR that changes client CSS needs screenshots, one without CSS does not", () => {
  const pr = { body: "- Review: Sonnet reviewer", author: "J3vb", title: "feat: x", headRef: "b" };
  const r = verdict({ ...pr, files: ["Client/src/styles/deck.css"] });
  assert.equal(r.ok, false);
  assert.match(r.message, /no Screenshots section/);
  assert.match(r.message, /deck\.css/);
  assert.equal(verdict({ ...pr, files: ["Server/admin/static/admin.css"] }).ok, true);
});

test("a missing review and missing screenshots are both reported", () => {
  const r = verdict({
    body: "",
    files: ["Server/ws/hub.go", "Client/src/styles/deck.css"],
    author: "J3vb",
    title: "feat: x",
    headRef: "b",
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /no filled `Review:` line/);
  assert.match(r.message, /no Screenshots section/);
});
