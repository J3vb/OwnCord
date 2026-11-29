/**
 * The chat density: Cosy, Compact or Log. `compactMode` keeps its meaning in
 * every layout; `chatDensity` ("cosy" or "log") sits beside it and is read
 * only in Command Deck on a desktop, so Classic, phones and older builds keep
 * the Compact choice they had. Applied at startup, before the first paint.
 */
import { isDeckDesktop } from "@lib/ui/deckMode";
import { loadPref, savePref } from "./preferences";

export type EffectiveChatDensity = "cosy" | "compact" | "log";

const DENSITY_KEY = "chatDensity";
const COMPACT_KEY = "compactMode";
/** What Deck desktop draws when neither value chooses. */
const DECK_DESKTOP_DEFAULT: "cosy" | "log" = "cosy";

/** The stored `chatDensity`; anything but "cosy" or "log" reads as unset. */
function storedChatDensity(): "cosy" | "log" | null {
  const stored = loadPref<string>(DENSITY_KEY, "");
  return stored === "cosy" || stored === "log" ? stored : null;
}

/** The density the chat is drawn in. In Deck desktop a stored "log" wins,
 *  then Compact, then a stored "cosy", then the default (Cosy); elsewhere
 *  Compact if it is on, else Cosy. */
export function effectiveChatDensity(): EffectiveChatDensity {
  const compact = loadPref<boolean>(COMPACT_KEY, false);
  if (!isDeckDesktop()) return compact ? "compact" : "cosy";
  const stored = storedChatDensity();
  if (stored === "log") return "log";
  if (compact) return "compact";
  return stored ?? DECK_DESKTOP_DEFAULT;
}

/** Writes exactly one of `html.chat-log` and `html.compact-mode`, or neither
 *  (Cosy), from the stored values. */
export function applyChatDensityClasses(): void {
  const density = effectiveChatDensity();
  const classes = document.documentElement.classList;
  classes.toggle("chat-log", density === "log");
  classes.toggle("compact-mode", density === "compact");
}

/** The Compact toggle's save. In Deck desktop it also stores "cosy", so the
 *  toggle always leads out of Log; elsewhere it writes `compactMode` only. */
export function writeCompactToggle(on: boolean): void {
  if (isDeckDesktop()) savePref(DENSITY_KEY, "cosy");
  savePref(COMPACT_KEY, on);
}
