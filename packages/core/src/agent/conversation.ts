import type { z } from 'zod';
import { Pause, type InterruptDecision } from '../tools/confirmation.js';
import { decision, type Interrupts } from './interrupt.js';
import type { InvocationLimits } from '../usage/invocation.js';
import { observeRun } from '../conversation/run.js';
import type { Observation } from '../conversation/observation.js';
import type { Observer } from '../conversation/event-types.js';
import { bindIdentity, type AgentAuth } from './authorization.js';
import type { Conversation } from '../context/conversation.js';
import { blocksNewRun, memoryThreadStore, serialize, threadKey } from '../conversation/thread-store.js';
import { streamTurn, type RunEvent } from '../conversation/events.js';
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
  resume(
    input: InterruptDecision,
    ...args: Args<C, Omit<ThreadRunOptions<C, Name>, 'output' | 'budget'>>
  ): Promise<Turn>;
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
type ProtectedRun = Pick<ExecutionOptions, 'budget' | 'signal' | 'auth' | 'limits' | 'output'> & {
  scope?: never;
  context?: never;
  allowedTools?: never;
  permissions?: never;
};
type Owner<P> = Omit<ThreadOptions, 'principal' | 'scope'> & { principal: P; scope?: never };
export interface AuthenticatedThread extends Runner<object, ProtectedRun & { principal?: never; threadId?: never }> {
  readonly id: string;
  resume(input: InterruptDecision, options?: Pick<ExecutionOptions, 'signal' | 'limits'>): Promise<Turn>;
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
    interrupts?: Interrupts;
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
      message: string | InterruptDecision,
      settings: ExecutionOptions,
      emit?: (event: TurnEvent) => void,
    ): Promise<Turn> {
      if (typeof message === 'string' && !message.trim())
        return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      if ('permissions' in settings || (authorize && ('context' in settings || 'allowedTools' in settings)))
        throw new TypeError('The authorization policy owns permissions and context');
      if (options.interrupts && !scope) throw new TypeError('Interrupts require a trusted scope or principal');
      const request = resolve(settings, billingScope);
      const { signal } = request;
      const lock = threadKey(id, scope, request.allowedTools);
      let result: ConversationResult | undefined;
      let settled: TurnError | undefined;
      async function execute(observation: Observation): Promise<Turn> {
        signal?.throwIfAborted();
        // Queue identity stays stable. Resolve current membership only once the lock is held.
        const access = await authorize?.(lock);
        signal?.throwIfAborted();
        if (access === null) return finishTurn(id, undefined, { errorCode: 'forbidden' });
        const key = access?.key ?? lock;
        const allowedTools = access?.allowedTools ?? request.allowedTools;
        const state = await store.load(key);
        signal?.throwIfAborted();
        if (!fresh && !state) return finishTurn(id, undefined, { errorCode: 'thread_not_found' });
        if (fresh && state) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        if (typeof message !== 'string') {
          if (!options.interrupts || !state) return finishTurn(id, undefined, { errorCode: 'invalid_request' });
          return options.interrupts.resume(
            id,
            key,
            state,
            message,
            allowedTools,
            access?.context ?? request.context,
            signal,
            observation,
          );
        }
        if (blocksNewRun(state)) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        try {
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            context: access?.context ?? request.context,
            observation,
            allowedTools: allowedTools === runtime.names ? undefined : allowedTools,
          });
        } catch (error) {
          if (error instanceof TurnError && error.cause instanceof Pause) {
            settled = error;
            signal?.throwIfAborted();
            if (!options.interrupts) return finishTurn(id, error, { errorCode: 'forbidden' });
            const paused = await options.interrupts.pause(id, key, state, message, error.cause, error);
            fresh = false;
            return paused;
          }
          throw error;
        }
        signal?.throwIfAborted();
        if (result.errorCode)
          return finishTurn(id, result, { errorCode: result.errorCode, maxStepsReached: result.maxStepsReached });
        const structured = request.output?.result(result.reply);
        if (request.output && !structured) return finishTurn(id, result, { errorCode: 'exhausted' });
        await store.save(key, structuredClone(result.state));
        fresh = false;
        return finishTurn(id, result, { text: result.reply, structured });
      }
      return observeRun(
        options.onEvent,
        signal,
        async (observation) => {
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
    }
    return submit;
  }

  function thread(id: string, fresh: boolean, options: ThreadOptions) {
    checkPlacement(options, 'thread');
    const submit = open(id, fresh, options);
    async function run(message: string, settings: ThreadRunOptions = {}, emit?: (event: TurnEvent) => void) {
      if ('threadId' in settings || 'scope' in settings || 'principal' in settings)
        throw new TypeError('A thread already owns its ID and scope');
      if (typeof message !== 'string') return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      return submit(message, settings, emit);
    }
    return {
      id,
      resume(input: InterruptDecision, settings: ThreadRunOptions = {}) {
        if (
          'threadId' in settings ||
          'scope' in settings ||
          'principal' in settings ||
          'output' in settings ||
          'budget' in settings
        )
          throw new TypeError('Invalid resume options');
        return submit(decision(input), settings);
      },
      run: (message: string, settings?: ThreadRunOptions) => run(message, settings),
      runStreamed: (message: string, settings?: ThreadRunOptions) =>
        streamTurn<Turn>((emit) => run(message, settings, emit)),
    };
  }

  // Read options directly: class accessors and non-enumerable permission fields are valid too.
  async function run(message: string, settings: RunOptions = {}, emit?: (event: TurnEvent) => void) {
    const { threadId } = settings;
    const submit = open(threadId === undefined ? crypto.randomUUID() : threadId, threadId === undefined, settings);
    if (typeof message !== 'string')
      return finishTurn(threadId ?? crypto.randomUUID(), undefined, { errorCode: 'invalid_request' });
    return submit(message, settings, emit);
  }
  return {
    startThread: (options: ThreadOptions = {}) => thread(crypto.randomUUID(), true, options),
    resumeThread: (id: string, options: ThreadOptions = {}) => thread(id, false, options),
    run: (message: string, settings?: RunOptions) => run(message, settings),
    runStreamed: (message: string, settings?: RunOptions) => streamTurn<Turn>((emit) => run(message, settings, emit)),
  };
}
