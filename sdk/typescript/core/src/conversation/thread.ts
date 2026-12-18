import type { Observer, StreamEvent, StreamSignal } from '../types/events.js';
import { publicUsage } from '../agent/turn.js';
import type { TurnAccounting, Usage } from '../types/result.js';
import { operationReceipt } from '../tools/receipt.js';
import { observeRun } from './run.js';
import type { Observation } from './observation.js';
import { agentError, type AgentErrorCode } from '../transport/errors.js';
import type { Conversation } from '../context/conversation.js';
import { StructuredThreadError } from './thread-error.js';
export { StructuredThreadError } from './thread-error.js';
import { BudgetDenied, requestMessage, replyResponse } from '../transport/http.js';
import { checkPlanLimits, type NoRunLimits } from '../usage/invocation.js';

import { blocksNewRun } from './thread-state.js';
import {
  enqueue,
  withThreadLock,
  memoryThreadStore,
  stateStore,
  serialize,
  threadKey,
  historyKey,
  type ThreadStore,
} from './thread-store.js';
import { streamTurn } from './stream.js';

interface StructuredOptions extends NoRunLimits {
  auth?: never;
  principal?: never;
  permissions?: never;
  allowedTools?: never;
  budget?: never;
  context?: never;
  threadId?: never;
}

function checkOptions(options: StructuredOptions | RunOptions, run: boolean) {
  checkPlanLimits(options);
  const unsupported = [
    'auth',
    'principal',
    'permissions',
    'allowedTools',
    'budget',
    ...(!run ? ['context'] : []),
    'threadId',
    ...(run ? ['scope', 'id'] : ['signal']),
  ];
  for (const key of unsupported)
    if (key in options) throw new TypeError('Unsupported structured thread option: ' + key);
}

export interface StructuredThreadOptions extends StructuredOptions {
  signal?: never;
  /** Stable, ordered partition from the authenticated session, e.g. [tenantId, userId]. */
  scope: readonly string[];
  /** Omit to start a chat. Unknown or foreign IDs fail on first use. */
  id?: string;
}

export interface ThreadAccess<Reply> {
  /** Start or resume within a trusted scope. Never accept scope from the message body. */
  thread(options: StructuredThreadOptions): StructuredThread<Reply>;
  /** Start a conversation in a store already isolated by the host. */
  startThread(): StructuredThread<Reply>;
  /** Resume in a host-isolated store. Use thread({scope,id}) for scoped conversations. */
  resumeThread(id: string): StructuredThread<Reply>;
}

export interface StructuredTurn<Reply> extends TurnAccounting<Usage> {
  /** The thread this turn belongs to. */
  threadId: string;
  /** The accepted reply for the turn. */
  reply: Reply;
  /** Display text for the reply — plain text or a safe status. */
  text: string;
}

export type StructuredTurnEvent<Reply> = StreamEvent<StructuredTurn<Reply>>;

type RunOptions = Omit<StructuredOptions, 'context'> & {
  context?: object;
  signal?: AbortSignal;
  scope?: never;
  id?: never;
};
export interface StructuredThread<Reply> {
  /** Public conversation ID. Reuse the original scope when resuming. */
  readonly id: string;
  /** Send one message and await the completed turn. */
  run(message: string, options?: RunOptions): Promise<StructuredTurn<Reply>>;
  /** Send one message and stream stage/tool events alongside the result. */
  runStreamed(
    message: string,
    options?: RunOptions,
  ): {
    events: AsyncIterable<StructuredTurnEvent<Reply>>;
    result: Promise<StructuredTurn<Reply>>;
  };
  /** Serve a `POST {message}` request for this thread as JSON. Use `runStreamed` for events. */
  handle(request: Request, options?: Pick<RunOptions, 'context'>): Promise<Response>;
}

// A successful typed operation need not have display text. Keep the result
// with the caller and only a safe status in model-visible history.
export function threadText(reply: object | string): string {
  if (typeof reply === 'string') return reply;
  if ('message' in reply && typeof reply.message === 'string' && reply.message.trim()) return reply.message;
  return operationReceipt(reply) ?? 'Structured reply returned.';
}

