import { Journal } from '../conversation/checkpoint.js';
import type { z } from 'zod';
import { Pause, type InterruptDecision } from '../tools/confirmation.js';
import { decision, type ExecutionServices } from './interrupt.js';
import type { InvocationLimits } from '../usage/invocation.js';
import { observeRun } from '../conversation/run.js';
import type { Observation } from '../conversation/observation.js';
import type { Observer } from '../conversation/event-types.js';
import { bindIdentity, type AgentAuth } from './authorization.js';
import type { Conversation } from '../context/conversation.js';
import { blocksNewRun, memoryThreadStore, serialize, threadKey } from '../conversation/thread-store.js';
import type { RunEvent } from '../conversation/events.js';
import { Control, controlled } from '../conversation/control.js';
import type { AssistantStorage } from '../conversation/store.js';
import { BudgetDenied, type ConversationResult } from '../transport/http.js';
import { responseFailure } from '../transport/errors.js';
import {
  checkPlacement,
  requestScope,
  type ResolvedRequest,
  type ExecutionOptions,
  type RunOptions,
  type ThreadOptions,
  type ThreadRunOptions,
} from './request.js';
import { finishTurn, type Turn } from './turn.js';
import { TurnError } from '../usage/settlement.js';
import { InvalidGrant } from '../usage/accounting.js';
import { InvalidAdmission } from '../usage/limits.js';

export type TurnEvent<T = never> = RunEvent<Turn<T>>;
export interface StreamedTurn<T = never> {
  steer(message: string): boolean;
  cancel(): boolean;
  events: AsyncIterable<TurnEvent<T>>;
  result: Promise<Turn<T>>;
}
type Args<C, O> = object extends C ? [options?: O] : [options: O];
interface Runner<C, O> {
  run<S extends z.ZodType>(message: string, options: O & { output: S }): Promise<Turn<z.output<S>>>;
  runStreamed<S extends z.ZodType>(message: string, options: O & { output: S }): StreamedTurn<z.output<S>>;
  /** Execute one turn. Inspect finishReason before using text. */
  run(message: string, ...args: Args<C, O>): Promise<Turn>;
  /** Observe progress and await the same Turn as run(). */
  runStreamed(message: string, ...args: Args<C, O>): StreamedTurn;
}
export interface Thread<C extends object = object, Name extends string = string> extends Runner<
  C,
  ThreadRunOptions<C, Name>
> {
  readonly id: string;
  discard(
    runId: string,
    options?: Pick<ThreadRunOptions<C, Name>, 'allowedTools' | 'budget' | 'signal'>,
  ): Promise<boolean>;
  recover(runId: string, ...args: Args<C, Omit<ThreadRunOptions<C, Name>, 'output'>>): Promise<Turn>;
  resume(input: InterruptDecision, ...args: Args<C, Omit<ThreadRunOptions<C, Name>, 'output'>>): Promise<Turn>;
}
export interface Agent<C extends object = object, Name extends string = string> extends Runner<C, RunOptions<C, Name>> {
  startThread(options?: ThreadOptions): Thread<C, Name>;
  resumeThread(threadId: string, options?: ThreadOptions): Thread<C, Name>;
}
type Scoped = { scope: readonly [string, ...string[]] };
/** A resumable operation must be bound to an owner on its first request. */
export interface ScopedAgent<C extends object, Name extends string> extends Runner<
  C & Scoped,
  RunOptions<C, Name> & Scoped
