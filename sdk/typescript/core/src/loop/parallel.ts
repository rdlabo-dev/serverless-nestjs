import { trackParallelReads } from '../tools/outcomes.js';
import type { ToolCall } from '../types/tool.js';
import type { Item } from '../types/turn.js';

// Only publication is ordered. I/O starts immediately for all eligible reads.
const previous = new WeakMap<ToolCall, () => Promise<void>>();
export function precedingReads(call: ToolCall) {
  return previous.get(call);
}

export async function readBatch(
  calls: ToolCall[],
  step: number,
  items: Item[],
  execute: (call: ToolCall) => Promise<unknown>,
) {
  const batch = trackParallelReads(calls);
  // Do not publish evidence or checkpoint a read until every sibling has
  // returned or failed. Failed and skipped calls also release the barrier.
  let remaining = calls.length;
  const { promise: ready, resolve: release } = Promise.withResolvers<void>();
  let tail = Promise.resolve();
  const pending = calls.map(call => {
    const before = tail;
    let arrived = false;
    function arrive() {
      if (arrived) return;
      arrived = true;
      if (--remaining === 0) release();
    }
    previous.set(call, async () => {
      arrive();
      await ready;
      if (batch?.error) throw batch.error;
      await before;
    });
    const work = Promise.resolve()
      .then(() => execute(call))
      .finally(arrive);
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
