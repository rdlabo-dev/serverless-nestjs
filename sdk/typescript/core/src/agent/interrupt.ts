import { encode } from '../utils/json.js';
import { reviewDisplay, validatePreview } from '../tools/preview.js';
import { previewMatches } from './preview.js';
import { completedAction, unknownAction, unexecutedAction } from '../tools/receipt.js';
import { checkpointPolicy, matchesCheckpoint, matchesTokenScope } from '../conversation/checkpoint.js';
import { restore, snapshot, type Conversation } from '../context/conversation.js';
import {
  pendingApproval,
  recovery,
  type ExecutionCheckpoint,
  type ThreadState,
  type Receipt,
} from '../conversation/thread-state.js';
import type { StateStore, StateKey } from '../conversation/thread-store.js';
import { approvalPolicy } from '../usage/policy.js';
import type { Observation } from '../conversation/observation.js';
import {
  delegatedActions,
  reconcilers,
  resolveWrite,
  resumable,
  RenewApproval,
  type Pause,
} from '../tools/confirmation.js';
import type { ExecutionMode, InterruptDecision } from '../types/approval.js';
import type { Runtime } from '../types/runtime.js';
import type { TurnAccounting } from '../types/result.js';
import { AccessRevoked } from './authorization.js';
import { finishTurn } from './turn.js';

export function decision(input: InterruptDecision): InterruptDecision {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Reflect.ownKeys(input).length !== 2 ||
    !Object.hasOwn(input, 'approved') ||
    !Object.hasOwn(input, 'interruptId')
  )
    throw new TypeError('Expected only interruptId and approved');
  const { interruptId, approved } = input;
  if (typeof interruptId !== 'string' || !interruptId.trim() || typeof approved !== 'boolean')
    throw new TypeError('Invalid interrupt decision');
  return { interruptId, approved };
}

function append(count: number, state: Conversation | undefined, message: string, reply: string) {
  const history = restore(state) ?? { messages: [], observations: [] };
  const messages = [...history.messages, message, reply];
  return snapshot({ ...history, messages }, count, state?.checkpoint);
}

export type ExecutionServices = NonNullable<ReturnType<typeof executionFor>>;
export const executionKeys = {
  version: true,
  ttlMs: true,
  interrupts: true,
  checkpoints: true,
  requireApproval: true,
  reviewPreview: true,
} satisfies Record<keyof ExecutionMode, true>;

