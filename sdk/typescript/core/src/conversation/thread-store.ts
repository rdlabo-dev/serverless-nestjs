import { withSignal } from '../transport/abort.js';
import writePolicy from '../tools/write-policy.js';
import { threadSnapshot } from '../context/snapshot.js';
import type { Conversation } from '../context/conversation.js';
import type { Pending } from '../tools/confirmation.js';
export type Receipt =
  | ({ interruptId: string; state: 'claimed' } & Pick<
      Pending,
      'budgetScope' | 'tokenScope' | 'delegated' | 'name' | 'version'
    >)
  | { interruptId: string; state: 'completed' | 'declined' | 'expired' | 'invalidated' };
export interface ThreadState extends Conversation {
  execution?: import('./checkpoint.js').ExecutionCheckpoint;
  interrupt?: (Pending & { state: 'pending' }) | Receipt;
}

export function recovery(state: keyof typeof writePolicy.recover | undefined) {
  return typeof state === 'string' && Object.hasOwn(writePolicy.recover, state)
    ? writePolicy.recover[state]
    : 'conflict';
}

export function pendingApproval(receipt: ThreadState['interrupt']): receipt is Pending & { state: 'pending' } {
  return recovery(receipt?.state) === 'approve';
}

export function needsReconciliation(state: ThreadState) {
  return recovery(state.interrupt?.state) === 'reconcile' || recovery(state.execution?.write?.state) === 'reconcile';
}

export function blocksNewRun(state?: ThreadState) {
  if (!state) return false;
  if (needsReconciliation(state)) return true;
  const { execution, interrupt } = state;
  const active = (expiresAt: number) => !Number.isSafeInteger(expiresAt) || expiresAt > Date.now();
  return (!!execution && active(execution.expiresAt)) || (pendingApproval(interrupt) && active(interrupt.expiresAt));
}

/** Preserve the complete opaque key. A thread ID alone never authorizes access. */
interface Store<T> {
  /** Hold a shared, exclusive lock for the entire read, execution and commit. Run work exactly once. */
  withLock?<T>(key: string, work: () => Promise<T>): Promise<T>;
  load(key: string): Promise<T | undefined>;
  save(key: string, snapshot: T): Promise<void>;
}

export type ThreadStore = Store<string>;
export type StateStore = Store<ThreadState>;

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
      await storage.save(key, threadSnapshot.encode(state));
    },
    ...(storage.withLock && { withLock: storage.withLock.bind(storage) }),
  };
  adapters.set(storage, store);
  return store;
}

// Evict the least recently saved conversation. Reads and failed turns do not renew it.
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
