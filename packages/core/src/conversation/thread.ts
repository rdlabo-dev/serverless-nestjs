import { assistantError, type AssistantErrorCode } from '../transport/errors.js';
import type { Conversation } from '../context/conversation.js';
import type { Sample, TurnUsage } from '../usage/accounting.js';
import type { TurnAccounting } from '../usage/budget.js';
import { BudgetDenied, requestMessage, replyResponse } from '../transport/http.js';
import type { ConversationStore } from './store.js';

/** Preserve the complete opaque key. A thread ID alone never authorizes access. */
export interface ThreadStore {
  /** Hold a shared, exclusive lock for the entire read, execution and commit. Run work exactly once. */
  withLock?<T>(key: string, work: () => Promise<T>): Promise<T>;
  load(key: string): Promise<Conversation | undefined>;
  save(key: string, state: Conversation): Promise<void>;
}

interface StructuredOptions {
  allowedTools?: never;
  budget?: never;
  context?: never;
  threadId?: never;
}

function checkOptions(options: StructuredOptions, run: boolean) {
  const unsupported = ['allowedTools', 'budget', 'context', 'threadId', ...(run ? ['scope', 'id'] : ['signal'])];
  for (const key of unsupported)
    if (key in options) throw new TypeError('Unsupported structured thread option: ' + key);
}

export interface ThreadOptions extends StructuredOptions {
  /** Stable, ordered partition from the authenticated session, e.g. [tenantId, userId]. */
  scope: readonly string[];
  /** Omit to start a chat. Unknown or foreign IDs fail on first use. */
  id?: string;
}

export interface ThreadAccess<Reply> {
  /** Start or resume within a trusted scope. Never accept scope from the message body. */
  thread(options: ThreadOptions): Thread<Reply>;
  /** Start a conversation in a store already isolated by the host. */
  startThread(): Thread<Reply>;
  /** Resume in a host-isolated store. Use thread({scope,id}) for scoped conversations. */
  resumeThread(id: string): Thread<Reply>;
}

export interface ThreadTurn<Reply> extends TurnAccounting {
  /** The thread this turn belongs to. */
  threadId: string;
  /** The accepted reply for the turn. */
  reply: Reply;
  /** Display text for the reply — plain text or a safe status. */
  finalResponse: string;
}

/** Live progress within a turn. */
export type ThreadProgress = { type: 'stage.started'; stage: Sample['stage'] } | { type: 'tool.started'; name: string };
/** Events emitted by `runStreamed`. */
export type ThreadEvent<Reply> =
  ThreadProgress | { type: 'turn.started'; threadId: string } | { type: 'turn.completed'; turn: ThreadTurn<Reply> };

type RunOptions = StructuredOptions & { signal?: AbortSignal; scope?: never; id?: never };
export interface Thread<Reply> {
  /** Public conversation ID. Reuse the original scope when resuming. */
  readonly id: string;
  /** Send one message and await the completed turn. */
  run(message: string, options?: RunOptions): Promise<ThreadTurn<Reply>>;
  /** Send one message and stream stage/tool events alongside the result. */
  runStreamed(
    message: string,
    options?: RunOptions,
  ): {
    events: AsyncIterable<ThreadEvent<Reply>>;
    result: Promise<ThreadTurn<Reply>>;
  };
  /** Serve a `POST {message}` request for this thread as JSON. Use `runStreamed` for events. */
  handle(request: Request): Promise<Response>;
}

export class ThreadError extends Error {
  constructor(
    readonly response: Response,
    readonly usage?: TurnUsage,
  ) {
    super('Thread request failed (' + response.status + ')');
    this.name = 'ThreadError';
  }
}

// A successful typed operation need not have display text. Keep the result
// with the caller and only a safe status in model-visible history.
export function threadText(reply: object | string): string {
  if (typeof reply === 'string') return reply;
  if ('message' in reply && typeof reply.message === 'string' && reply.message.trim()) return reply.message;
  if ('status' in reply) {
    switch (reply.status) {
      case 'confirmation_required':
        return 'Confirmation required. No action taken.';
      case 'proposed':
        return 'Proposal prepared. No action taken.';
      case 'completed':
        return 'Action completed.';
    }
  }
  return 'Structured reply returned.';
}