> {
  startThread(options: ThreadOptions & Scoped): Thread<C, Name>;
  resumeThread(id: string, options: ThreadOptions & Scoped): Thread<C, Name>;
}
type ProtectedRun = Pick<ExecutionOptions, 'budget' | 'signal' | 'auth' | 'limits' | 'ephemeral' | 'output'> & {
  scope?: never;
  context?: never;
  allowedTools?: never;
  permissions?: never;
};
type Owner<P> = Omit<ThreadOptions, 'principal' | 'scope'> & { principal: P; scope?: never };
export interface AuthenticatedThread extends Runner<object, ProtectedRun & { principal?: never; threadId?: never }> {
  readonly id: string;
  discard(runId: string, options?: Pick<ExecutionOptions, 'budget' | 'signal'>): Promise<boolean>;
  recover(runId: string, options?: Pick<ExecutionOptions, 'signal' | 'limits' | 'budget' | 'ephemeral'>): Promise<Turn>;
  resume(
    input: InterruptDecision,
    options?: Pick<ExecutionOptions, 'signal' | 'limits' | 'budget' | 'ephemeral'>,
  ): Promise<Turn>;
}
export type AuthenticatedRunOptions<P> = ProtectedRun & { principal: P; threadId?: string };
export interface AuthenticatedAgent<P> extends Runner<{ principal: P }, AuthenticatedRunOptions<P>> {
  startThread(options: Owner<P>): AuthenticatedThread;
  resumeThread(threadId: string, options: Owner<P>): AuthenticatedThread;
}

export interface ThreadExecution extends ResolvedRequest {
  observation?: Observation;
}
export interface Runtime {
  supportsMaxOutputTokens?: boolean;
  catalog: readonly { name: string }[];
  names: readonly string[];
  run(
    message: string,
    state?: Conversation,
    signal?: AbortSignal,
    execution?: ThreadExecution,
  ): Promise<ConversationResult>;
}

