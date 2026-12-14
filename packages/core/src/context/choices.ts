/**
 * Resolve one-based positions against the original offers, never a fresh query.
 * Reject the whole selection on missing or ambiguous groups. Unanswered groups
 * stay in display order. The caller owns the scope and lifetime of the offers.
 */
export function resolveChoices<Group, Item, Key extends string | number>(
  groups: readonly Group[],
  selections: readonly { key: Key; numbers: readonly number[] }[],
  offer: (group: Group) => { key: Key; items: readonly Item[] },
): { resolved: { group: Group; items: Item[] }[]; pending: Group[] } | undefined {
  const pending = new Map<Key, { group: Group; items: readonly Item[] }>();
  for (const group of groups) {
    const { key, items } = offer(group);
    if (pending.has(key)) return undefined;
    pending.set(key, { group, items });
  }
  const resolved: { group: Group; items: Item[] }[] = [];
  for (const { key, numbers } of selections) {
    const entry = pending.get(key);
    if (!entry || !numbers.length) return undefined;
    const items: Item[] = [];
    for (const position of new Set(numbers)) {
      if (!Number.isSafeInteger(position) || position < 1 || position > entry.items.length) return undefined;
      if (!Object.hasOwn(entry.items, position - 1)) return undefined;
      items.push(entry.items[position - 1]!);
    }
    resolved.push({ group: entry.group, items });
    pending.delete(key);
  }
  return { resolved, pending: Array.from(pending.values(), ({ group }) => group) };
}
