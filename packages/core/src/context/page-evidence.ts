import { outputLimit } from './outputs.js';
import { signature } from '../tools/arguments.js';
import type { Item } from '../loop/turn.js';

type Fact = { name: string; args: unknown; result?: unknown };

function isPage(value: unknown): value is { text: string; nextCursor: string | null; restarted: boolean } {
  return !!value && typeof value === 'object' &&
    'text' in value && typeof value.text === 'string' &&
    'nextCursor' in value && (typeof value.nextCursor === 'string' || value.nextCursor === null) &&
    'restarted' in value && typeof value.restarted === 'boolean';
}

// The managed loop has room for three reads before its default final answer.
// Never expand an explicit cap or the allowance for unrelated results.
export function pageBudget(items: readonly Item[]) {
  const outputs = items.filter(item => item.kind === 'output');
  return outputs.length >= 3 && outputs.every(item => !item.error && isPage(item.result))
    ? 3 * 8192 : outputLimit();
}

// A restarted page replaces only the earlier version of this query. Keep
// the execution journal intact for accounting, recovery and audit.
function supersededPages<T extends Fact>(facts: readonly T[]) {
  const replaced = new Set<string>();
  const stale = new Set<T>();
  for (let index = facts.length - 1; index >= 0; index--) {
    const fact = facts[index]!;
    const page = fact.result;
    if (!isPage(page)) continue;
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
