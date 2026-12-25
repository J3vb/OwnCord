// The label that lets a pull request loosen a baseline, and the escaping for
// values printed into a GitHub Actions log or step summary. Shared by
// bundle-budget.mjs here and by scripts/checks/ at the repository root, so the
// label name and the escaping cannot drift apart. The values come from files a
// pull request controls, so every output form escapes them.
//
// It lives in Client/ because the nightly mutation run copies Client/ alone
// into its sandbox: Client code may not import from outside Client/
// (tests/unit/clientImportsStayInClient.test.ts), root scripts may import from it.

export const RAISE_LABEL = "raise-baseline";

/** A value on one plain line: CR and LF become spaces. */
export const oneLine = (v) => String(v).replace(/[\r\n]+/g, " ");

// Workflow command values: % CR LF, and in properties also : and ,.
const escData = (v) => String(v).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (v) => escData(v).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** `::level k=v,…::message` with every property value and the message escaped. */
export const command = (level, props, message) =>
  `::${level} ${Object.entries(props)
    .map(([k, v]) => `${k}=${escProp(v)}`)
    .join(",")}::${escData(message)}`;

/**
 * A Markdown table cell: backslash first, then pipe, line breaks to a space,
 * and &, <, > and backtick as HTML entities so a value cannot leave its cell
 * or start markup.
 */
export const mdCell = (v) =>
  String(v)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "&#96;");
