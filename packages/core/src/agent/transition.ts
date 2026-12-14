import { Journal, matchesBudget, type Policy } from '../conversation/checkpoint.js';
import { blocksNewRun, type ThreadStore, type ThreadState } from '../conversation/thread-store.js';
import type { Observation } from '../conversation/observation.js';
import type { InterruptDecision } from '../tools/confirmation.js';
import type { ExecutionServices } from './interrupt.js';
import type { AuthorizedThread } from './authorization.js';
import { finishTurn, type Turn } from './turn.js';

export type Command = string | InterruptDecision | { runId: string };
interface ReadyTurn {
  message: string;
  state?: ThreadState;
  restored: boolean;
}

// Only a fresh question or a verified continuation can reach model inference.
export async function prepareTurn(
  id: string,
  message: Command,
  session: AuthorizedThread,
  store: ThreadStore,
  execution: ExecutionServices | undefined,
  observation: Observation,
): Promise<ReadyTurn | Turn> {
  const { key, context, allowedTools, signal, budgetScope } = session;
  let { state } = session;
  const policy = execution?.checkpoints;
  if (typeof message !== 'string' && 'interruptId' in message && !execution?.interrupts)
    return finishTurn(id, undefined, { errorCode: 'invalid_request' });
  if (
    typeof message !== 'string' &&
    state &&
    execution &&
    (state.interrupt?.state === 'claimed' || state.execution?.write?.state === 'claimed')
  ) {
    return execution.reconcile(id, key, state, message, allowedTools, context, signal, budgetScope);
  }
  let restored = false;
  if (typeof message !== 'string' && 'runId' in message) {
    const row = state?.execution;
    if (
      !policy ||
      !row ||
      row.runId !== message.runId ||
      row.version !== policy.version ||
      !matchesBudget(row.budgetScope, budgetScope) ||
      !Number.isSafeInteger(row.expiresAt) ||
      row.expiresAt <= Date.now() ||
      row.write?.state === 'claimed' ||
      state?.interrupt?.state === 'pending' ||
      state?.interrupt?.state === 'claimed'
    )
      return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
    message = row.message;
    restored = true;
  }
  if (typeof message !== 'string') {
    if (!execution || !state) return finishTurn(id, undefined, { errorCode: 'invalid_request' });
    const resumed = await execution.resume(
      id,
      key,
      state,
      message,
      allowedTools,
      context,
      signal,
      observation,
      budgetScope,
    );
    if (!('continuation' in resumed)) return resumed;
    state = resumed.continuation;
    message = state.execution!.message;
    restored = true;
    signal?.throwIfAborted();
  }
  if (!restored && blocksNewRun(state)) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
  if (!restored && state?.interrupt?.state === 'pending') {
    // A new run can replace a pending command only after its deadline.
    state = {
      ...state,
      execution: undefined,
      interrupt: { state: 'expired', interruptId: state.interrupt.interruptId },
    };
    await store.save(key, state);
    observation.notify({ type: 'interrupt.resolved', resolution: 'expired', runId: observation.runId });
    signal?.throwIfAborted();
  }

  return { message, state, restored };
}

// The authorized thread owns both checkpoint transitions under the same lock.
export function openCheckpoint(
  policy: Policy,
  store: ThreadStore,
  session: AuthorizedThread,
  { message, state, restored }: ReadyTurn,
  observation: Observation,
  saved: () => void,
) {
  const journal = Journal.open(
    policy,
    store,
    session.key,
    restored ? state : state && { ...state, execution: undefined, interrupt: undefined },
    message,
    observation.runId,
    session.budgetScope,
    saved,
  );
  observation.journal = journal;
  journal.row.calendar = observation.calendar;
  const control = observation.control;
  if (control) control.persist = () => journal.redirect(control.question(message), observation.tokens);
}

export async function discardCheckpoint(
  policy: Policy, store: ThreadStore, session: AuthorizedThread, runId: string,
) {
  const { state, key, budgetScope, signal } = session;
  const row = state?.execution;
  if (
    !state || !row || row.runId !== runId || row.version !== policy.version ||
    !matchesBudget(row.budgetScope, budgetScope) ||
    row.write !== undefined || state.interrupt !== undefined ||
    !row.facts.length || !row.facts.every(f => policy.reads.has(f.name))
  ) return false;
  signal?.throwIfAborted();
  const { execution, ...history } = state;
  await store.save(key, history);
  return true;
}
