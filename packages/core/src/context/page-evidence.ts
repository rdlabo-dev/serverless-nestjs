import { signature } from '../tools/arguments.js';
import type { Item } from '../loop/turn.js';

type Fact = { name: string; args: unknown; result?: unknown };

// A restarted page replaces only the earlier version of this query. Keep
// the execution journal intact for accounting, recovery and audit.
function supersededPages<T extends Fact>(facts: readonly T[]) {
  const replaced = new Set<string>();
  const stale = new Set<T>();
  for (let index = facts.length - 1; index >= 0; index--) {
    const fact = facts[index]!;
    const page = fact.result;
    if (!page || typeof page !== 'object' ||
        !('text' in page && typeof page.text === 'string' && 'nextCursor' in page &&
          'restarted' in page && typeof page.restarted === 'boolean')) continue;
    if (!fact.args || typeof fact.args !== 'object' || Array.isArray(fact.args)) continue;
    const { cursor, ...args } = fact.args as Record<string, unknown>;
    const key = signature({ name: fact.name, args });
    if (replaced.has(key)) stale.add(fact);
    if (page.restarted && typeof cursor === 'string' && cursor) replaced.add(key);
  }
  return stale;
}

export function currentFacts<T extends Fact>(facts: T[]) {
  const stale = supersededPages(facts);
  return stale.size ? facts.filter(fact => !stale.has(fact)) : facts;
}

// Runtime items are emitted in adjacent pairs. Keep both halves or neither.
export function currentPages(items: readonly Item[]) {
  const facts = [];
  for (const [index, output] of items.entries()) {
    if (output.kind !== 'output' || output.error !== undefined) continue;
    const call = items[index - 1];
    if (call?.kind === 'call' && call.name === output.name && call.id === output.callId)
      facts.push({ name: call.name, args: call.args, result: output.result, call, output });
  }
  const stale = supersededPages(facts);
  if (!stale.size) return items;
  const hidden = new Set<Item>();
  for (const { call, output } of stale) {
    hidden.add(call);
    hidden.add(output);
  }
  return items.filter(item => !hidden.has(item));
}
