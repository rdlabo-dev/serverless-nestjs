import { jsonBytes } from './outputs.js';

import { fitMemory, memoryReserveBytes } from './compaction.js';
import type { Memory } from './compaction.js';

// Only arrays that can also represent an empty or shortened prefix are safe.
export type TrimmableKey<T> = {
  [K in keyof T]-?: K extends 'messages' | 'observations' | 'memory'
    ? never
    : T[K] extends readonly (infer E)[]
      ? E[] extends T[K]
        ? K
        : never
      : never;
}[keyof T];

// The host chooses the array whose last entries may be discarded. Keep the
// required payload and checkpoint ahead of this array, then fit pending turns.
/** Pack conversation history and memory into a bounded request. */
export function packWithMemory<T extends object>(
  body: T & { memory?: never },
  options: {
    maxBytes: number;
    memory?: Memory;
    visible?: ReadonlySet<string>;
    trimTail?: TrimmableKey<T>;
  },
): T & { memory?: Memory } {
  const { maxBytes, memory, visible = new Set<string>(), trimTail } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid request byte budget');
  const request: T & { memory?: Memory } = { ...body };
  // Reserve only what must survive even when no raw turns fit. A fully
  // visible queue has no wire cost and must never displace host data.
  const minimum = memory && fitMemory(memory, visible, 0);
  let remaining = maxBytes - jsonBytes(minimum ? { ...body, memory: minimum } : body);
  if (trimTail !== undefined) {
    if (['messages', 'observations', 'memory'].includes(String(trimTail)))
      throw new TypeError('Cannot trim dialogue fields');
    const original = body[trimTail];
    if (!Array.isArray(original)) throw new TypeError('Expected an array to trim');
    const tail = original.slice();
    while (remaining < 0 && tail.length) {
      remaining += jsonBytes([tail.pop()]) - 2 + (tail.length ? 1 : 0);
    }
    Object.assign(request, { [trimTail]: tail });
  }
  if (remaining < 0) throw new RangeError('Required request fields exceed the byte budget');
  if (memory) {
    const fitted = fitMemory(memory, visible, maxBytes - jsonBytes(request) - memoryReserveBytes(memory));
    if (fitted) request.memory = fitted;
  }
  if (jsonBytes(request) > maxBytes) throw new RangeError('Required request fields exceed the byte budget');
  return request;
}
