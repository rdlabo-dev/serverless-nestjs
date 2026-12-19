import { withSignal } from '../transport/abort.js';
import { threadSnapshot } from '../context/snapshot.js';
import type { ThreadState } from './thread-state.js';

/** Preserve the complete opaque key. A thread ID alone never authorizes access. */
interface Store<T, K = string> {
  /** Hold a shared, exclusive lock for the entire read, execution and commit. Run work exactly once. */
  withLock?<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** Read the saved conversation snapshot if present. */
  load(key: string): Promise<T | undefined>;
  /** Persist the conversation snapshot under its scoped key. */
  save(key: K, snapshot: T): Promise<void>;
}

/** Persist serialized conversations under the full opaque key. Durable execution also requires an exclusive lock. */
export type ThreadStore = Store<string>;
// Durable checkpoints must remain addressable by the owner for cancellation.
// Store their history binding atomically with the snapshot, never in a second index.
export type StateKey = string | { owner: string; access: string };
export type StateStore = Store<ThreadState, StateKey>;

export function historyKey(lock: string, tools: readonly string[]) {
  return JSON.stringify({ lock, tools });
}

// Reuse the same queue across agents sharing one storage connection.
const adapters = new WeakMap<ThreadStore, StateStore>();
export function stateStore(storage: ThreadStore): StateStore {
  const existing = adapters.get(storage);
  if (existing) return existing;
  const store: StateStore = {
    async load(key) {
      const data = await storage.load(key);
      return data === undefined ? undefined : threadSnapshot.decode(data);
    },
    async save(key, state) {
      if (typeof key === 'string') await storage.save(key, threadSnapshot.encode(state));
      else await storage.save(key.owner, threadSnapshot.encode({ ...state, access: key.access }));
    },
    ...(storage.withLock && { withLock: storage.withLock.bind(storage) }),
  };
  adapters.set(storage, store);
  return store;
}

/** Keep up to 100 conversations by default, evicting the least recently saved when full. */
export function memoryThreadStore(maxThreads = 100): ThreadStore {
  if (!Number.isSafeInteger(maxThreads) || maxThreads < 1) throw new RangeError('Expected a positive thread capacity');
  const rows = new Map<string, string>();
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
const queues = new WeakMap<StateStore, Map<string, Promise<void>>>();
export function serialize<T>(store: StateStore, id: string, task: () => Promise<T>) {
  return enqueue(store, id, () => withThreadLock(store, id, task));
}

export function withThreadLock<T>(store: StateStore, id: string, task: () => Promise<T>) {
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
export function enqueue<T>(
  store: StateStore,
  id: string,
  task: () => Promise<T>,
  waiting?: { signal: AbortSignal; cancelled: () => T },
) {
  let queue = queues.get(store);
  if (!queue) queues.set(store, (queue = new Map()));
  const previous = queue.get(id) ?? Promise.resolve();
  // Race only the wait. Once started, the turn owns cancellation and settlement.
  const result = waiting
    ? withSignal(() => previous, waiting.signal).then(task, waiting.cancelled)
    : previous.then(task);
  // A cancelled waiter can finish early, but cannot let the next turn overtake its predecessor.
  const done = previous.then(() => result).then(release, release);
  function release() {
    if (queue?.get(id) === done) queue.delete(id);
  }
  queue.set(id, done);
  return result;
}

export function validThreadId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}
export function threadKey(id: string, scope?: readonly string[]) {
  if (!validThreadId(id)) throw new TypeError('Invalid thread id');
  // A scoped key can never be parsed as a public UUID. Encode components
  // separately so delimiters in account IDs cannot alias another partition.
  return scope ? JSON.stringify([...scope, id]) : id;
}
