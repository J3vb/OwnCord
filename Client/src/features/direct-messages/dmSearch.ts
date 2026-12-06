/**
 * What the DM search boxes match: the row's label, the account name behind it and every member of
 * a group, so a person is found by any name the app shows for them. One helper for both layouts.
 */
import type { DmChannel } from "@stores/dm.store";
import { dmDisplayName } from "@stores/dm.store";

/** Every name a conversation answers to, lower-cased and newline-joined. */
export function dmSearchText(dm: DmChannel): string {
  const names = [dmDisplayName(dm), dm.name, dm.recipient.username, dm.recipient.displayName ?? ""];
  for (const p of dm.participants) names.push(p.username, p.displayName ?? "");
  const distinct = new Set(names.filter((n) => n !== "").map((n) => n.toLowerCase()));
  return [...distinct].join("\n");
}

/** Whether `searchText` (from {@link dmSearchText}) answers to the typed query. */
export function dmMatchesQuery(searchText: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q === "" || searchText.includes(q);
}
