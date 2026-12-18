import { acceptsEvents } from '../transport/delivery.js';
import { readTurn } from '../transport/input.js';
import { children } from './delegation.js';
import { ExpiredAttachment } from '../conversation/checkpoint.js';
import { persistInput, restoreInput } from '../conversation/artifacts.js';
import { checkLimitPlacement } from '../usage/invocation.js';
import type { StreamSignal } from '../conversation/events.js';
import { Pause, type InterruptDecision } from '../tools/confirmation.js';
import { decision, type ExecutionServices } from './interrupt.js';
import type { InvocationLimits } from '../usage/invocation.js';
import { observeRun } from '../conversation/run.js';
import { RunContext } from './run-context.js';
import type { Observer } from '../conversation/event-types.js';
import { openCheckpoint, discardCheckpoint, prepareTurn, type RunCommand } from './transition.js';
import { start, type AgentInput, type MediaInput } from './input.js';
import { AccessRevoked, loadAuthorized, bindIdentity, type AgentAuth } from './authorization.js';
import type { Conversation } from '../context/conversation.js';
import {
  enqueue,
  memoryThreadStore,
  stateStore,
  serialize,
  threadKey,
  validThreadId,
  withThreadLock,
} from '../conversation/thread-store.js';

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
import { finishTurn, type RunResult } from './turn.js';
import { TurnError } from '../usage/settlement.js';
import { InvalidGrant } from '../usage/accounting.js';
import { InvalidAdmission, UnsupportedMedia } from '../usage/limits.js';

export interface ThreadExecution extends ResolvedRequest {
  media?: MediaInput & { tiers: import('../routing/route-model.js').Tier[] };
  observation?: RunContext['observation'];
}
export interface Runtime {
  readonly recentCount: number;
  supportsMaxOutputTokens?: boolean;
  mediaTiers?(media: MediaInput): import('../routing/route-model.js').Tier[];
  catalog: readonly { name: string; title?: string }[];
  names: readonly string[];
  run(
    message: string,
    state?: Conversation,
    signal?: AbortSignal,
    execution?: ThreadExecution,
  ): Promise<ConversationResult>;
}

function isRequest(message: AgentInput | Request): message is Request {
  return typeof Request !== 'undefined' && message instanceof Request;
}

type Submission = RunCommand | { kind: 'http'; request: Request };

function commandFor(message: AgentInput | Request): Submission {
  return isRequest(message) ? { kind: 'http', request: message } : start(message);
}

