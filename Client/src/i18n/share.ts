import { defineCatalog } from "./format";

/** The "Send to" sheet for shares from other apps (features/share/SharePicker.ts).
 *  Its own catalog so the copy loads with that lazy module, not with the main page. */
export const shareText = defineCatalog("share", {
  title: "Send to",
  server: "On {server}",
  files: { one: "{count} file", other: "{count} files" },
  dropped: {
    one: "{count} more file was left out: up to {max} can be shared at once.",
    other: "{count} more files were left out: up to {max} can be shared at once.",
  },
  noSpace: {
    one: "{count} file was left out: your phone is low on storage.",
    other: "{count} files were left out: your phone is low on storage.",
  },
  "search.label": "Search channels and direct messages",
  "search.placeholder": "Search channels and DMs",
  "list.label": "Where to send it",
  "list.empty": "No matching channels or DMs",
});
