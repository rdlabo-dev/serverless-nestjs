import { Journal, matchesCheckpoint, type Policy } from '../conversation/checkpoint.js';
import {
  blocksNewRun,
  needsReconciliation,
  pendingApproval,
  recovery,
  type ExecutionCheckpoint,
  type ThreadState,
} from '../conversation/thread-state.js';
import type { StateStore } from '../conversation/thread-store.js';
import type { Observation } from '../conversation/observation.js';
import { completedAction } from '../tools/receipt.js';
import type { InterruptDecision } from '../types/approval.js';
import type { ExecutionServices } from './interrupt.js';
import type { AuthorizedThread } from './authorization.js';
import { finishTurn } from './turn.js';
import type { RunResult } from '../types/result.js';

export type RunCommand =
  | ReturnType<typeof import('../utils/input.js').start>
  | { kind: 'resume'; decision: InterruptDecision }
  | { kind: 'recover'; runId: string };
interface ReadyTurn {
  message: string;
  state?: ThreadState;
  restored: boolean;
}

// Only a fresh question or a recovered read can reach model inference.
export async function prepareTurn(
  id: string | null,
  command: RunCommand,
  session: AuthorizedThread,
  store: StateStore,
  execution: ExecutionServices | undefined,
  observation: Observation,
  restoreMedia: (row: ExecutionCheckpoint) => Promise<boolean>,
): Promise<ReadyTurn | RunResult> {
  if (id === null) {
    if (command.kind !== 'start' || execution) throw new TypeError('Durable execution requires a thread');
    return { message: command.input, state: undefined, restored: false };
  }
  const { key, context, activeNames, signal, budgetScope } = session;
  let { state } = session;
  const policy = execution?.checkpoints;
  if (command.kind === 'resume' && !execution?.interrupts)
    return finishTurn(id, undefined, { errorCode: 'invalid_request' });
  if (command.kind !== 'start' && state && execution && needsReconciliation(state)) {
    const target = command.kind === 'resume' ? command.decision : { runId: command.runId };
    return execution.reconcile(id, key, state, target, activeNames, context, observation, signal, budgetScope);
  }
  if (command.kind === 'recover') {
    const row = state?.execution;
    if (
      !execution ||
      !state ||
      !row ||
      row.runId !== command.runId ||
      !matchesCheckpoint(policy, row, budgetScope) ||
      !Number.isSafeInteger(row.expiresAt) ||
      row.expiresAt <= Date.now() ||
      pendingApproval(state.interrupt)
    )
      return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
    if (!(await restoreMedia(row))) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
    if (row.write) {
      if (
        recovery(row.write.state) !== 'acknowledge' ||
        !policy?.writes.has(row.write.name) ||
        (activeNames && !activeNames.includes(row.write.name))
      )
        return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
      observation.receipt = completedAction;
      await execution.finishWrite(key, state, row.message, completedAction);
      return finishTurn(id, undefined, { text: completedAction });
    }
    return { message: row.message, state, restored: true };
  }
  if (command.kind === 'resume') {
    if (!execution || !state) return finishTurn(id, undefined, { errorCode: 'invalid_request' });
    return execution.resume(
      id,
      key,
      state,
      command.decision,
      activeNames,
      context,
      signal,
      observation,
      restoreMedia,
      budgetScope,
    );
  }
  if (blocksNewRun(state)) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
  if (execution?.interrupts && !state?.execution) {
    const status = state?.interrupt?.state;
    if (status === 'completed' || status === 'declined') observation.previousApproval = status;
  }
  if (state && pendingApproval(state.interrupt)) {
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

  return { message: command.input, state, restored: false };
}

// The authorized thread owns both checkpoint transitions under the same lock.
export function openCheckpoint(
  policy: Policy,
  store: StateStore,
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

export async function discardCheckpoint(policy: Policy, store: StateStore, session: AuthorizedThread, runId: string) {
  const { state, key, budgetScope, signal } = session;
  const row = state?.execution;
  if (
    !state ||
    !row ||
    row.runId !== runId ||
    !matchesCheckpoint(policy, row, budgetScope) ||
    row.write !== undefined ||
    state.interrupt !== undefined ||
    !row.facts.length ||
    !row.facts.every(f => policy.reads.has(f.name))
  )
    return false;
  signal?.throwIfAborted();
  const { execution, ...history } = state;
  await store.save(key, history);
  return true;
}
