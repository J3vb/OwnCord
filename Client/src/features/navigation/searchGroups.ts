/**
 * The Command Deck search dropdown's groups: results in channel order (each
 * channel where its first result falls, the server's order within it), so the
 * row indexes, clicks and arrow keys follow what is painted, and the painting
 * of each channel's rows under its heading.
 */
import { createElement } from "@lib/dom";
import type { SearchResultItem } from "@lib/types";
import { messagingText } from "../../i18n/messaging";
import { resultChannelLabel } from "./searchResultItem";

/** `results` in grouped order: stable, so a page already grouped keeps its order. */
export function groupResults(results: readonly SearchResultItem[]): SearchResultItem[] {
  const byChannel = new Map<number, SearchResultItem[]>();
  for (const r of results) {
    const run = byChannel.get(r.channel_id);
    if (run === undefined) byChannel.set(r.channel_id, [r]);
    else run.push(r);
  }
  return [...byChannel.values()].flat();
}

/**
 * Regroup after a page lands (Load more merges the older page into the groups
 * it belongs to); the highlighted result stays highlighted where it moved.
 */
export function regroup(
  results: readonly SearchResultItem[],
  active: number,
): { results: SearchResultItem[]; active: number } {
  const kept = results[active];
  const grouped = groupResults(results);
  return { results: grouped, active: kept === undefined ? 0 : grouped.indexOf(kept) };
}

/**
 * Paint `rows` (one per result, in the same grouped order) into `list`, each
 * channel's run in a group named by its channel and its count in these results.
 * The visible heading repeats the name, so it is hidden from the reader.
 */
export function paintGroups(
  list: HTMLElement,
  results: readonly SearchResultItem[],
  rows: readonly HTMLElement[],
): void {
  let group: HTMLElement | null = null;
  let channelId = Number.NaN;
  for (let i = 0; i < rows.length; i++) {
    const r = results[i]!;
    if (group === null || r.channel_id !== channelId) {
      channelId = r.channel_id;
      const name = resultChannelLabel(r);
      const count = String(results.filter((x) => x.channel_id === channelId).length);
      group = createElement("div", {
        class: "search-group",
        role: "group",
        "aria-label": messagingText("search.group", { channel: name, count }),
      });
      const head = createElement("div", { class: "search-group-head", "aria-hidden": "true" });
      head.append(createElement("span", {}, name), createElement("span", {}, count));
      group.append(head);
      list.append(group);
    }
    group.append(rows[i]!);
  }
}
