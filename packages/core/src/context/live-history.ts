import { background, type Memory } from './compaction.js';
import { jsonBytes } from './outputs.js';

export type ModelInputBytes = Readonly<Record<string, number>>;

export function inputLimits(limits?: ModelInputBytes) {
  const result = new Map(Object.entries(limits ?? {}));
  for (const [model, bytes] of result)
    if (!model.trim() || !Number.isSafeInteger(bytes) || bytes < 1)
      throw new RangeError('Expected a positive input byte limit per model');
  return result;
}

// Render the optional backlog from the original on every step, including
// after model changes. Keep the checkpoint, user input and evidence intact.
export function liveHistory() {
  let memory: Memory | undefined;
  const views = new WeakSet<object>();
  function view(value: Memory) {
    const item = background(value);
    if (item) views.add(item);
    return item;
  }
  const indexOfView = (messages: unknown[]) =>
    messages.findIndex((row) => row !== null && typeof row === 'object' && views.has(row));
  let overflow = false;

  function render(source: Memory) {
    memory = source;
    return view(source);
  }

  function fit(messages: unknown[], limit?: number, system?: string) {
    if (!overflow && limit === undefined) return true;
    const index = indexOfView(messages);
    const fits = () =>
      limit === undefined ||
      jsonBytes(system === undefined ? messages : [{ role: 'system', content: system }, ...messages]) <= limit;
    if (index < 0 || !memory?.pending?.length) return fits();
    // Measure the actual nested JSON, including escaping and the gap notice.
    // Only whole pending turns can be omitted, oldest first.
    const { checkpoint, pending } = memory;
    if (!overflow) {
      messages[index] = view(memory);
      if (fits()) return true;
    }
    const useSuffix = (start: number) => {
      messages[index] = view({ checkpoint, incomplete: true, pending: pending.slice(start) });
      return fits();
    };
    if (!useSuffix(pending.length)) return false;
    if (overflow) return true;
    let low = 1,
      high = pending.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (useSuffix(mid)) high = mid;
      else low = mid + 1;
    }
    return useSuffix(low);
  }

  function shrink(messages: unknown[]) {
    const prefix = messages[indexOfView(messages)];
    if (overflow || !prefix || !memory?.pending?.length) return false;
    const reduced = view({ checkpoint: memory.checkpoint, incomplete: true })!;
    if (jsonBytes(reduced) >= jsonBytes(prefix)) return false;
    overflow = true;
    return true;
  }
  return { render, fit, shrink };
}