type Execute<R> = (
  message: string,
  state: Conversation | undefined,
  signal?: AbortSignal,
  observation?: Observation,
  context?: object,
  activeNames?: readonly string[],
) => Promise<{
  result: { reply: R | Response; errorCode?: AgentErrorCode } & TurnAccounting;
  next?: Conversation;
}>;
export function threadMethods<R extends object | string>(
  repository: ThreadStore | undefined,
  fixed: boolean,
  execute: Execute<R>,
  onEvent: Observer | undefined,
  select: (context?: object) => readonly string[],
) {
  function open(id: string, fresh: boolean, scope?: readonly string[]): StructuredThread<R> {
    if (fixed)
      throw new TypeError('Threads own conversation history. Use threads instead of a fixed memory or dialogue.');
    const key = threadKey(id, scope);
    const store = stateStore((repository ??= memoryThreadStore()));
    async function turn(
      message: string,
      observation: Observation,
      signal?: AbortSignal,
      emit?: (event: StreamSignal) => void,
      context?: object,
    ): Promise<StructuredTurn<R>> {
      signal?.throwIfAborted();
      if (typeof message !== 'string' || !message.trim()) throw new TypeError('Expected a nonempty message');
      const activeNames = select(context);
      const history = historyKey(key, activeNames);
      const state = await store.load(history);
      signal?.throwIfAborted();
      if (!fresh && !state) throw new StructuredThreadError(agentError('thread_not_found'));
      if ((fresh && state) || blocksNewRun(state)) throw new StructuredThreadError(agentError('thread_conflict'));
      emit?.(observation.streamStart(id));
      const {
        result: { reply, usage: ledger, budget, trace, errorCode },
        next,
      } = await execute(message, structuredClone(state), signal, observation, context, activeNames);
      signal?.throwIfAborted();
      const usage = publicUsage(ledger);
      if (reply instanceof Response) throw new StructuredThreadError(reply, usage);
      if (errorCode) throw new StructuredThreadError(agentError(errorCode), usage);
      if (!next)
        throw new StructuredThreadError(agentError(usage.budgetStopped ? 'budget_exceeded' : 'exhausted'), usage);
      const text = threadText(reply);
      await store.save(history, structuredClone(next));
      fresh = false;
      return { threadId: id, reply, text, usage, trace, ...(budget && { budget }) };
    }
    return {
      id,
      run(message, options = {}) {
        checkOptions(options, true);
        const { signal, context } = options;
        return observeRun(onEvent, signal, obs =>
          serialize(store, key, () => turn(message, obs, signal, undefined, context)),
        );
      },
      runStreamed(message, options = {}) {
        checkOptions(options, true);
        const { signal, context } = options;
        return streamTurn<StructuredTurn<R>>(emit =>
          observeRun(
            onEvent,
            signal,
            obs => serialize(store, key, () => turn(message, obs, signal, emit, context)),
            emit,
          ),
        );
      },
      handle(request, options = {}) {
        checkOptions(options, true);
        const { context } = options;
        return enqueue(
          store,
          key,
          async () => {
            const message = await requestMessage(request);
            if (message instanceof Response) return message;
            try {
              const result = await observeRun(onEvent, request.signal, obs =>
                withThreadLock(store, key, () => turn(message, obs, request.signal, undefined, context)),
              );
              const { reply } = result;
              return replyResponse(typeof reply === 'string' ? { reply } : reply, result);
            } catch (error) {
              if (error instanceof BudgetDenied || error instanceof StructuredThreadError) return error.response;
              if (request.signal.aborted && error === request.signal.reason) return agentError('cancelled');
              throw error;
            }
          },
          { signal: request.signal, cancelled: () => agentError('cancelled') },
        );
      },
    };
  }
  return {
    thread(options: StructuredThreadOptions) {
      checkOptions(options, false);
      const { scope, id } = options;
      if (!Array.isArray(scope) || scope.length === 0) throw new TypeError('Expected a nonempty thread scope');
      for (const part of scope)
        if (typeof part !== 'string' || !part.trim()) throw new TypeError('Invalid thread scope component');
      return id === undefined ? open(crypto.randomUUID(), true, scope) : open(id, false, scope);
    },
    startThread() {
      if (arguments.length) throw new TypeError('Use thread({ scope }) for a scoped conversation');
      return open(crypto.randomUUID(), true);
    },
    resumeThread(id: string) {
      if (arguments.length > 1) throw new TypeError('Use thread({ scope, id }) for a scoped conversation');
      return open(id, false);
    },
  } satisfies ThreadAccess<R>;
}
