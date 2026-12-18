import { historyKey, type StateKey, type StateStore } from '../conversation/thread-store.js';
import type { ThreadState } from '../conversation/thread-state.js';
import type { ResolvedRequest } from './request.js';
export class AccessRevoked extends Error {}

export interface AuthorizedThread extends Pick<ResolvedRequest, 'signal' | 'budgetScope' | 'context' | 'activeNames'> {
  key: StateKey;
  history: string;
  state?: ThreadState;
}

// Call inside serialize. The queue identity stays stable while membership may change.
export async function loadAuthorized(
  store: StateStore | undefined,
  lock: string,
  request: ResolvedRequest,
  select: (context?: object) => string[],
  mode?: 'checkpoint' | 'discard',
): Promise<AuthorizedThread | null> {
  const { signal, budgetScope } = request;
  signal?.throwIfAborted();
  const context = request.refresh ? await request.refresh() : request.context;
  signal?.throwIfAborted();
  if (context === null) return null;
  const activeNames = select(context);
  const history = historyKey(lock, activeNames);
  const key: StateKey = mode
    ? {
        owner: JSON.stringify({ lock, durable: true }),
        // Keep the stored access tuple compatible with existing scoped checkpoints.
        access: JSON.stringify([null, activeNames]),
      }
    : history;
  let state = await store?.load(typeof key === 'string' ? key : key.owner);
  signal?.throwIfAborted();
  if (typeof key !== 'string' && state && state.access !== key.access) {
    if (mode !== 'discard' || !state.access) state = undefined;
    else key.access = state.access; // Removing a checkpoint must never rebind prior history.
  }
  return {
    key,
    history,
    state,
    signal,
    budgetScope,
    context,
    activeNames,
  };
}
