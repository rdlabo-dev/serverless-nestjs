import { checkLimitPlacement } from '../usage/invocation.js';
import { Journal } from '../conversation/checkpoint.js';
import type { TurnEvent } from './contracts.js';
import { Pause, type InterruptDecision } from '../tools/confirmation.js';
import { decision, type ExecutionServices } from './interrupt.js';
import type { InvocationLimits } from '../usage/invocation.js';
import { observeRun } from '../conversation/run.js';
import type { Observation } from '../conversation/observation.js';
import type { Observer } from '../conversation/event-types.js';
import { prepareTurn, type Command } from './transition.js';
import { loadAuthorized, bindIdentity, type AgentAuth } from './authorization.js';
import type { Conversation } from '../context/conversation.js';
import { memoryThreadStore, serialize, threadKey, validThreadId } from '../conversation/thread-store.js';

import { Control, controlled } from '../conversation/control.js';
import type { AssistantStorage } from '../conversation/store.js';
import { BudgetDenied, type ConversationResult } from '../transport/http.js';
import { responseCode } from '../transport/errors.js';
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

export interface ThreadExecution extends ResolvedRequest {
  observation?: Observation;
}
export interface Runtime {
  readonly recentCount: number;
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
    requiresScope?: boolean;
    timeZone?: string;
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
    if (options.requiresScope && !scope) throw new TypeError('Supply a trusted scope or authenticated principal for this conversation');
    threadKey(id, scope);
    async function submit(
      command: Command,
      settings: ExecutionOptions,
      emit?: (event: TurnEvent) => void,
      control?: Control,
    ): Promise<Turn> {
      if (typeof command === 'string' && !command.trim())
        return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      if ('permissions' in settings || (authorize && ('context' in settings || 'allowedTools' in settings)))
        throw new TypeError('The authorization policy owns permissions and context');
      if (options.execution && !scope) throw new TypeError('Durable execution requires a trusted scope or principal');
      if (options.execution?.checkpoints && settings.output !== undefined)
        throw new InvalidAdmission('Durable execution requires a text turn');
      const request = resolve(settings, billingScope);
      if (
        request.limits?.maxOutputTokens !== undefined &&
        runtime.supportsMaxOutputTokens === false &&
        (typeof command === 'string' || options.execution?.checkpoints)
      )
        throw new InvalidAdmission('This provider does not support maxOutputTokens');
      if (control) request.signal = control.bind(request.signal);
      const { signal } = request;
      const lock = threadKey(id, scope, request.allowedTools);
      let result: ConversationResult | undefined;
      let settled: TurnError | undefined;
      let originalId = typeof command !== 'string' && 'runId' in command ? command.runId : undefined;
      async function execute(observation: Observation): Promise<Turn> {
        const session = await loadAuthorized(store, lock, authorize, request);
        if (!session) return finishTurn(id, undefined, { errorCode: 'forbidden' });
        const { key, context, allowedTools } = session;
        if (!fresh && !session.state) return finishTurn(id, undefined, { errorCode: 'thread_not_found' });
        if (fresh && session.state) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        observation.control = control;
        observation.ephemeral = request.ephemeral;
        observation.maxParallelReads = request.limits?.maxParallelReads;
        const policy = options.execution?.checkpoints;
        if (
          typeof command !== 'string' &&
          session.state?.execution &&
          'interruptId' in command &&
          session.state.interrupt?.interruptId === command.interruptId
        )
          originalId = session.state.execution.runId;
        const ready = await prepareTurn(id, command, session, store, options.execution, observation);
        if ('finishReason' in ready) return ready;
        const { state, message, restored } = ready;
        observation.calendar = (restored && state?.execution?.calendar) || request.calendar;
        signal?.throwIfAborted();
        if (policy) {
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
        if (observation.journal) observation.journal.row.calendar = observation.calendar;
        if (control && observation.journal) {
          const original = message;
          const journal = observation.journal;
          control.persist = () => journal.redirect(control.question(original), observation.tokens);
        }
        try {
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            context,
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
              const code = responseCode(error.response);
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
      checkLimitPlacement(settings);
      const policy = options.execution?.checkpoints;
      if (!scope || !policy || !runId || typeof runId !== 'string') return false;
      if (
        ['threadId', 'scope', 'principal', 'permissions', 'context', 'calendar', 'ephemeral', 'limits', 'output'].some(
          (key) => key in settings,
        )
      )
        throw new TypeError('Invalid discard options');
      if (authorize && 'allowedTools' in settings) throw new TypeError('The authorization policy owns permissions');
      const request = resolve(settings, billingScope);
      const { allowedTools, signal, budgetScope } = request;
      const lock = threadKey(id, scope, allowedTools);
      return serialize(store, lock, async () => {
        signal?.throwIfAborted();
        if (fresh) return false;
        const session = await loadAuthorized(store, lock, authorize, request);
        if (!session) return false;
        const { state, key } = session;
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
      ...(options.execution?.checkpoints && {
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
      }),
      ...(options.execution?.interrupts && {
        resume(input: InterruptDecision, settings: ThreadRunOptions = {}) {
          if ('threadId' in settings || 'scope' in settings || 'principal' in settings || 'output' in settings)
            throw new TypeError('Invalid resume options');
          return submit(decision(input), settings);
        },
      }),
      run: (message: string, settings?: ThreadRunOptions) => run(message, settings),
      runStreamed: (message: string, settings?: ThreadRunOptions) =>
        controlled<Turn>((emit, control) => run(message, settings, emit, control)),
    };
  }

  // Read options directly: class accessors and non-enumerable permission fields are valid too.
  async function run(message: string, settings: RunOptions = {}, emit?: (event: TurnEvent) => void, control?: Control) {
    const { threadId } = settings;
    if (threadId !== undefined && !validThreadId(threadId))
      return finishTurn(crypto.randomUUID(), undefined, { errorCode: 'thread_not_found' });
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
