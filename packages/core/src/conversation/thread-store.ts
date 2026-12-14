import type { Conversation } from '../context/conversation.js';
import type { Pending } from '../tools/confirmation.js';
export type Receipt =
  | { interruptId: string; state: 'claimed'; name: string; version: string }
  | { interruptId: string; state: 'completed' | 'declined' | 'expired' | 'invalidated' };
export interface ThreadState extends Conversation {
  execution?: import('./checkpoint.js').ExecutionCheckpoint;
  interrupt?: (Pending & { state: 'pending' }) | Receipt;
}

export function blocksNewRun(state?: ThreadState) {
  const execution = state?.execution;
  if (
    execution &&
    (execution.write?.state === 'claimed' ||
      !Number.isSafeInteger(execution.expiresAt) ||
      execution.expiresAt > Date.now())
  )
    return true;
  const interrupt = state?.interrupt;
  if (interrupt?.state === 'claimed') return true;
  return (
    interrupt?.state === 'pending' && (!Number.isSafeInteger(interrupt.expiresAt) || interrupt.expiresAt > Date.now())
  );
}

/** Preserve the complete opaque key. A thread ID alone never authorizes access. */
export interface ThreadStore {
  /** Hold a shared, exclusive lock for the entire read, execution and commit. Run work exactly once. */
  withLock?<T>(key: string, work: () => Promise<T>): Promise<T>;
  load(key: string): Promise<ThreadState | undefined>;
  save(key: string, state: ThreadState): Promise<void>;
}

// Evict the least recently saved conversation. Reads and failed turns do not renew it.
export function memoryThreadStore(maxThreads = 100): ThreadStore {
  if (!Number.isSafeInteger(maxThreads) || maxThreads < 1) throw new RangeError('Expected a positive thread capacity');
  const rows = new Map<string, ThreadState>();
  return {
    async load(id) {
      return rows.get(id);
    },
    async save(id, state) {
      rows.delete(id);
      rows.set(id, state);
      if (rows.size > maxThreads) rows.delete(rows.keys().next().value!);
    },
  };
}

// Handles returned independently by resumeThread must wait for the same
// durable write. Drop idle queue keys, including after a failed turn.
const queues = new WeakMap<ThreadStore, Map<string, Promise<void>>>();
export function serialize<T>(store: ThreadStore, id: string, task: () => Promise<T>) {
  return enqueue(store, id, () => withThreadLock(store, id, task));
}

export function withThreadLock<T>(store: ThreadStore, id: string, task: () => Promise<T>) {
  if (!store.withLock) return task();
  // Lock implementations must never replay a turn containing an external write.
  let started = false;
  return store.withLock(id, async () => {
    if (started) throw new Error('A thread lock cannot replay a turn');
    started = true;
    return task();
  });
}

// Queue parsing too, so a later in-process submission cannot overtake a request body.
export function enqueue<T>(store: ThreadStore, id: string, task: () => Promise<T>) {
  let queue = queues.get(store);
  if (!queue) queues.set(store, (queue = new Map()));
  const result = (queue.get(id) ?? Promise.resolve()).then(task);

  const done = result.then(release, release);
  function release() {
    if (queue?.get(id) === done) queue.delete(id);
  }
  queue.set(id, done);
  return result;
}

export function validThreadId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}
export function threadKey(id: string, scope?: readonly string[], allowedTools?: readonly string[]) {
  if (!validThreadId(id)) throw new TypeError('Invalid thread id');
  // A scoped key can never be parsed as a public UUID. Encode components
  // separately so delimiters in account IDs cannot alias another partition.
  // The nested list cannot collide with an ordinary string-only scope.
  // A changed policy must never restore old observations or a compacted summary.
  return !scope && allowedTools
    ? JSON.stringify([null, allowedTools, id])
    : scope
      ? JSON.stringify(allowedTools ? [scope, allowedTools, id] : [...scope, id])
      : id;
}
