import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { absoluteLinks, headingAnchor, pageNotes } from "./release-page-notes.mjs";
import { CHANGELOG_PATH } from "./verify-release-notes.mjs";

const REPO = "https://github.com/J3vb/OwnCord";

const CHANGELOG = `# Changelog

## Unreleased

### Added

- Not released yet.

## v9.1.0

Intro with a [README](README.md) link.

### Upgrading from 9.0

- Update the server first. See [backups](docs/hosting/backups.md#restore).

### Highlights

- Something big.

### Added

- A new thing.

### Fixed

- A fixed thing.

### Known issues

- One known issue.

### Under the hood

- CI change.

## v9.0.0

### Highlights

- Older.
`;

test("keeps the intro, upgrade steps, highlights and known issues, in order", () => {
  const { ok, text } = pageNotes(CHANGELOG, "v9.1.0", { repoUrl: REPO });
  assert.equal(ok, true);
  const order = [
    "Intro with",
    "### Upgrading from 9.0",
    "### Highlights",
    "### Known issues",
    "### Everything else",
  ];
  let last = -1;
  for (const marker of order) {
    const at = text.indexOf(marker);
    assert.ok(at > last, `${marker} missing or out of order`);
    last = at;
  }
  for (const gone of [
    "### Added",
    "A new thing",
    "### Fixed",
    "### Under the hood",
    "Older.",
    "Not released yet.",
  ]) {
    assert.ok(!text.includes(gone), `${gone} must stay in the changelog`);
  }
});

test("links to the full entry at the tag", () => {
  const { text } = pageNotes(CHANGELOG, "v9.1.0", { repoUrl: REPO });
  assert.ok(text.includes(`[changelog](${REPO}/blob/v9.1.0/CHANGELOG.md#v910)`));
});

test("makes relative links absolute against the tag and leaves others alone", () => {
  const { text } = pageNotes(CHANGELOG, "v9.1.0", { repoUrl: REPO });
  assert.ok(text.includes(`[README](${REPO}/blob/v9.1.0/README.md)`));
  assert.ok(text.includes(`[backups](${REPO}/blob/v9.1.0/docs/hosting/backups.md#restore)`));
  const base = `${REPO}/blob/v1`;
  assert.equal(
    absoluteLinks("[a](https://x.org/y) [b](#here) [c](mailto:a@b.c)", base),
    "[a](https://x.org/y) [b](#here) [c](mailto:a@b.c)",
  );
});

test("fails closed without the tag's section", () => {
  const result = pageNotes(CHANGELOG, "v9.2.0", { repoUrl: REPO });
  assert.equal(result.ok, false);
  assert.match(result.error, /v9\.2\.0/);
});

test("a fix-only release without Highlights still gets a page", () => {
  const fixOnly = CHANGELOG.replace("### Highlights\n\n- Something big.\n\n", "");
  const { ok, text } = pageNotes(fixOnly, "v9.1.0", { repoUrl: REPO });
  assert.equal(ok, true);
  assert.ok(!text.includes("### Highlights"));
  for (const kept of [
    "Intro with",
    "### Upgrading from 9.0",
    "### Known issues",
    "### Everything else",
  ]) {
    assert.ok(text.includes(kept), `${kept} missing`);
  }
  assert.ok(!text.includes("A fixed thing"));
});

test("heading anchors match GitHub's", () => {
  assert.equal(headingAnchor("v3.0.0"), "v300");
  assert.equal(
    headingAnchor("v1.2.0-alpha.1 — Discord feature parity"),
    "v120-alpha1--discord-feature-parity",
  );
});

test("the real 3.0.0 entry builds a page well under the full section", () => {
  const markdown = readFileSync(CHANGELOG_PATH, "utf8");
  const { ok, text } = pageNotes(markdown, "v3.0.0", { repoUrl: REPO });
  assert.equal(ok, true);
  assert.ok(text.includes("### Highlights"));
  assert.ok(text.includes("### Known issues"));
  assert.ok(!text.includes("### Fixed"));
});
