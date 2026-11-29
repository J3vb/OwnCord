import { defineCatalog } from "./format";

// The health and compatibility entries are keyed by the values the rows carry
// (`data-health`, `data-compat`), so the browser looks them up directly.

/**
 * The Command Deck server browser on the connect page. Only the lazy
 * `deckServerBrowser` module reads it, so it stays out of the startup chunk
 * (the `connect` catalog is in startup).
 */
export const connectDeckText = /* @__PURE__ */ defineCatalog("connectDeck", {
  "head.name": "Name",
  "head.address": "Address",
  "head.ping": "Ping",
  "head.user": "User",
  "head.last": "Last connected",

  "info.title": "Info · {name}",
  "info.status": "Status",
  "info.online": "Online",
  "info.compat": "Compatibility",
  "info.remember": "Remember password",
  "info.auto": "Auto connect",
  "info.on": "On",
  "info.off": "Off",
  "info.ping": "{status} · {ms} ms",
  "info.onlineCount": "{count} online",

  online: "Reachable",
  slow: "Reachable, slow",
  offline: "Unreachable",
  checking: "Checking...",

  compatible: "Compatible",
  "client-older": "Needs app update",
  "server-older": "Needs server update",
  unreachable: "Unknown",

  ping: "{ms} ms",
  "last.never": "Never",
  "bar.reachable": "{reachable} of {total} servers reachable",
  "bar.last": "Last connected: {name}, {when}",
});
