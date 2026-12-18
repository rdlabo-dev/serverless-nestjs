import type { Runtime, ThreadExecution } from '../types/runtime.js';
import type { StreamSignal, Observer } from '../types/events.js';
import { acceptsEvents } from '../transport/delivery.js';
import { readTurn } from '../transport/input.js';
import { children } from './delegation.js';
import { ExpiredAttachment } from '../conversation/checkpoint.js';
import { persistInput, restoreInput } from '../conversation/artifacts.js';
import { checkLimitPlacement, mergeLimits } from '../usage/invocation.js';
import { Pause } from '../tools/confirmation.js';
import type { InterruptDecision } from '../types/approval.js';
import { decision, type ExecutionServices } from './interrupt.js';
import type { InvocationLimits } from '../usage/invocation.js';
import { observeRun } from '../conversation/run.js';
import { RunContext } from './run-context.js';
import { openCheckpoint, discardCheckpoint, prepareTurn, type RunCommand } from './transition.js';
import { start } from './input.js';
import type { AgentInput } from '../types/input.js';
import { AccessRevoked, loadAuthorized, bindIdentity, type AgentAuth, type AuthorizedThread } from './authorization.js';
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
import { finishTurn } from './turn.js';
import type { RunResult } from '../types/result.js';
import { TurnError } from '../usage/settlement.js';
import { InvalidGrant } from '../usage/accounting.js';
import { InvalidAdmission, UnsupportedMedia } from '../usage/limits.js';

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
    managed?: boolean;
    plan?: import('./request.js').PlanResolver;
    accounts?: import('../usage/budget-store.js').BudgetStore;
    reservationExecution?: (budget: object) => ExecutionServices;
    childAction?: { name: string };
    delegates: boolean;
    requiresScope?: boolean;

    onEvent?: Observer;
    limits?: InvocationLimits;
    execution?: ExecutionServices;
    storage?: AssistantStorage;
    budget?: unknown;
    auth?: AgentAuth<unknown, object>;
    availableTools: ReturnType<typeof import('../tools/access.js').toolAvailability>;
  },
) {
  const store = stateStore(options.storage?.conversations ?? memoryThreadStore());
  const { resolve, spending } = requestScope(options);
  const titles = new Map(runtime.catalog.flatMap(t => (t.title ? [[t.name, t.title] as const] : [])));

  function open(id: string | null, fresh: boolean, identity: { scope?: readonly string[]; principal?: unknown }) {
    const { scope, billingScope, authorize } = bindIdentity(identity, options.auth, options.availableTools);
    function resolveTurn(settings: ExecutionOptions) {
      if (options.plan && 'budget' in settings) throw new TypeError('The server owns the budget');
      return resolve(settings, billingScope);
    }
    async function applyPlan(request: ResolvedRequest, session: AuthorizedThread) {
      if (!options.plan) return;
      if (!session.context) throw new InvalidAdmission('Missing authorized context');
      const plan = await options.plan(session.context);
      request.signal?.throwIfAborted();
      const budget = plan?.budget;
      if (!budget) throw new InvalidAdmission('Missing user budget');
      Object.assign(request, spending(budget, billingScope));
      session.budgetScope = request.budgetScope;
      const limits = mergeLimits(request.limits, plan.limits);
      if (limits?.timeoutMs !== undefined && limits.timeoutMs !== request.limits?.timeoutMs) {
        const timeout = AbortSignal.timeout(limits.timeoutMs);
        request.signal = session.signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
      }
      request.limits = limits;
    }
    function executionForTurn(request: ResolvedRequest, kind: Submission['kind']) {
      if (
        request.limits?.maxOutputTokens !== undefined &&
        runtime.supportsMaxOutputTokens === false &&
        kind !== 'resume'
      )
        throw new InvalidAdmission('This provider does not support maxOutputTokens');
      if (request.allowance && request.budgetScope === undefined) {
        if (options.execution?.checkpoints)
          throw new InvalidAdmission('Checkpoints require an identifiable token allowance');
        if (options.reservationExecution) return options.reservationExecution(request.allowance);
      }
      return options.execution;
    }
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
        throw new TypeError('The authorization policy owns tool selection and context');
      if (options.execution && !scope) throw new TypeError('Durable execution requires a trusted scope or principal');
      if (options.execution?.checkpoints && settings.output !== undefined)
        throw new InvalidAdmission('Durable execution requires a text turn');
      const request = resolveTurn(settings);
      if (options.delegates || parent) request.limits = { ...request.limits, maxParallelReads: 1 };
      // Capture grants and limits before awaiting an untrusted request body.
      if (input.kind === 'http') {
        const incoming = input.request.signal;
        request.signal = request.signal ? AbortSignal.any([incoming, request.signal]) : incoming;
      }
      if (control) request.signal = control.bind(request.signal);
      const lock = id === null ? undefined : threadKey(id, scope);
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
      let execution = options.plan ? options.execution : executionForTurn(request, input.kind);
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
        if (attachments && execution && (!execution.checkpoints || !artifacts))
          throw new UnsupportedMedia('Durable attachments require checkpoints and storage.artifacts');
      } catch (error) {
        if (input.kind === 'http' && error instanceof UnsupportedMedia)
          return finishTurn(id, undefined, { errorCode: 'unsupported_media_type' });
        throw error;
      }
      let result: ConversationResult | undefined;
      let settled: TurnError | undefined;
      async function execute(run: RunContext): Promise<RunResult> {
        const { observation, request } = run;
        observation.titles = titles;
        observation.interrupts = !!parent || !!execution?.interrupts;
        observation.requireApproval = !!(parent?.requireApproval || execution?.requireApproval);
        observation.reviewPreview = parent?.reviewPreview ?? execution?.reviewPreview;
        const session = await loadAuthorized(
          lock ? store : undefined,
          lock ?? run.runId,
          authorize,
          request,
          options.availableTools,
          execution?.checkpoints ? 'checkpoint' : undefined,
        );
        if (!session) return finishTurn(id, undefined, { errorCode: 'forbidden' });
        if (options.plan) {
          await applyPlan(request, session);
          execution = executionForTurn(request, input.kind);
        }
        observation.limits = request.limits;
        observation.maxParallelReads = request.limits?.maxParallelReads;
        const { signal } = run;
        const { key, context, activeNames } = session;
        if (!fresh && !session.state) return finishTurn(id, undefined, { errorCode: 'thread_not_found' });
        if (fresh && session.state) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        // Do not let an in-flight model response reuse a grant after membership changes.
        if (authorize)
          observation.reauthorize = async () => {
            const current = await authorize(lock ?? run.runId);
            signal.throwIfAborted();
            if (current?.key !== session.history) throw new AccessRevoked();
          };
        const policy = execution?.checkpoints;
        run.restoreIdentity(session.state);
        let media = attachments && tiers ? { ...attachments, tiers } : undefined;
        const ready = await prepareTurn(id, command, session, store, execution, observation, async row => {
          if (!row.attachment) return true;
          if (!artifacts || !runtime.mediaTiers) return false;
          const input = await restoreInput(artifacts, session.history, row.attachment, row.message);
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
          row.attachment = await persistInput(artifacts, session.history, attachments, row.expiresAt);
          signal?.throwIfAborted();
          if (row.expiresAt <= Date.now()) return finishTurn(id, undefined, { errorCode: 'thread_conflict' });
        }
        try {
          result = await runtime.run(message, structuredClone(state), signal, {
            ...request,
            media,
            context,
            observation,
            activeNames,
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
            if (id === null || !execution?.interrupts) return finishTurn(id, error, { errorCode: 'forbidden' });
            try {
              if (observation.reauthorize) await observation.reauthorize();
            } catch (denial) {
              if (denial instanceof AccessRevoked) return finishTurn(id, error, { errorCode: 'forbidden' });
              throw denial;
            }
            signal?.throwIfAborted();
            const paused = await execution.pause(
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
        request.onEvent ?? options.onEvent,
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
                errorCode: run.signal.aborted ? 'cancelled' : 'internal_error',
              }),
            );
          }
        },
        emit,
        parent,
      );
    }
    async function discard(runId: string, settings: Pick<ExecutionOptions, 'context' | 'signal' | 'budget'> = {}) {
      checkLimitPlacement(settings);
      const policy = options.execution?.checkpoints;
      if (id === null || !scope || !policy || !runId || typeof runId !== 'string') return false;
      if (
        [
          'threadId',
          'scope',
          'principal',
          'permissions',
          'allowedTools',
          'calendar',
          'onEvent',
          'instructions',
          'ephemeral',
          'limits',
          'output',
        ].some(key => key in settings)
      )
        throw new TypeError('Invalid discard options');
      if (authorize && 'context' in settings) throw new TypeError('The authorization policy owns tool selection');
      const request = resolveTurn(settings);
      const { signal } = request;
      const lock = threadKey(id, scope);
      return serialize(store, lock, async () => {
        signal?.throwIfAborted();
        if (fresh) return false;
        const session = await loadAuthorized(store, lock, authorize, request, options.availableTools, 'discard');
        if (!session) return false;
        await applyPlan(request, session);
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
