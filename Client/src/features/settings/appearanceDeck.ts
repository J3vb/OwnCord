/**
 * The Chat density row of Settings > Appearance in Command Deck on a desktop:
 * Cosy, Compact or Log, in place of the Compact toggle that Classic and phones
 * keep. Its search entries and cache key follow the same gate, so a search
 * for "Compact mode" finds whichever row the tab shows.
 */

import { isDeckDesktop } from "@lib/ui/deckMode";
import { applyChatDensityClasses, type EffectiveChatDensity } from "@lib/prefs/chatDensity";
import { savePref } from "@lib/prefs/preferences";
import { buildChoiceRow } from "./settingRow";
import { settingsText as t } from "../../i18n/settings";

/**
 * The stored values a pick leaves. Log stores only `chatDensity`, so Classic
 * and phones keep the Compact choice they had; Cosy and Compact store "cosy"
 * and set `compactMode`, which every layout reads.
 */
export function writeChatDensity(choice: EffectiveChatDensity): void {
  if (choice === "log") {
    savePref("chatDensity", "log");
    return;
  }
  savePref("chatDensity", "cosy");
  savePref("compactMode", choice === "compact");
}

/** The density the page is drawn in: the classes `applyChatDensityClasses()`
 *  keeps in step with the stored values from startup on. */
function drawnChatDensity(): EffectiveChatDensity {
  const classes = document.documentElement.classList;
  if (classes.contains("chat-log")) return "log";
  return classes.contains("compact-mode") ? "compact" : "cosy";
}

/** The Chat density row: a segmented choice that applies at once. */
export function buildChatDensityRow(signal: AbortSignal): HTMLDivElement {
  const { row } = buildChoiceRow<EffectiveChatDensity>({
    signal,
    label: t("appearance.chatDensity"),
    desc: t("appearance.chatDensity.desc"),
    testId: "appearance-chat-density",
    options: [
      ["cosy", t("appearance.chatDensity.cosy")],
      ["compact", t("appearance.chatDensity.compact")],
      ["log", t("appearance.chatDensity.log")],
    ],
    current: drawnChatDensity,
    save: (choice) => {
      writeChatDensity(choice);
      applyChatDensityClasses();
    },
  });
  return row;
}

/** Search text for the density row the tab shows: the Chat density row (whose
 *  description names Compact mode) in Deck desktop, else the Compact toggle. */
export function densitySearchEntries(): string[] {
  return isDeckDesktop()
    ? [t("appearance.chatDensity"), t("appearance.chatDensity.desc")]
    : [t("appearance.compactMode")];
}

/** Part of the search cache key: Deck desktop changes which row Appearance shows. */
export function densitySearchKey(): string {
  return isDeckDesktop() ? "deck-desktop" : "other";
}