// Evict the least recently saved conversation. Reads and failed turns do not renew it.
export function memoryThreadStore(maxThreads = 100): ThreadStore {
  if (!Number.isSafeInteger(maxThreads) || maxThreads < 1) throw new RangeError('Expected a positive thread capacity');
  const rows = new Map<string, Conversation>();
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
const queues = new WeakMap<ThreadStore, Map<string, Promise<void>>>();
export function serialize<T>(store: ThreadStore, id: string, task: () => Promise<T>) {
  let queue = queues.get(store);
  if (!queue) queues.set(store, (queue = new Map()));
  const result = (queue.get(id) ?? Promise.resolve()).then(() => {
    if (!store.withLock) return task();
    // Lock implementations must never replay a turn containing an external write.
    let started = false;
    return store.withLock(id, async () => {
      if (started) throw new Error('A thread lock cannot replay a turn');
      started = true;
      return task();
    });
  });
  const done = result.then(release, release);
  function release() {
    if (queue?.get(id) === done) queue.delete(id);
  }
  queue.set(id, done);
  return result;
}

export function threadKey(id: string, scope?: readonly string[], allowedTools?: readonly string[]) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new TypeError('Invalid thread id');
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

type Execute<R> = (
  message: string,
  store: ConversationStore,
  signal?: AbortSignal,
  emit?: (event: ThreadProgress) => void,
) => Promise<{ reply: R | Response; errorCode?: AssistantErrorCode } & TurnAccounting>;
export function threadMethods<R extends object | string>(
  repository: ThreadStore | undefined,
  fixed: boolean,
  execute: Execute<R>,
) {
  function open(id: string, fresh: boolean, scope?: readonly string[]): Thread<R> {
    if (fixed)
      throw new TypeError('Threads own conversation history. Use threads instead of a fixed memory or dialogue.');
    const key = threadKey(id, scope);
    const store = (repository ??= memoryThreadStore());
    async function turn(
      message: string,
      signal?: AbortSignal,
      emit?: (event: ThreadEvent<R>) => void,
    ): Promise<ThreadTurn<R>> {
      signal?.throwIfAborted();
      if (typeof message !== 'string' || !message.trim()) throw new TypeError('Expected a nonempty message');
      const state = await store.load(key);
      signal?.throwIfAborted();
      if (!fresh && !state) throw new ThreadError(assistantError('thread_not_found'));
      if (fresh && state) throw new ThreadError(assistantError('thread_conflict'));
      emit?.({ type: 'turn.started', threadId: id });
      let next: Conversation | undefined;
      const { reply, usage, budget, trace, errorCode } = await execute(
        message,
        {
          async load() {
            return structuredClone(state);
          },
          async save(value) {
            next = value;
          },
        },
        signal,
        emit,
      );
      signal?.throwIfAborted();
      if (reply instanceof Response) throw new ThreadError(reply, usage);
      if (errorCode) throw new ThreadError(assistantError(errorCode), usage);
      if (!next) throw new ThreadError(assistantError(usage.budgetStopped ? 'budget_exceeded' : 'exhausted'), usage);
      const finalResponse = threadText(reply);
      await store.save(key, structuredClone(next));
      fresh = false;
      return { threadId: id, reply, finalResponse, usage, trace, ...(budget && { budget }) };
    }
    return {
      id,
      run(message, options = {}) {
        checkOptions(options, true);
        const { signal } = options;
        return serialize(store, key, () => turn(message, signal));
      },
      runStreamed(message, options = {}) {
        checkOptions(options, true);
        const { signal } = options;
        return streamTurn<ThreadTurn<R>>((emit) => serialize(store, key, () => turn(message, signal, emit)));
      },
      handle(request) {
        return serialize(store, key, async () => {
          const message = await requestMessage(request);
          if (message instanceof Response) return message;
          try {
            const result = await turn(message, request.signal);
            const { reply } = result;
            return replyResponse(typeof reply === 'string' ? { reply } : reply, result);
          } catch (error) {
            if (error instanceof BudgetDenied || error instanceof ThreadError) return error.response;
            throw error;
          }
        });
      },
    };
  }
  return {
    thread(options: ThreadOptions) {
      checkOptions(options, false);
      const { scope, id } = options;
      if (!Array.isArray(scope) || scope.length === 0) throw new TypeError('Expected a nonempty thread scope');
      for (const part of scope)
        if (typeof part !== 'string' || !part.trim()) throw new TypeError('Invalid thread scope component');
      return id === undefined ? open(crypto.randomUUID(), true, scope) : open(id, false, scope);
    },
    startThread: () => open(crypto.randomUUID(), true),
    resumeThread: (id: string) => open(id, false),
  } satisfies ThreadAccess<R>;
}

// Consumption is optional. Work starts immediately, in submission order.
// Events carry no tool arguments, private observations or unreviewed drafts.
export type RunEvent<T> =
  ThreadProgress | { type: 'turn.started'; threadId: string } | { type: 'turn.completed'; turn: T };
export function streamTurn<T>(start: (emit: (event: RunEvent<T>) => void) => Promise<T>) {
  const pending: RunEvent<T>[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  const result = start((event) => {
    pending.push(event);
    wake?.();
  });
  const finish = () => {
    finished = true;
    wake?.();
  };
  result.then(finish, finish);
  async function* events(): AsyncGenerator<RunEvent<T>> {
    while (!finished || pending.length) {
      if (pending.length) yield pending.shift()!;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
    yield { type: 'turn.completed', turn: await result };
  }
  return { events: events(), result };
}
