import { policy, runtime } from '../wasm.js';
import { jsonBytes, validateOutputLimit } from './outputs.js';
import { signature } from '../tools/arguments.js';
import type { Item } from '../types/turn.js';

type Fact = { name: string; args: unknown; result?: unknown };

export function isPage(value: unknown): value is { text: string; nextCursor: string | null; restarted: boolean } {
  return (
    !!value &&
    typeof value === 'object' &&
    'text' in value &&
    typeof value.text === 'string' &&
    'nextCursor' in value &&
    (typeof value.nextCursor === 'string' || value.nextCursor === null) &&
    'restarted' in value &&
    typeof value.restarted === 'boolean'
  );
}

// The managed loop has room for three reads before its default final answer.
// Never expand an explicit cap or the allowance for unrelated results.
export function pageBudget(items: readonly Item[]) {
  const outputs = items.filter(item => item.kind === 'output');
  return outputs.length >= 3 && outputs.every(item => !item.error && isPage(item.result)) ? 3 * 8192 : outputLimit();
}

// A restarted page replaces only the earlier version of this query. Keep
// the execution journal intact for accounting, recovery and audit.
function supersededPages<T extends Fact>(facts: readonly T[]) {
  let pages: ReturnType<typeof runtime> | undefined;
  const stale = new Set<T>();
  for (let index = facts.length - 1; index >= 0; index--) {
    const fact = facts[index]!;
    const page = fact.result;
    if (!isPage(page)) continue;
    if (!fact.args || typeof fact.args !== 'object' || Array.isArray(fact.args)) continue;
    const { cursor, ...args } = fact.args as Record<string, unknown>;
    const key = signature({ name: fact.name, args });
    pages ??= runtime();
    if (!pages.core.visible_page(pages.id(key), page.restarted, typeof cursor === 'string' && !!cursor))
      stale.add(fact);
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

export function outputLimit(bytes = policy().output_bytes()) {
  return validateOutputLimit(bytes);
}

// Prefer recent evidence, retaining call/result pairs even when the payload
// cannot fit. Protocol framing and omission notices are outside this budget.
export function omittedOutputs<T>(rows: readonly T[], value: (row: T) => unknown, remaining: number) {
  const omitted = new Map<T, { completed: true; outputOmitted: true; originalBytes: number }>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const bytes = jsonBytes(value(row));
    const left = policy().output_remaining(remaining, bytes);
    if (left < 0) omitted.set(row, { completed: true, outputOmitted: true, originalBytes: bytes });
    else remaining = left;
  }
  return omitted;
}
