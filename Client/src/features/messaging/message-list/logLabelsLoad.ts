/**
 * The Log labels (logLabels.ts) live in their own chunk, fetched only when the
 * running layout is Command Deck: the main chat's density watch starts the
 * load when the chat area mounts. A divider gets its label once the load has
 * ended, a microtask after it is drawn when the chunk is already in, so
 * before the next paint; the divider's height is fixed in Log, so nothing is
 * measured differently. A failed load is ignored, and deck-chat.css keeps a
 * divider with no label showing its Classic date and rules.
 */
import { runningScreenLayout } from "@lib/prefs/screenLayout";
import { formatFullDate } from "../formatting";

type LogLabels = typeof import("./logLabels");

/** The labels' load, started in Command Deck only; null elsewhere. It
 *  resolves to null when the load failed. */
export let logLabelsLoad: Promise<LogLabels | null> | null = null;

/** Starts the load in Command Deck (once) and returns it; elsewhere null. */
export function preloadLogLabels(): Promise<LogLabels | null> | null {
  if (runningScreenLayout() === "deck") {
    logLabelsLoad ??= import("./logLabels").catch(() => null);
  }
  return logLabelsLoad;
}

/** Writes `iso`'s date again into a drawn day divider: its Classic date now
 *  and, once the labels are in, its Log label, added if the divider was drawn
 *  before the load started. */
export function relabelDayDivider(el: Element, iso: string): void {
  const date = el.querySelector(".msg-day-divider .date");
  if (date !== null) date.textContent = formatFullDate(iso);
  void logLabelsLoad?.then((labels) => labels?.relabelLogDay(el, iso));
}