export function executionFor(
  settings: ExecutionMode | undefined,
  { catalog, names, recentCount }: Runtime,
  store?: StateStore,
  budget?: unknown,
) {
  if (settings === undefined) return;
  if (!settings || typeof settings !== 'object' || typeof store?.withLock !== 'function')
    throw new TypeError('Durable execution requires a durable conversation store with withLock');
  for (const key of Object.keys(settings)) {
    if (!Object.hasOwn(executionKeys, key)) throw new TypeError('Unknown execution setting: ' + key);
  }
  const {
    version,
    ttlMs = 300000,
    interrupts = catalog.some(tool => resumable.has(tool)),
    checkpoints: enabled = false,
  } = settings;
  const { requireApproval = false, reviewPreview } = settings;
  if (reviewPreview !== undefined && typeof reviewPreview !== 'function')
    throw new TypeError('Expected a preview reviewer');
  if (typeof requireApproval !== 'boolean' || (requireApproval && !interrupts))
    throw new TypeError('requireApproval requires a portable action');
  if (typeof interrupts !== 'boolean' || typeof enabled !== 'boolean' || !(interrupts || enabled))
    throw new TypeError('Enable checkpoints for a read-only thread');
  if (
    typeof version !== 'string' ||
    !version.trim() ||
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < 1 ||
    !Number.isSafeInteger(Date.now() + ttlMs)
  )
    throw new TypeError('Expected execution.version and a positive ttlMs');
  // A command cannot cross from a delegated action to a local namesake, even on a rolling deploy.
  const delegated = (name: string) => catalog.some(tool => tool.name === name && delegatedActions.has(tool));
  const matches = (command: { version: string; name: string; delegated?: true }) =>
    command.version === version && !!command.delegated === delegated(command.name);
  function displayPreview(name: string, { changes, warnings }: import('../tools/preview.js').ToolPreview) {
    const title = catalog.find(tool => tool.name === name)?.title;
    return {
      ...(title && { title }),
      ...(Object.keys(changes).length && { changes }),
      ...(warnings && { warnings }),
    };
  }
  const handlers = new Map<string, NonNullable<ReturnType<typeof resumable.get>>>();
  for (const operation of catalog) {
    const handler = resumable.get(operation);
    if (handler) handlers.set(operation.name, handler);
  }
  const policy = interrupts && !enabled ? approvalPolicy(budget) : undefined;
  // Dispatch scopes are application strings and can equal a serialized token account.
  // A checkpoint already owns the token scope when present.
  const matchesBudget = (command: { budgetScope?: string; tokenScope?: string }, tokenScope?: string) =>
    command.budgetScope === policy?.scope && matchesTokenScope(command.tokenScope, tokenScope);
  const checkpoints = enabled ? checkpointPolicy(catalog, names, version, ttlMs) : undefined;
  if (!names.length) throw new TypeError('Durable execution requires tools');
  if (!handlers.size && interrupts) throw new TypeError('Interrupts require a portable action');
  // A completed checkpoint survives loss of the final history save. Recovery
  // acknowledges the write without reloading private results or running a model.
  const finishWrite = (key: StateKey, state: ThreadState, message: string, text: string) =>
    store.save(key, {
      ...append(recentCount, state, message, text),
      interrupt: state.interrupt,
    });
  return {
    checkpoints,
    interrupts,
    requireApproval,
    reviewPreview,
    finishWrite,
    async reconcile(
      id: string,
      key: StateKey,
      state: ThreadState,
      input: InterruptDecision | { runId: string },
      allowed: readonly string[] | undefined,
      context: object | undefined,
      observation: Observation,
      signal?: AbortSignal,
      budgetScope?: string,
    ) {
      const conflict = () => finishTurn(id, undefined, { errorCode: 'thread_conflict' });
      const row = state.execution,
        receipt = state.interrupt;
      const pending = receipt?.state === 'claimed' ? receipt : undefined;
      const write = row?.write;
      if (
        'runId' in input
          ? !row || row.runId !== input.runId
          : !pending || pending.interruptId !== input.interruptId || !input.approved
      )
        return conflict();
      if (row && (!matchesCheckpoint(checkpoints, row, budgetScope) || write?.state !== 'claimed')) return conflict();
      if (
        receipt &&
        (!pending ||
          !matches(pending) ||
          !matchesBudget(pending, row ? undefined : budgetScope) ||
          (row && (pending.name !== write?.name || pending.interruptId !== write.key)))
      )
        return conflict();
      const name = write?.name ?? pending?.name;
      const idempotencyKey = write?.key ?? pending?.interruptId;
      if (!name || !idempotencyKey || (allowed && !allowed.includes(name))) return conflict();
      const action = catalog.find(t => t.name === name);
      const reconcile = action && reconcilers.get(action);
      observation.receipt = unknownAction;
      if (!reconcile) return conflict();
      signal?.throwIfAborted();
      const outcome = await reconcile({ idempotencyKey, context, abortSignal: signal });
      const resolution = resolveWrite(outcome);
      if (resolution === 'conflict') return conflict();
      const text =
        resolution === 'completed' ? completedAction : 'Action was not executed. Submit a new request to proceed.';
      observation.receipt = text;
      signal?.throwIfAborted();
      await store.save(key, {
        ...append(recentCount, state, row?.message ?? 'Confirmed.', text),
        ...(pending && {
          interrupt: { interruptId: pending.interruptId, state: resolution },
        }),
      });
      return finishTurn(id, undefined, { text });
    },
    async pause(
      id: string,
      key: StateKey,
      state: ThreadState | undefined,
      message: string,
      pause: Pause,
      accounting: TurnAccounting,
      journal?: import('../conversation/checkpoint.js').Journal,
      tokenScope?: string,
    ) {
      const { nameOfTool: name, input, args, confirmation } = pause;
      if (!handlers.has(name)) throw new TypeError('Unknown interrupt action');
      const interrupt = {
        interruptId: crypto.randomUUID(),
        summary: confirmation.summary,
        expiresAt: Math.min(Date.now() + ttlMs, journal?.row.attachment?.expiresAt ?? Infinity),
      };
      const next: ThreadState = {
        ...(journal
          ? (state ?? snapshot({ messages: [] }, recentCount))
          : append(recentCount, state, message, 'Awaiting confirmation. No action taken.')),
        execution: journal && {
          ...journal.row,
          totalTokens: journal.total(accounting.usage.totalTokens),
          expiresAt: interrupt.expiresAt,
        },
        interrupt: {
          ...interrupt,
          state: 'pending',
          version,
          ...(delegated(name) && { delegated: true }),
          ...(policy && { budgetScope: policy.scope }),
          ...(!journal && tokenScope !== undefined && { tokenScope }),
          previewVersion: 1,
          resourceVersion: encode(confirmation),
          name,
          input,
          args,
        },
      };
      if (interrupt.expiresAt <= Date.now()) return finishTurn(id, accounting, { errorCode: 'thread_conflict' });
      await store.save(key, next);
      return finishTurn(id, accounting, {
        interrupt: { ...interrupt, ...displayPreview(name, confirmation) },
      });
    },
    async resume(
      id: string,
      key: StateKey,
      state: ThreadState,
      answer: InterruptDecision,
      allowed: readonly string[] | undefined,
      context: object | undefined,
      signal: AbortSignal | undefined,
      observation: Observation,
      restoreMedia: (row: ExecutionCheckpoint) => Promise<boolean>,
      budgetScope?: string,
    ) {
      const command = state.interrupt;
      const { interruptId, approved } = answer;
      function fail(
        errorCode:
          'budget_exceeded' | 'invalid_request' | 'forbidden' | 'thread_conflict' | 'internal_error' | 'cancelled',
      ) {
        return finishTurn(
          id,
          { usage: { totalTokens: 0, cost: 0, calls: [] }, trace: observation.trace() },
          { errorCode },
        );
      }
      if (!command || command.interruptId !== interruptId) return fail('invalid_request');
      const done = (text: string) =>
        finishTurn(id, { usage: { totalTokens: 0, cost: 0, calls: [] }, trace: observation.trace() }, { text });
      const declined = 'Action declined. No action taken.';
      if (recovery(command.state) === 'acknowledge' && approved) return done(completedAction);
      if (command.state === 'declined' && !approved) return done(declined);
      if (!pendingApproval(command)) return fail('thread_conflict');
      if (approved && !matchesBudget(command, state.execution ? undefined : budgetScope))
        return fail('thread_conflict');
      observation.admitTool = policy && (name => policy.admit(name));
      let resolved = false;
      const save = async (status: Receipt['state'], text?: string) => {
        const row = state.execution;
        const continuing = row && (status === 'claimed' || status === 'completed');
        const next: ThreadState = {
          ...(text && !continuing
            ? append(recentCount, state, row?.message ?? (approved ? 'Confirmed.' : 'Declined.'), text)
            : state),
          execution: continuing
            ? {
                ...row,
                write: {
                  name: command.name,
                  key: interruptId,
                  state: status === 'claimed' ? 'claimed' : 'completed',
                },
              }
            : undefined,
          interrupt:
            status === 'claimed'
              ? {
                  interruptId,
                  state: status,
                  name: command.name,
                  version,
                  ...(command.delegated && { delegated: true }),
                  ...(command.budgetScope !== undefined && { budgetScope: command.budgetScope }),
                  ...(command.tokenScope !== undefined && { tokenScope: command.tokenScope }),
                }
              : { interruptId, state: status },
        };
        await store.save(key, next);
        if (!resolved && status !== 'completed') {
          resolved = true;
          observation.notify({
            type: 'interrupt.resolved',
            runId: observation.runId,
            resolution: status === 'claimed' ? 'approved' : status,
          });
        }
        return next;
      };
      if (!Number.isSafeInteger(command.expiresAt) || command.expiresAt <= Date.now()) {
        await save('expired');
        return fail('thread_conflict');
      }
      if (!approved) {
        await save('declined', declined);
        return done(declined);
      }
      if (state.execution && (!matchesCheckpoint(checkpoints, state.execution, budgetScope) || state.execution.write))
        return fail('thread_conflict');
      // Earlier approvals stored an opaque revision here. Detect those
      // before admission so the original worker can still resume the turn.
      let preview;
      try {
        preview = validatePreview(JSON.parse(command.resourceVersion));
      } catch {
        if (command.previewVersion === undefined) return fail('thread_conflict');
        await save('invalidated');
        return fail('forbidden');
      }
      const handler = handlers.get(command.name);
      if (!handler || !matches(command) || (allowed && !allowed.includes(command.name))) {
        await save('invalidated');
        return fail('forbidden');
      }
      if (state.execution && !(await restoreMedia(state.execution))) return fail('thread_conflict');
      signal?.throwIfAborted();
      // Persist the claim before crossing the external write boundary. Never replay
      // an indeterminate result, even if the worker dies before saving the receipt.
      try {
        const text = await observation.dispatch({ name: command.name, args: undefined }, signal, async () => {
          observation.receipt = unexecutedAction;
          const accepted = await handler(
            { ...command, preview },
            { context, toolCallId: crypto.randomUUID(), abortSignal: signal },
            async () => {
              if (Date.now() >= command.expiresAt) throw new Expired();
              await save('claimed');
              if (observation.reauthorize) await observation.reauthorize();
              if (Date.now() >= command.expiresAt) throw new Expired();
            },
            () => {
              observation.receipt = unknownAction;
            },
            previewMatches,
          );
          return accepted || undefined;
        });
        if (observation.budgetStopped) return fail('budget_exceeded');
        if (!text) {
          await save('invalidated');
          return fail(signal?.aborted ? 'cancelled' : 'forbidden');
        }
        observation.receipt = completedAction;
        const next = await save('completed', text);
        if (next.execution) await finishWrite(key, next, next.execution.message, text);
        return signal?.aborted ? fail('cancelled') : done(text);
      } catch (error) {
        if (error instanceof RenewApproval) {
          try {
            signal?.throwIfAborted();
            if (observation.reauthorize) await observation.reauthorize();
            if (Date.now() >= command.expiresAt || !(await reviewDisplay(error.preview, observation.reviewPreview)))
              throw new AccessRevoked();
            if (observation.reauthorize) await observation.reauthorize();
            signal?.throwIfAborted();
            if (Date.now() >= command.expiresAt) throw new Expired();
          } catch {
            await save('invalidated');
            return fail(signal?.aborted ? 'cancelled' : 'forbidden');
          }
          const interrupt = {
            interruptId: crypto.randomUUID(),
            summary: error.preview.summary,
            expiresAt: command.expiresAt,
          };
          await store.save(key, {
            ...state,
            interrupt: {
              ...command,
              ...interrupt,
              previewVersion: 1,
              resourceVersion: encode(error.preview),
            },
          });
          return finishTurn(
            id,
            { usage: { totalTokens: 0, cost: 0, calls: [] }, trace: observation.trace() },
            { interrupt: { ...interrupt, ...displayPreview(command.name, error.preview) } },
          );
        }
        if (error instanceof AccessRevoked) {
          await save('invalidated');
          return fail('forbidden');
        }
        if (error instanceof Expired) {
          await save('expired');
          return fail('thread_conflict');
        }
        return fail(signal?.aborted ? 'cancelled' : 'internal_error');
      }
    },
  };
}
class Expired extends Error {}
