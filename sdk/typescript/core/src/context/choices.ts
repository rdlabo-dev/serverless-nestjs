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

/** Resolve exact labels in every requested group. Ambiguous labels require numbered choices. */
export function matchChoices<Key extends string | number>(
  keys: readonly Key[],
  labels: readonly string[],
  offered: (key: Key) => readonly string[] | undefined,
): { key: Key; numbers: number[] }[] | undefined {
  if (!keys.length || !labels.length || new Set(keys).size !== keys.length) return;
  const matches = [];
  for (const key of keys) {
    const items = offered(key);
    if (!items) return;
    const numbers = [];
    for (const label of labels) {
      const index = items.indexOf(label);
      if (index < 0 || index !== items.lastIndexOf(label)) return;
      numbers.push(index + 1);
    }
    matches.push({ key, numbers });
  }
  return matches;
}

// At most four choices. Try each display order, consuming each occurrence once.
function containsChoices(text: string, labels: string[], start = 0): boolean {
  if (!labels.length) return true;
  return labels.some((label, index) => {
    const at = text.indexOf(label, start);
    return (
      at >= 0 &&
      containsChoices(
        text,
        labels.filter((_, i) => i !== index),
        at + label.length,
      )
    );
  });
}

export function offeredChoices(message: string, labels: string[]) {
  if (labels.length < 2 || labels.length > 4) return false;
  const keys = labels.map(label => label.normalize());
  return new Set(keys).size === labels.length && containsChoices(message.normalize(), keys);
}