export function bindAgent(
  runtime: Runtime,
  options: {
    onEvent?: Observer;
    limits?: InvocationLimits;
    execution?: ExecutionServices;
    storage?: AssistantStorage;
    budget?: unknown;
    auth?: AgentAuth<unknown, object>;
    select: (permissions: readonly string[]) => string[];
  },
) {
  const store = options.storage?.conversations ?? memoryThreadStore();
  const resolve = requestScope(options, runtime.names);

  function open(id: string, fresh: boolean, identity: { scope?: readonly string[]; principal?: unknown }) {
    const { scope, billingScope, authorize } = bindIdentity(identity, options.auth, options.select);
    threadKey(id, scope);
    async function submit(
      message: string | InterruptDecision | { runId: string },
      settings: ExecutionOptions,
      emit?: (event: TurnEvent) => void,
      control?: Control,
    ): Promise<Turn> {
      if (typeof message === 'string' && !message.trim())
        return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      if ('permissions' in settings || (authorize && ('context' in settings || 'allowedTools' in settings)))
        throw new TypeError('The authorization policy owns permissions and context');
      if (options.execution && !scope) throw new TypeError('Durable execution requires a trusted scope or principal');
      const request = resolve(settings, billingScope);
      if (
        request.limits?.maxOutputTokens !== undefined &&
        runtime.supportsMaxOutputTokens === false &&
        (typeof message === 'string' || options.execution?.checkpoints)
      )
        throw new InvalidAdmission('This provider does not support maxOutputTokens');
      if (control) request.signal = control.bind(request.signal);
      const { signal } = request;
      const lock = threadKey(id, scope, request.allowedTools);
      let result: ConversationResult | undefined;
      let settled: TurnError | undefined;
      let originalId = typeof message !== 'string' && 'runId' in message ? message.runId : undefined;
      async function execute(observation: Observation): Promise<Turn> {
        signal?.throwIfAborted();
        // Queue identity stays stable. Resolve current membership only once the lock is held.
        const access = await authorize?.(lock);
        signal?.throwIfAborted();
        if (access === null) return finishTurn(id, undefined, { errorCode: 'forbidden' });
        const key = access?.key ?? lock;
        const allowedTools = access?.allowedTools ?? request.allowedTools;
        let state = await store.load(key);
        signal?.throwIfAborted();
        if (!fresh && !state) return finishTurn(id, undefined, { errorCode: 'thread_not_found' });
        if (fresh && state) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        observation.control = control;
        observation.ephemeral = request.ephemeral;
        observation.maxParallelReads = request.limits?.maxParallelReads;
        const policy = options.execution?.checkpoints;
        if (
          typeof message !== 'string' &&
          state?.execution &&
          'interruptId' in message &&
          state.interrupt?.interruptId === message.interruptId
        )
          originalId = state.execution.runId;
        if (typeof message !== 'string' && 'interruptId' in message && !options.execution?.interrupts)
          return finishTurn(id, undefined, { errorCode: 'invalid_request' });
        if (
          typeof message !== 'string' &&
          state &&
          options.execution &&
          (state.interrupt?.state === 'claimed' || state.execution?.write?.state === 'claimed')
        ) {
          return options.execution.reconcile(
            id,
            key,
            state,
            message,
            allowedTools,
            access?.context ?? request.context,
            signal,
            request.budgetScope,
          );
        }
        let restored = false;
        if (typeof message !== 'string' && 'runId' in message) {
          const row = state?.execution;
          if (
            !policy ||
            !row ||
            row.runId !== message.runId ||
            row.version !== policy.version ||
            row.budgetScope !== request.budgetScope ||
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
          if (!options.execution || !state) return finishTurn(id, undefined, { errorCode: 'invalid_request' });
          const resumed = await options.execution.resume(
            id,
            key,
            state,
            message,
            allowedTools,
            access?.context ?? request.context,
            signal,
            observation,
            request.budgetScope,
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
        if (policy) {
          if (request.output) throw new InvalidAdmission('Durable execution requires a text turn');
          observation.journal = Journal.open(
            policy,
            store,
            key,
            restored ? state : state && { ...state, execution: undefined, interrupt: undefined },
            message,
            observation.runId,
            request.budgetScope,
            () => {
              fresh = false;
            },
          );
        }
        if (control && observation.journal) {
          const original = message;
          const journal = observation.journal;
          control.persist = () => journal.redirect(control.question(original), observation.tokens);
        }
        try {
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            context: access?.context ?? request.context,
            observation,
            allowedTools:
              restored && state?.execution?.write ? [] : allowedTools === runtime.names ? undefined : allowedTools,
          });
        } catch (error) {
          if (error instanceof TurnError && error.cause instanceof Pause) {
            settled = error;
            signal?.throwIfAborted();
            if (!options.execution?.interrupts) return finishTurn(id, error, { errorCode: 'forbidden' });
            const paused = await options.execution.pause(
              id,
              key,
              state,
              control?.question(message) ?? message,
              error.cause,
              error,
              observation.journal,
            );
            fresh = false;
            observation.notify({ type: 'interrupt.created', runId: observation.runId });
            return paused;
          }
          throw error;
        }
        signal?.throwIfAborted();
        if (result.errorCode)
          return finishTurn(id, result, { errorCode: result.errorCode, maxStepsReached: result.maxStepsReached });
        const structured = request.output?.result(result.reply);
        if (request.output && !structured) return finishTurn(id, result, { errorCode: 'exhausted' });
        control?.close();
        const committed = structuredClone(control?.commit(result.state, message) ?? result.state);
        await store.save(
          key,
          restored && state?.interrupt?.state === 'completed'
            ? { ...committed, interrupt: state.interrupt }
            : committed,
        );
        fresh = false;
        return finishTurn(id, result, { text: result.reply, structured });
      }
      let segmentId!: string;
      const turn = await observeRun(
        options.onEvent,
        signal,
        async (observation) => {
          segmentId = observation.runId;
          emit?.({ type: 'turn.started', threadId: id, runId: observation.runId });
          try {
            return await serialize(store, lock, () => execute(observation));
          } catch (error) {
            if (error instanceof BudgetDenied) {
              const code =
                responseFailure(error.response)?.errorCode ??
                (error.response.status === 429 ? 'budget_exceeded' : 'forbidden');
              return finishTurn(id, undefined, { errorCode: code, denial: error.response });
            }
            if (
              error instanceof InvalidAdmission ||
              (error instanceof TurnError && error.cause instanceof InvalidGrant)
            )
              throw error;
            return finishTurn(id, result ?? settled ?? (error instanceof TurnError ? error : undefined), {
              errorCode: signal?.aborted ? 'cancelled' : 'internal_error',
            });
          }
        },
        emit,
      );
      turn.runId = originalId ?? segmentId;
      return turn;
    }
    async function discard(runId: string, settings: Pick<ExecutionOptions, 'allowedTools' | 'signal' | 'budget'> = {}) {
      const policy = options.execution?.checkpoints;
      if (!scope || !policy || !runId || typeof runId !== 'string') return false;
      if (
        ['threadId', 'scope', 'principal', 'permissions', 'context', 'ephemeral', 'limits', 'output'].some(
          (key) => key in settings,
        )
      )
        throw new TypeError('Invalid discard options');
      if (authorize && 'allowedTools' in settings) throw new TypeError('The authorization policy owns permissions');
      const { allowedTools, signal, budgetScope } = resolve(settings, billingScope);
      const lock = threadKey(id, scope, allowedTools);
      return serialize(store, lock, async () => {
        signal?.throwIfAborted();
        if (fresh) return false;
        const access = await authorize?.(lock);
        if (access === null) return false;
        const key = access?.key ?? lock;
        const state = await store.load(key);
        const row = state?.execution;
        if (
          !state ||
          !row ||
          row.runId !== runId ||
          row.version !== policy.version ||
          row.budgetScope !== budgetScope ||
          row.write !== undefined ||
          state.interrupt !== undefined ||
          !row.facts.length ||
          !row.facts.every((f) => policy.reads.has(f.name))
        )
          return false;
        signal?.throwIfAborted();
        const { execution, ...history } = state;
        await store.save(key, history);
        return true;
      });
    }
    return { submit, discard };
  }

  function thread(id: string, fresh: boolean, identity: ThreadOptions) {
    checkPlacement(identity, 'thread');
    const { submit, discard } = open(id, fresh, identity);
    async function run(
      message: string,
      settings: ThreadRunOptions = {},
      emit?: (event: TurnEvent) => void,
      control?: Control,
    ) {
      if ('threadId' in settings || 'scope' in settings || 'principal' in settings)
        throw new TypeError('A thread already owns its ID and scope');
      if (typeof message !== 'string') return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      return submit(message, settings, emit, control);
    }
    return {
      id,
      discard,
      recover(runId: string, settings: ThreadRunOptions = {}) {
        if (
          typeof runId !== 'string' ||
          !runId ||
          'threadId' in settings ||
          'scope' in settings ||
          'principal' in settings ||
          'output' in settings
        )
          throw new TypeError('Invalid recovery options');
        return submit({ runId }, settings);
      },
      resume(input: InterruptDecision, settings: ThreadRunOptions = {}) {
        if ('threadId' in settings || 'scope' in settings || 'principal' in settings || 'output' in settings)
          throw new TypeError('Invalid resume options');
        return submit(decision(input), settings);
      },
      run: (message: string, settings?: ThreadRunOptions) => run(message, settings),
      runStreamed: (message: string, settings?: ThreadRunOptions) =>
        controlled<Turn>((emit, control) => run(message, settings, emit, control)),
    };
  }

  // Read options directly: class accessors and non-enumerable permission fields are valid too.
  async function run(message: string, settings: RunOptions = {}, emit?: (event: TurnEvent) => void, control?: Control) {
    const { threadId } = settings;
    const { submit } = open(threadId === undefined ? crypto.randomUUID() : threadId, threadId === undefined, settings);
    if (typeof message !== 'string')
      return finishTurn(threadId ?? crypto.randomUUID(), undefined, { errorCode: 'invalid_request' });
    return submit(message, settings, emit, control);
  }
  return {
    startThread: (options: ThreadOptions = {}) => thread(crypto.randomUUID(), true, options),
    resumeThread: (id: string, options: ThreadOptions = {}) => thread(id, false, options),
    run: (message: string, settings?: RunOptions) => run(message, settings),
    runStreamed: (message: string, settings?: RunOptions) =>
      controlled<Turn>((emit, control) => run(message, settings, emit, control)),
  };
}
