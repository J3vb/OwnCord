/**
 * The Log density's own label parts: the day label ("Today · Fri 28 Nov") and
 * the NEW label's count with its key hint. They are created whenever the
 * running layout is Command Deck and carry `log-label`, which deck-shared.css
 * hides and deck-chat.css shows only on a list drawn in Log, so a change of
 * look shows the right parts with no redraw. Classic creates none of them.
 * They are plain text and hold no control. This module is its own chunk,
 * loaded in Command Deck only (logLabelsLoad.ts).
 */
import { appendChildren, createElement } from "@lib/dom";
import { runningScreenLayout } from "@lib/prefs/screenLayout";
import { formatDate } from "../../../i18n/format";
import { messagingText } from "../../../i18n/messaging";
import { formatBadgeCount, parseTimestamp } from "../formatting";

const DAY_LABEL = "log-label log-day";

/** True on the calendar day `days` before `now`'s, in local time. */
function daysBefore(date: Date, now: Date, days: number): boolean {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return (
    date.getFullYear() === day.getFullYear() &&
    date.getMonth() === day.getMonth() &&
    date.getDate() === day.getDate()
  );
}

/** "Today" or "Yesterday" for those two days, else null. */
function relativeDay(date: Date, now: Date): string | null {
  if (daysBefore(date, now, 0)) return messagingText("log.day.today");
  if (daysBefore(date, now, 1)) return messagingText("log.day.yesterday");
  return null;
}

/** The weekday, day and month in the date locale's own order, with the year
 *  for a day in another year than `now`'s. */
function dayDate(date: Date, now: Date): string {
  const options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return formatDate(date, options);
}

/** The day label's parts for `iso`, read against the clock now. */
function dayParts(iso: string): (HTMLElement | string)[] {
  const date = parseTimestamp(iso);
  const now = new Date(Date.now());
  const relative = relativeDay(date, now);
  const shown = dayDate(date, now);
  if (relative === null) return [shown];
  return [
    createElement("span", { class: "log-day-rel" }, relative),
    messagingText("log.day.separator"),
    shown,
  ];
}

/** Adds the Log day label to the day divider of `iso`; nothing outside the
 *  Deck layout. */
export function logDayLabel(divider: Element, iso: string): void {
  if (runningScreenLayout() !== "deck") return;
  const label = createElement("span", { class: DAY_LABEL });
  appendChildren(label, ...dayParts(iso));
  divider.append(label);
}

/** Write `iso`'s day again into a drawn divider's Log label, and add the label
 *  to a divider drawn before the load had started. */
export function relabelLogDay(el: Element, iso: string): void {
  const divider = el.matches(".msg-day-divider") ? el : el.querySelector(".msg-day-divider");
  if (divider === null) return;
  const label = divider.querySelector(".log-day");
  if (label === null) logDayLabel(divider, iso);
  else label.replaceChildren(...dayParts(iso));
}

/** Adds the NEW label's Log part to the NEW divider: the count of messages
 *  unread when the channel was opened, as the unread badge writes it ("99+"
 *  when capped), a rule and the hint that Esc marks them read. Nothing outside
 *  the Deck layout. */
export function logNewCount(divider: HTMLElement, openedUnread: number): void {
  if (runningScreenLayout() !== "deck") return;
  const part = createElement("span", { class: "log-label log-new" });
  const hint = createElement("span", { class: "log-new-hint" });
  appendChildren(
    hint,
    createElement("span", { class: "kbd", "aria-hidden": "true" }, messagingText("log.new.escKey")),
    createElement("span", { "aria-hidden": "true" }, messagingText("log.new.markRead")),
    createElement("span", { class: "sr-only" }, messagingText("log.new.escHint")),
  );
  appendChildren(
    part,
    createElement(
      "span",
      { class: "log-new-count" },
      messagingText("log.new.count", { count: formatBadgeCount(openedUnread) }),
    ),
    createElement("span", { class: "log-new-rule" }),
    hint,
  );
  divider.append(part);
}
