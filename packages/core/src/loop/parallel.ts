import type { ToolCall } from '../tools/arguments.js';
import type { Item } from './turn.js';

// Only publication is ordered. I/O starts immediately for all eligible reads.
const previous = new WeakMap<ToolCall, Promise<void>>();
export const precedingReads = (call: ToolCall) => previous.get(call);

export async function readBatch(
  calls: ToolCall[],
  step: number,
  items: Item[],
  execute: (call: ToolCall) => Promise<unknown>,
) {
  let tail = Promise.resolve();
  const pending = calls.map((call) => {
    const before = tail;
    previous.set(call, before);
    const work = Promise.resolve().then(() => execute(call));
    tail = Promise.allSettled([before, work]).then(() => {
      previous.delete(call);
    });
    return work;
  });
  const results = await Promise.allSettled(pending);
  for (const [i, result] of results.entries()) {
    const call = calls[i]!;
    items.push({ kind: 'call', ...call, step });
    items.push({
      kind: 'output',
      name: call.name,
      callId: call.id,
      ...(result.status === 'fulfilled' && result.value !== undefined
        ? { result: result.value }
        : { error: 'rejected' }),
    });
  }
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}
