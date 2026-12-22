#!/usr/bin/env node
// Fail a PR into dev that changes ws, db, auth, voice, migration or crypto code
// unless the `Review:` line in its Process section names opus-reviewer or
// fable-reviewer. A Sonnet reviewer, a skip or a self-review by the main
// session does not count for these paths. A PR that changes client CSS also needs
// a link in its Screenshots section, or `none: <why>`.
//
//   node scripts/checks/check-pr-process.mjs   (in CI: reads the PR event)
//   node --test scripts/checks/check-pr-process.test.mjs
//
// The template asks for both on every PR; this check enforces them only on those
// paths, so docs and test PRs never fail here. It reads the PR description, not
// the code.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const RISKY = [
  /^Server\/(ws|db|auth|migrations|permissions)\//,
  /^Server\/.*voice/i,
  /^Client\/src\/lib\/voice\//,
  /(^|\/)[^/]*(e2ee|crypto|credential|secrets|dpapi)[^/]*$/i,
];

const TEST_FILE =
  /(_test\.go|\.test\.[cm]?[jt]s|\.spec\.[cm]?[jt]s)$|(^|\/)(tests?|testdata|fixtures)\//;

/** Changed paths that need a named reviewer. */
export function riskyFiles(files) {
  return files.filter((f) => !TEST_FILE.test(f) && RISKY.some((re) => re.test(f)));
}

function withoutComments(body) {
  let text = body ?? "";
  for (let prev = ""; prev !== text;) {
    prev = text;
    text = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  }
  return text;
}

/** The filled value of the `Review:` line, or "" when missing, empty or pending. */
export function reviewLine(body) {
  const m = withoutComments(body).match(
    /^\s*(?:[-*]\s*)?(?:\*\*)?Review(?:\*\*)?:(?:\*\*)?[ \t]*(.*)$/im,
  );
  const value = (m?.[1] ?? "").trim();
  if (!value || /^(pending|tbd|todo|n\/?a|-|\.\.\.)\b/i.test(value)) return "";
  return value;
}

/** Client stylesheets: a changed one means the app looks different. */
export function styleFiles(files) {
  return files.filter((f) => /^Client\/src\/.*\.css$/.test(f));
}

/** "" when the Screenshots section has a link, or "none" with a reason. */
export function screenshotsProblem(body) {
  const section = withoutComments(body)
    .split(/^#{1,6}[ \t]+/m)
    .find((part) => /^screenshots\b/i.test(part));
  if (section === undefined) return "has no Screenshots section";
  const text = section.slice(section.search(/\r?\n|$/)).trim();
  if (/https?:\/\/\S/.test(text.replace(/^_Requested by .*$/gm, ""))) return "";
  if (/^[-*\s]*none\b[\s:,.(-]*\w/i.test(text)) return "";
  return "has no link, and no `none: <why>`, in its Screenshots section";
}

/** Why the PR is exempt, or "" when the check applies. */
const REQUIRED_REVIEWER = /\b(opus|fable)[- ]reviewer\b/i;
const LOWER_TIER_FIRST = /^(sonnet|skipped|skip|none|no review|main session|lead session|self)\b/i;

/** "" when the review line names a reviewer the risky paths allow, else why not. */
export function reviewerProblem(review) {
  if (!review) return "has no filled `Review:` line";
  if (LOWER_TIER_FIRST.test(review) || !REQUIRED_REVIEWER.test(review))
    return `names "${review.slice(0, 80)}" on its \`Review:\` line`;
  return "";
}

export function exemption({ author, title, headRef }) {
  if (/\[bot\]$/.test(author ?? "")) return "bot author";
  if (headRef === "main" || /^chore: merge .* from main/i.test(title ?? ""))
    return "release merge-back from main";
  return "";
}

export function verdict({ body, files, author, title, headRef }) {
  const exempt = exemption({ author, title, headRef });
  if (exempt) return { ok: true, message: `Skipped: ${exempt}.` };
  const review = reviewVerdict(body, riskyFiles(files));
  const styles = styleFiles(files);
  const problem = styles.length ? screenshotsProblem(body) : "";
  if (!problem) return review;
  return {
    ok: false,
    message:
      `${review.message}\n` +
      `This PR ${problem}, but it changes ${styles.join(", ")}.\n` +
      "Take before and after shots with the ui-screenshots agent, publish them and link them under `## Screenshots`, " +
      "or write `none: <why>` there. Editing the description re-runs this check.",
  };
}

function reviewVerdict(body, risky) {
  if (risky.length === 0)
    return { ok: true, message: "No ws, db, auth, voice, migration or crypto code changed." };
  const review = reviewLine(body);
  const problem = reviewerProblem(review);
  if (!problem) return { ok: true, message: `Review: ${review}` };
  return {
    ok: false,
    message:
      `This PR ${problem}, but it changes ${risky.length} file(s) that need opus-reviewer (or fable-reviewer for concurrency or auth):\n` +
      risky
        .slice(0, 15)
        .map((f) => `  ${f}`)
        .join("\n") +
      (risky.length > 15 ? `\n  ... and ${risky.length - 15} more` : "") +
      "\nRun opus-reviewer (or fable-reviewer) on the diff, then put `- Review: opus-reviewer (<outcome>)` under Process in the PR description. Editing the description re-runs this check.",
  };
}

function changedFiles(repo, number) {
  const files = [];
  for (let page = 1; ; page++) {
    const out = execFileSync(
      "gh",
      [
        "api",
        `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
        "--jq",
        ".[].filename",
      ],
      {
        encoding: "utf8",
      },
    );
    const batch = out.split("\n").filter(Boolean);
    files.push(...batch);
    if (batch.length < 100) return files;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request;
  const result = verdict({
    body: pr.body,
    files: changedFiles(process.env.GITHUB_REPOSITORY, pr.number),
    author: pr.user?.login,
    title: pr.title,
    headRef: pr.head?.ref,
  });
  console.log(result.message);
  process.exitCode = result.ok ? 0 : 1;
}
