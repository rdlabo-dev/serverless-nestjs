import { bindIdentity, type AgentAuth } from './authorization.js';
import type { Conversation } from '../context/conversation.js';
import {
  memoryThreadStore,
  serialize,
  streamTurn,
  threadKey,
  type RunEvent,
  type ThreadProgress,
} from '../conversation/thread.js';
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

export type TurnEvent = RunEvent<Turn>;
export interface StreamedTurn {
  events: AsyncIterable<TurnEvent>;
  result: Promise<Turn>;
}
type Args<C, O> = object extends C ? [options?: O] : [options: O];
interface Runner<C, O> {
  /** Execute one turn. Inspect finishReason before using output. */
  run(message: string, ...args: Args<C, O>): Promise<Turn>;
  /** Observe progress and await the same Turn as run(). */
  runStreamed(message: string, ...args: Args<C, O>): StreamedTurn;
}
export interface Thread<C extends object = object, Name extends string = string> extends Runner<
  C,
  ThreadRunOptions<C, Name>
> {
  readonly id: string;
}
export interface Agent<C extends object = object, Name extends string = string> extends Runner<C, RunOptions<C, Name>> {
  startThread(options?: ThreadOptions): Thread<C, Name>;
  resumeThread(threadId: string, options?: ThreadOptions): Thread<C, Name>;
}
type ProtectedRun = Pick<ExecutionOptions, 'budget' | 'signal'> & {
  scope?: never;
  context?: never;
  allowedTools?: never;
  permissions?: never;
};
type Owner<P> = { principal: P; scope?: never; allowedTools?: never; context?: never };
export interface AuthenticatedThread extends Runner<object, ProtectedRun & { principal?: never; threadId?: never }> {
  readonly id: string;
}
export interface AuthenticatedAgent<P> extends Runner<
  { principal: P },
  ProtectedRun & Owner<P> & { threadId?: string }
> {
  startThread(options: Owner<P>): AuthenticatedThread;
  resumeThread(threadId: string, options: Owner<P>): AuthenticatedThread;
}

export interface ThreadExecution extends ResolvedRequest {
  emit?: (event: ThreadProgress) => void;
}
export interface Runtime {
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
    storage?: AssistantStorage;
    budget?: unknown;
    auth?: AgentAuth<unknown, object>;
    select: (permissions: readonly string[]) => string[];
  },
): Agent {
  const store = options.storage?.conversations ?? memoryThreadStore();
  const resolve = requestScope(options, runtime.names);

  function open(id: string, fresh: boolean, identity: { scope?: readonly string[]; principal?: unknown }) {
    const { scope, billingScope, authorize } = bindIdentity(identity, options.auth, options.select);
    threadKey(id, scope);
    async function submit(
      message: string,
      settings: ExecutionOptions,
      emit?: (event: TurnEvent) => void,
    ): Promise<Turn> {
      if (typeof message !== 'string' || !message.trim())
        return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      if ('permissions' in settings || (authorize && ('context' in settings || 'allowedTools' in settings)))
        throw new TypeError('The authorization policy owns permissions and context');
      const request = resolve(settings, billingScope);
      const { signal } = request;
      const lock = threadKey(id, scope, request.allowedTools);
      let result: ConversationResult | undefined;
      emit?.({ type: 'turn.started', threadId: id });
      try {
        return await serialize(store, lock, async () => {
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
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            context: access?.context ?? request.context,
            emit,
            allowedTools: allowedTools === runtime.names ? undefined : allowedTools,
          });
          signal?.throwIfAborted();
          if (result.errorCode)
            return finishTurn(id, result, { errorCode: result.errorCode, maxStepsReached: result.maxStepsReached });
          await store.save(key, structuredClone(result.state));
          fresh = false;
          return finishTurn(id, result, { text: result.reply });
        });
      } catch (error) {
        if (error instanceof BudgetDenied) {
          const code =
            responseFailure(error.response)?.errorCode ??
            (error.response.status === 429 ? 'budget_exceeded' : 'forbidden');
          return finishTurn(id, undefined, { errorCode: code, denial: error.response });
        }
        if (error instanceof InvalidAdmission || (error instanceof TurnError && error.cause instanceof InvalidGrant))
          throw error;
        return finishTurn(id, result ?? (error instanceof TurnError ? error : undefined), {
          errorCode: signal?.aborted ? 'cancelled' : 'internal_error',
        });
      }
    }
    return submit;
  }

  function thread(id: string, fresh: boolean, options: ThreadOptions): Thread {
    checkPlacement(options, 'thread');
    const submit = open(id, fresh, options);
    async function run(message: string, settings: ThreadRunOptions = {}, emit?: (event: TurnEvent) => void) {
      if ('threadId' in settings || 'scope' in settings || 'principal' in settings)
        throw new TypeError('A thread already owns its ID and scope');
      return submit(message, settings, emit);
    }
    return {
      id,
      run: (message, settings) => run(message, settings),
      runStreamed: (message, settings) => streamTurn<Turn>((emit) => run(message, settings, emit)),
    };
  }

  // Read options directly: class accessors and non-enumerable permission fields are valid too.
  async function run(message: string, settings: RunOptions = {}, emit?: (event: TurnEvent) => void) {
    const { threadId } = settings;
    const submit = open(threadId === undefined ? crypto.randomUUID() : threadId, threadId === undefined, settings);
    return submit(message, settings, emit);
  }
  return {
    startThread: (options = {}) => thread(crypto.randomUUID(), true, options),
    resumeThread: (id, options = {}) => thread(id, false, options),
    run: (message, settings) => run(message, settings),
    runStreamed: (message, settings) => streamTurn<Turn>((emit) => run(message, settings, emit)),
  };
}