export function bindAgent(
  runtime: Runtime,
  options: {
    eligible: boolean;
    childAction?: { name: string };
    delegates: boolean;
    requiresScope?: boolean;
    timeZone?: string;
    onEvent?: Observer;
    limits?: InvocationLimits;
    execution?: ExecutionServices;
    storage?: AssistantStorage;
    budget?: unknown;
    auth?: AgentAuth<unknown, object>;
    availableTools?: ReturnType<typeof import('../tools/registry.js').toolAvailability>;
    select: (permissions: readonly string[], context: object) => string[];
  },
) {
  const store = stateStore(options.storage?.conversations ?? memoryThreadStore());
  const resolve = requestScope(options, runtime.names);
  const titles = new Map(runtime.catalog.flatMap(t => (t.title ? [[t.name, t.title] as const] : [])));

  function open(id: string | null, fresh: boolean, identity: { scope?: readonly string[]; principal?: unknown }) {
    const { scope, billingScope, authorize } = bindIdentity(identity, options.auth, options.select);
    if (options.requiresScope && !scope)
      throw new TypeError('Supply a trusted scope or authenticated principal for this conversation');
    if (id !== null) threadKey(id, scope);
    else if (options.execution) throw new TypeError('Durable execution requires a thread');
    async function submit(
      input: Submission,
      settings: ExecutionOptions,
      emit?: (event: StreamSignal) => void,
      control?: Control,
      parent?: RunContext['observation'],
    ): Promise<RunResult> {
      if ('permissions' in settings || (authorize && ('context' in settings || 'allowedTools' in settings)))
        throw new TypeError('The authorization policy owns permissions and context');
      if (options.execution && !scope) throw new TypeError('Durable execution requires a trusted scope or principal');
      if (options.execution?.checkpoints && settings.output !== undefined)
        throw new InvalidAdmission('Durable execution requires a text turn');
      const request = resolve(settings, billingScope);
      if (options.delegates || parent) request.limits = { ...request.limits, maxParallelReads: 1 };
      if (
        request.limits?.maxOutputTokens !== undefined &&
        runtime.supportsMaxOutputTokens === false &&
        input.kind !== 'resume'
      )
        throw new InvalidAdmission('This provider does not support maxOutputTokens');
      // Capture grants and limits before awaiting an untrusted request body.
      if (input.kind === 'http') {
        const incoming = input.request.signal;
        request.signal = request.signal ? AbortSignal.any([incoming, request.signal]) : incoming;
      }
      if (control) request.signal = control.bind(request.signal);
      const lock = id === null ? undefined : threadKey(id, scope, request.allowedTools);
      // Reserve the local queue before reading a POST. Take the storage lock only after validation.
      const run = () => dispatch(input, request, lock, emit, control, parent);
      if (input.kind !== 'http' || !lock) return run();
      return enqueue(store, lock, run, {
        signal: request.signal ?? input.request.signal,
        cancelled: () => finishTurn(id, undefined, { errorCode: 'cancelled' }),
      });
    }

    async function dispatch(
      input: Submission,
      request: ResolvedRequest,
      lock: string | undefined,
      emit?: (event: StreamSignal) => void,
      control?: Control,
      parent?: RunContext['observation'],
    ): Promise<RunResult> {
      let command: RunCommand;
      if (input.kind === 'http') {
        const parsed = await readTurn(input.request, request.signal ?? input.request.signal);
        if (typeof parsed === 'string') return finishTurn(id, undefined, { errorCode: parsed });
        command = parsed;
      } else {
        command = input;
      }
      const { signal } = request;
      if (command.kind === 'start' && !command.input.trim())
        return finishTurn(id, undefined, { errorCode: 'invalid_request' });
      const attachments = command.kind === 'start' ? command.media : undefined;
      const artifacts = options.storage?.artifacts;
      let tiers: NonNullable<ThreadExecution['media']>['tiers'] | undefined;
      try {
        tiers = attachments && runtime.mediaTiers?.(attachments);
        if (attachments && !tiers) throw new UnsupportedMedia('Attachments require a media-capable provider');
        if (attachments && options.execution && (!options.execution.checkpoints || !artifacts))
          throw new UnsupportedMedia('Durable attachments require checkpoints and storage.artifacts');
      } catch (error) {
        if (input.kind === 'http' && error instanceof UnsupportedMedia)
          return finishTurn(id, undefined, { errorCode: 'unsupported_media_type' });
        throw error;
      }
      let result: ConversationResult | undefined;
      let settled: TurnError | undefined;
      async function execute(run: RunContext): Promise<RunResult> {
        const { observation, signal, request } = run;
        observation.titles = titles;
        observation.interrupts = !!parent || !!options.execution?.interrupts;
        observation.requireApproval = !!(parent?.requireApproval || options.execution?.requireApproval);
        observation.reviewPreview = parent?.reviewPreview ?? options.execution?.reviewPreview;
        const session = await loadAuthorized(lock ? store : undefined, lock ?? run.runId, authorize, request);
        if (!session) return finishTurn(id, undefined, { errorCode: 'forbidden' });
        if (options.availableTools)
          session.allowedTools = options.availableTools(session.context, session.allowedTools);
        const { key, context, allowedTools } = session;
        if (!fresh && !session.state) return finishTurn(id, undefined, { errorCode: 'thread_not_found' });
        if (fresh && session.state) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        // Do not let an in-flight model response reuse a grant after membership changes.
        if (authorize)
          observation.reauthorize = async () => {
            const current = await authorize(lock ?? run.runId);
            signal.throwIfAborted();
            if (current?.key !== key) throw new AccessRevoked();
          };
        const policy = options.execution?.checkpoints;
        run.restoreIdentity(session.state);
        let media = attachments && tiers ? { ...attachments, tiers } : undefined;
        const ready = await prepareTurn(id, command, session, store, options.execution, observation, async row => {
          if (!row.attachment) return true;
          if (!artifacts || !runtime.mediaTiers) return false;
          const input = await restoreInput(artifacts, key, row.attachment, row.message);
          if (!input) return false;
          media = { ...input, tiers: runtime.mediaTiers(input) };
          return true;
        });
        if ('finishReason' in ready) return ready;
        const { state, message, restored } = ready;
        observation.calendar = (restored && state?.execution?.calendar) || request.calendar;
        signal?.throwIfAborted();
        if (policy)
          openCheckpoint(policy, store, session, ready, observation, () => {
            fresh = false;
          });
        if (attachments && artifacts && observation.journal) {
          const row = observation.journal.row;
          row.attachment = await persistInput(artifacts, key, attachments, row.expiresAt);
          signal?.throwIfAborted();
          if (row.expiresAt <= Date.now()) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        }
        try {
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            media,
            context,
            observation,
            allowedTools: allowedTools === runtime.names ? undefined : allowedTools,
          });
        } catch (error) {
          if (error instanceof TurnError && error.cause instanceof AccessRevoked)
            return finishTurn(id, error, { errorCode: 'forbidden' });
          if (error instanceof TurnError && error.cause instanceof ExpiredAttachment)
            return finishTurn(id, error, { errorCode: 'thread_conflict' });
          if (error instanceof TurnError && error.cause instanceof Pause) {
            settled = error;
            signal?.throwIfAborted();
            if (parent) throw error.cause;
            if (id === null || !options.execution?.interrupts) return finishTurn(id, error, { errorCode: 'forbidden' });
            try {
              if (observation.reauthorize) await observation.reauthorize();
            } catch (denial) {
              if (denial instanceof AccessRevoked) return finishTurn(id, error, { errorCode: 'forbidden' });
              throw denial;
            }
            signal?.throwIfAborted();
            const paused = await options.execution.pause(
              id,
              key,
              state,
              control?.question(message) ?? message,
              error.cause,
              error,
              observation.journal,
              session.budgetScope,
            );
            if (paused.finishReason !== 'interrupted') return paused;
            fresh = false;
            if (paused.interrupt.expiresAt <= Date.now())
              return finishTurn(id, error, { errorCode: 'thread_conflict' });
            observation.notify({ type: 'interrupt.created', runId: observation.runId });
            return paused;
          }
          throw error;
        }
        signal?.throwIfAborted();
        if (result.errorCode)
          return finishTurn(id, result, {
            errorCode: result.errorCode,
            maxStepsReached: result.maxStepsReached,
          });
        const output = request.output;
        if (output && observation.receipt) {
          await output.validate(result.reply);
          signal?.throwIfAborted();
        }
        const structured = output?.result(result.reply);
        if (request.output && !structured) return finishTurn(id, result, { errorCode: 'exhausted' });
        control?.close();
        const committed = control?.commit(result.state, message) ?? result.state;
        if (id !== null) await store.save(key, committed);
        fresh = false;
        return finishTurn(id, result, { text: result.reply, structured });
      }
      return observeRun(
        options.onEvent,
        signal,
        async observation => {
          const run = new RunContext(id, observation, request, command, control);
          emit?.(observation.streamStart(run.threadId));
          try {
            const schedule = input.kind === 'http' ? withThreadLock : serialize;
            const result = await (lock ? schedule(store, lock, () => execute(run)) : execute(run));
            return run.finish(result);
          } catch (error) {
            if (parent && error instanceof Pause) throw error;
            if (error instanceof BudgetDenied) {
              const code = responseCode(error.response);
              return run.finish(finishTurn(id, undefined, { errorCode: code, denial: error.response }));
            }
            if (
              error instanceof InvalidAdmission ||
              (error instanceof TurnError && error.cause instanceof InvalidGrant)
            )
              throw error;
            return run.finish(
              finishTurn(id, result ?? settled ?? (error instanceof TurnError ? error : undefined), {
                errorCode: signal?.aborted ? 'cancelled' : 'internal_error',
              }),
            );
          }
        },
        emit,
        parent,
      );
    }
    async function discard(runId: string, settings: Pick<ExecutionOptions, 'allowedTools' | 'signal' | 'budget'> = {}) {
      checkLimitPlacement(settings);
      const policy = options.execution?.checkpoints;
      if (id === null || !scope || !policy || !runId || typeof runId !== 'string') return false;
      if (
        ['threadId', 'scope', 'principal', 'permissions', 'context', 'calendar', 'ephemeral', 'limits', 'output'].some(
          key => key in settings,
        )
      )
        throw new TypeError('Invalid discard options');
      if (authorize && 'allowedTools' in settings) throw new TypeError('The authorization policy owns permissions');
      const request = resolve(settings, billingScope);
      const { allowedTools, signal } = request;
      const lock = threadKey(id, scope, allowedTools);
      return serialize(store, lock, async () => {
        signal?.throwIfAborted();
        if (fresh) return false;
        const session = await loadAuthorized(store, lock, authorize, request);
        if (!session) return false;
        return discardCheckpoint(policy, store, session, runId);
      });
    }
    return { submit, discard };
  }

  function thread(id: string, fresh: boolean, identity: ThreadOptions) {
    if (id === null) throw new TypeError('A thread requires an ID');
    checkPlacement(identity, 'thread');
    const { submit, discard } = open(id, fresh, identity);
    async function run(
      message: AgentInput | Request,
      settings: ThreadRunOptions = {},
      emit?: (event: StreamSignal) => void,
      control?: Control,
    ) {
      if ('threadId' in settings || 'scope' in settings || 'principal' in settings)
        throw new TypeError('A thread already owns its ID and scope');
      return submit(commandFor(message), settings, emit, control);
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
          return submit({ kind: 'recover', runId }, settings);
        },
      }),
      ...(options.execution?.interrupts && {
        resume(input: InterruptDecision, settings: ThreadRunOptions = {}) {
          if ('threadId' in settings || 'scope' in settings || 'principal' in settings || 'output' in settings)
            throw new TypeError('Invalid resume options');
          return submit({ kind: 'resume', decision: decision(input) }, settings);
        },
      }),
      run: (message: AgentInput | Request, settings?: ThreadRunOptions) => run(message, settings),
      runStreamed: (message: AgentInput | Request, settings?: ThreadRunOptions) =>
        controlled((emit, control) => run(message, settings, emit, control)),
    };
  }

  // Read options directly: class accessors and non-enumerable permission fields are valid too.
  async function run(
    message: AgentInput | Request,
    settings: RunOptions = {},
    emit?: (event: StreamSignal) => void,
    control?: Control,
  ) {
    const { threadId } = settings;
    if (threadId != null && !validThreadId(threadId))
      return finishTurn(crypto.randomUUID(), undefined, { errorCode: 'thread_not_found' });
    const { submit } = open(threadId === undefined ? crypto.randomUUID() : threadId, threadId == null, settings);
    return submit(commandFor(message), settings, emit, control);
  }
  const agent = {
    async handle(request: Request, settings: RunOptions = {}) {
      if ('output' in settings) throw new TypeError('Use run with an explicit output projection');
      if (acceptsEvents(request))
        return controlled((emit, control) => run(request, settings, emit, control)).toResponse();
      return (await run(request, settings)).toResponse();
    },
    startThread: (options: ThreadOptions = {}) => thread(crypto.randomUUID(), true, options),
    resumeThread: (id: string, options: ThreadOptions = {}) => thread(id, false, options),
    run: (message: AgentInput | Request, settings?: RunOptions) => run(message, settings),
    runStreamed: (message: AgentInput | Request, settings?: RunOptions) =>
      controlled((emit, control) => run(message, settings, emit, control)),
  };
  if (options.eligible && !options.requiresScope)
    children.set(agent, {
      action: options.childAction,
      invoke: (message, parent, signal, limits) =>
        open(null, true, {}).submit(start(message), { signal, limits }, undefined, undefined, parent),
    });
  return agent;
}
