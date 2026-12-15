import { observeRun } from './run.js';
import type { Observation } from './observation.js';
import type { Observer } from './event-types.js';
import { agentError, type AgentErrorCode } from '../transport/errors.js';
import type { Conversation } from '../context/conversation.js';
import { StructuredThreadError } from './thread-error.js';
export { StructuredThreadError } from './thread-error.js';
import type { TurnAccounting } from '../usage/budget.js';
import { BudgetDenied, requestMessage, replyResponse } from '../transport/http.js';
import { checkPlanLimits, type NoRunLimits } from '../usage/invocation.js';

import {
  blocksNewRun,
  enqueue,
  withThreadLock,
  memoryThreadStore, stateStore,
  serialize,
  threadKey,
  type ThreadStore,
} from './thread-store.js';
import { streamTurn, type StreamEvent, type StreamSignal } from './events.js';

interface StructuredOptions extends NoRunLimits {
  auth?: never;
  principal?: never;
  permissions?: never;
  allowedTools?: never;
  budget?: never;
  context?: never;
  threadId?: never;
}

function checkOptions(options: StructuredOptions, run: boolean) {
  checkPlanLimits(options);
  const unsupported = [
    'auth',
    'principal',
    'permissions',
    'allowedTools',
    'budget',
    'context',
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

export interface StructuredTurn<Reply> extends TurnAccounting {
  /** The thread this turn belongs to. */
  threadId: string;
  /** The accepted reply for the turn. */
  reply: Reply;
  /** Display text for the reply — plain text or a safe status. */
  text: string;
}

export type StructuredTurnEvent<Reply> = StreamEvent<StructuredTurn<Reply>>;

type RunOptions = StructuredOptions & { signal?: AbortSignal; scope?: never; id?: never };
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
  handle(request: Request): Promise<Response>;
}

// A successful typed operation need not have display text. Keep the result
// with the caller and only a safe status in model-visible history.
export function threadText(reply: object | string): string {
  if (typeof reply === 'string') return reply;
  if ('message' in reply && typeof reply.message === 'string' && reply.message.trim()) return reply.message;
  return operationReceipt(reply) ?? 'Structured reply returned.';
}

// Only use the public status, even when a projection contains a message.
export function operationReceipt(output: unknown) {
  if (!output || typeof output !== 'object' || !('status' in output)) return;
  switch (output.status) {
    case 'confirmation_required':
      return 'Confirmation required. No action taken.';
    case 'proposed':
      return 'Proposal prepared. No action taken.';
    case 'completed':
      return 'Action completed.';
  }
}

type Execute<R> = (
  message: string,
  state: Conversation | undefined,
  signal?: AbortSignal,
  observation?: Observation,
) => Promise<{ result: { reply: R | Response; errorCode?: AgentErrorCode } & TurnAccounting; next?: Conversation }>;
export function threadMethods<R extends object | string>(
  repository: ThreadStore | undefined,
  fixed: boolean,
  execute: Execute<R>,
  onEvent?: Observer,
) {
  function open(id: string, fresh: boolean, scope?: readonly string[]): StructuredThread<R> {
    if (fixed)
      throw new TypeError('Threads own conversation history. Use threads instead of a fixed memory or dialogue.');
    const key = threadKey(id, scope);
    const store = stateStore(repository ??= memoryThreadStore());
    async function turn(
      message: string,
      observation: Observation,
      signal?: AbortSignal,
      emit?: (event: StreamSignal) => void,
    ): Promise<StructuredTurn<R>> {
      signal?.throwIfAborted();
      if (typeof message !== 'string' || !message.trim()) throw new TypeError('Expected a nonempty message');
      const state = await store.load(key);
      signal?.throwIfAborted();
      if (!fresh && !state) throw new StructuredThreadError(agentError('thread_not_found'));
      if ((fresh && state) || blocksNewRun(state)) throw new StructuredThreadError(agentError('thread_conflict'));
      emit?.(observation.streamStart(id));
      const {
        result: { reply, usage, budget, trace, errorCode },
        next,
      } = await execute(message, structuredClone(state), signal, observation);
      signal?.throwIfAborted();
      if (reply instanceof Response) throw new StructuredThreadError(reply, usage);
      if (errorCode) throw new StructuredThreadError(agentError(errorCode), usage);
      if (!next)
        throw new StructuredThreadError(agentError(usage.budgetStopped ? 'budget_exceeded' : 'exhausted'), usage);
      const text = threadText(reply);
      await store.save(key, structuredClone(next));
      fresh = false;
      return { threadId: id, reply, text, usage, trace, ...(budget && { budget }) };
    }
    return {
      id,
      run(message, options = {}) {
        checkOptions(options, true);
        const { signal } = options;
        return observeRun(onEvent, signal, (obs) => serialize(store, key, () => turn(message, obs, signal)));
      },
      runStreamed(message, options = {}) {
        checkOptions(options, true);
        const { signal } = options;
        return streamTurn<StructuredTurn<R>>((emit) =>
          observeRun(onEvent, signal, (obs) => serialize(store, key, () => turn(message, obs, signal, emit)), emit),
        );
      },
      handle(request) {
        return enqueue(store, key, async () => {
          const message = await requestMessage(request);
          if (message instanceof Response) return message;
          try {
            const result = await observeRun(onEvent, request.signal, (obs) =>
              withThreadLock(store, key, () => turn(message, obs, request.signal)),
            );
            const { reply } = result;
            return replyResponse(typeof reply === 'string' ? { reply } : reply, result);
          } catch (error) {
            if (error instanceof BudgetDenied || error instanceof StructuredThreadError) return error.response;
            throw error;
          }
        });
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
