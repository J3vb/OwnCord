import { defineCatalog } from "./format";

/**
 * The Command Deck call view. Only the video grid's lazy chunk reads it, so it
 * stays out of the startup chunk.
 */
export const callDeckText = /* @__PURE__ */ defineCatalog("callDeck", {
  "strip.label": "Call",
  "strip.layout": "Call layout",
  "strip.stage": "Stage",
  "strip.grid": "Grid",
  "strip.stageHint": "Watch a stream or show your camera to use Stage",
  "strip.chat": "Chat",

  "live.badge": "LIVE",
  "live.one": "{name} is sharing their screen",
  "live.you": "You are sharing your screen",
  "live.many": {
    one: "{name} and {count} more are sharing",
    other: "{name} and {count} more are sharing",
  },
});
