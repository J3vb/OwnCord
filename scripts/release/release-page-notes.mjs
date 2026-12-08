#!/usr/bin/env node
// Write the GitHub release page body for a tag: the short version of its
// CHANGELOG.md section, with a link to the full entry in the repository.
//
//   node scripts/release/release-page-notes.mjs v3.0.0 release-notes.md
//   node --test scripts/release/release-page-notes.test.mjs
//
// The page keeps what someone downloading must see: the intro above the first
// `###` heading, the upgrade steps (`### Upgrading…`), `### Highlights` and
// `### Known issues`. Added, Changed, Fixed and Under the hood stay in
// CHANGELOG.md, one click away. Relative links are made absolute against the
// tag, since they resolve against the repository and 404 on a release page.
//
// Fails closed: a section without Highlights publishes nothing, for the reason
// release.yml gives for an empty body.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANGELOG_PATH, releaseSection } from "./verify-release-notes.mjs";

const KEPT = [/^Upgrading\b/i, /^Highlights$/i, /^Known issues$/i];

// The anchor GitHub gives a Markdown heading: lower case, punctuation other
// than `-` and `_` dropped, each space a `-`.
export function headingAnchor(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// absoluteLinks points every relative Markdown link at the file in the tag's tree.
export function absoluteLinks(text, base) {
  return text.replace(
    /\]\((?![a-z][a-z0-9+.-]*:|#|\/)([^)\s]+)\)/gi,
    (_, path) => `](${base}/${path.replace(/^\.\//, "")})`,
  );
}

// splitSubsections cuts a release section into its intro and its `### ` parts.
function splitSubsections(lines) {
  const intro = [];
  const parts = [];
  for (const line of lines) {
    const m = /^###\s+(.*\S)\s*$/.exec(line);
    if (m) parts.push({ title: m[1], lines: [line] });
    else if (parts.length > 0) parts[parts.length - 1].lines.push(line);
    else intro.push(line);
  }
  return { intro, parts };
}

const trimBlank = (lines) => {
  const out = [...lines];
  while (out.length > 0 && out[0].trim() === "") out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  return out;
};

// pageNotes returns { ok, text } for the tag, or { ok: false, error }.
export function pageNotes(markdown, tag, { repoUrl }) {
  const section = releaseSection(markdown, tag);
  if (section === null) return { ok: false, error: `CHANGELOG.md has no '## ${tag}' section` };
  const { intro, parts } = splitSubsections(section);
  if (!parts.some((p) => /^Highlights$/i.test(p.title))) {
    return { ok: false, error: `the ${tag} section of CHANGELOG.md has no '### Highlights' list` };
  }
  const headingLine = markdown
    .split(/\r?\n/)
    .find((l) => l === `## ${tag}` || l.startsWith(`## ${tag} `));
  const anchor = headingAnchor(headingLine.slice(3));
  const base = `${repoUrl}/blob/${tag}`;
  const blocks = [trimBlank(intro).join("\n")];
  for (const part of parts) {
    if (KEPT.some((re) => re.test(part.title))) blocks.push(trimBlank(part.lines).join("\n"));
  }
  blocks.push(
    `### Everything else\n\nThe full list of what was added, changed and fixed in ${tag} is in the [changelog](${base}/CHANGELOG.md#${anchor}).`,
  );
  const text = absoluteLinks(blocks.filter((b) => b.trim() !== "").join("\n\n"), base);
  return { ok: true, text: `${text}\n` };
}

function main() {
  const tag = process.argv[2] ?? process.env.RELEASE_TAG;
  const out = process.argv[3] ?? "release-notes.md";
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
  const repo = process.env.GITHUB_REPOSITORY ?? "J3vb/OwnCord";
  const result = pageNotes(readFileSync(CHANGELOG_PATH, "utf8"), tag, {
    repoUrl: `${server}/${repo}`,
  });
  if (!result.ok) {
    console.log(`::error::${result.error}. Write the entry, then re-run this release.`);
    process.exit(1);
  }
  writeFileSync(out, result.text);
  console.log(
    `Release page notes for ${tag}: ${result.text.split("\n").length} lines, ${Buffer.byteLength(result.text)} bytes`,
  );
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) main();
