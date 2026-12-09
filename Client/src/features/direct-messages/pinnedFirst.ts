/**
 * The pinned-first order every DM list shares: the pinned conversations at the
 * top in pin order (oldest pin first), the rest after them in the order they
 * came in. A pinned id with no conversation in the list is skipped.
 */
export function pinnedFirst<T>(
  list: readonly T[],
  idOf: (item: T) => number,
  pinnedIds: readonly number[],
): T[] {
  if (pinnedIds.length === 0) return [...list];
  const byId = new Map<number, T>();
  for (const item of list) byId.set(idOf(item), item);
  const pinned: T[] = [];
  const taken = new Set<number>();
  for (const id of pinnedIds) {
    const item = byId.get(id);
    if (item === undefined || taken.has(id)) continue;
    pinned.push(item);
    taken.add(id);
  }
  if (pinned.length === 0) return [...list];
  return [...pinned, ...list.filter((item) => !taken.has(idOf(item)))];
}
