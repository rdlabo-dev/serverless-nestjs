import { publicUsage, type Usage } from './turn.js';
import { descriptionOf, pairedDescription } from '../tools/contract.js';
import { needsOwner } from '../tools/collection.js';
import { operationReceipt } from '../tools/receipt.js';
import { required, delegated, toolAvailability, toolEntries, type ToolOperation } from '../tools/registry.js';
import type { bindOperation } from '../tools/define.js';
import { recentWindow, type Conversation } from '../context/conversation.js';
import { defaultReadSteps } from '../loop/generation.js';
import { observeRun } from '../conversation/run.js';
import type { Observer as EventObserver } from '../conversation/event-types.js';
import { rethrowCause } from '../usage/settlement.js';
import type { ThreadExecution } from './conversation.js';
import { checkNoRequest, checkHostAccess, snapshotPlan } from './admission.js';
import { agentError } from '../transport/errors.js';
import { threadText, threadMethods, type ThreadAccess } from '../conversation/thread.js';
import type { ThreadStore } from '../conversation/thread-store.js';
import { checkBudget } from '../usage/limits.js';
import { budgetExceeded, tokenAllowance, type TokenAllowance, type TurnAccounting } from '../usage/budget.js';
import { observations } from '../tools/reads.js';
import type { Fact, Observer } from '../tools/reads.js';
import { accountStore, type AssistantStorage, conversationQueue, prepareDialogue } from '../conversation/store.js';
import type { ConversationStore } from '../conversation/store.js';
import { compactionThresholds, type Memory, type CompactionOptions, type Checkpoint } from '../context/compaction.js';
import { isOperation, type ReadTool } from '../tools/terminal.js';
import { answerRead, checkReads, isRead, evidenceInstructions } from '../tools/reads.js';
import { isBuiltinReply, replyTools } from '../tools/replies.js';
import type { TextReply } from '../tools/replies.js';
import { checkDelivery, acceptsEvents, deliver, type Delivery, type Progress } from '../transport/delivery.js';
import { requestMessage } from '../transport/http.js';
import { prepareStructured, structuredRuntime } from './structured.js';
import type { Tier } from '../routing/route-model.js';
import type { ConnectedPlan, StructuredProvider, StructuredPreset } from './structured.js';

type Context = Observer & { progress?: Progress; context?: object };

type BoundPlan<Reply extends object> = Omit<
  ConnectedPlan<Reply | Response, Context>,
  'context' | 'onProgress' | 'unavailable' | 'aborted' | 'exhausted'
> & {
  threads?: ThreadStore;
  exhausted?(reason?: 'budget'): Reply | Response;
  unavailable?(): Reply | Response;
};

/** A full turn plan: connection, tools, memory, routing and replies for `createStructuredAgent`. */
export type ResponsePlan<Reply extends object> = Omit<BoundPlan<Reply>, 'budget'> & {
  recentCount?: number;
  onEvent?: EventObserver;
  /** Shared persistence supplying `conversations`, `usage` and `modelHistory` in one place. */
  storage?: AssistantStorage;
  /** Applies to stored conversations and threads. Prepacked memory is planned by its owner. */
  compaction?: CompactionOptions;
  /** Per-turn admission: a reserved grant or `{ limitTokens, usedTokens? }` allowance. */
  budget?: BoundPlan<Reply>['budget'] | TokenAllowance;
};

// Resolve storage and the shared allowance here. Each turn reserves and settles its own usage.
function bindBudget<R extends object>(plan: ResponsePlan<R>, perRequest = false): BoundPlan<R> {
  const { budget, storage, ...rest } = plan;
  if (perRequest) checkRequestBudget({ budget, storage });
  else checkBudget(budget);
  return {
    ...rest,
    threads: rest.threads ?? storage?.conversations,
    modelHistory: rest.modelHistory ?? storage?.modelHistory,
    budget: budget && ('reserve' in budget ? budget : tokenAllowance(accountStore(budget, storage))),
  };
}

function checkRequestBudget({ budget, storage }: Pick<ResponsePlan<object>, 'budget' | 'storage'>) {
  checkBudget(budget);
  if (budget && !('reserve' in budget) && !storage?.usage && !budget.store && budget.usedTokens === undefined)
    throw new TypeError('Per-request budgets require a shared store or current usedTokens');
}

/** A plan for plain-text replies: the built-in reply tools plus optional evidence reads. */
export type TextPlan = Omit<
  ResponsePlan<TextReply>,
  'tools' | 'required' | 'branches' | 'routes' | 'directReads' | 'answerTools' | 'memory'
> & {
  /** Host-authorized operations. Only reads may be selected before generation. */
  tools?: readonly ReadTool[] | Record<string, ToolOperation<object, false>>;
  /** Conversation memory: a packed envelope or a store scoped to the conversation. */
  memory?: Memory | ConversationStore;
  required?: never;
  routes?: never;
  branches?: never;
  directReads?: never;
  answerTools?: never;
};

interface Outcome<Reply extends object, U = TurnAccounting['usage']> extends TurnAccounting<U> {
  denied?: boolean;
  maxStepsReached?: boolean;
  /** Accepted reply or a `Response` to forward on denial or failure. */
  reply: Reply | Response;
  /** Reviewed summary covering earlier turns; persist with the conversation. */
  checkpoint: Checkpoint | undefined;
}

export type StructuredResult<Reply extends object> = Outcome<Reply, Usage>;

export interface StructuredAgent<Reply extends object> extends ThreadAccess<Reply> {
  /** Run one turn and return the typed reply with usage and balance. */
  ask(question: string, signal?: AbortSignal): Promise<StructuredResult<Reply>>;
  run(question: string, options?: { signal?: AbortSignal; context?: object }): Promise<StructuredResult<Reply>>;
  /** Serve a `POST {message}` request as JSON or, on an `Accept: text/event-stream` request, SSE. */
  handle(request: Request, options?: Omit<Delivery, 'signal'> & { message?: string; context?: object }): Promise<Response>;
}

export function isTextPlan<R extends object>(plan: ResponsePlan<R> | TextPlan): plan is TextPlan {
  if (!Array.isArray(plan.tools)) return true;
  if (!plan.tools.length && plan.memory && 'load' in plan.memory) return true;
  if (!plan.tools.some(isRead)) return false;
  if (!plan.tools.every(isRead)) throw new TypeError('Do not mix terminal tools and evidence reads');
  return true;
}

type PresetPlan<P> = Omit<P, 'provider' | 'models'> & {
  provider: StructuredPreset;
  models?: Partial<Record<Tier, string>>;
};

export function resolveModels(
  provider: StructuredProvider,
  overrides?: Partial<Record<Tier, string>>,
): Record<Tier, string> {
  const { routine, reasoning, advanced } = { ...provider.models, ...overrides };
  if (!routine?.trim() || !reasoning?.trim() || !advanced?.trim()) throw new TypeError('Missing structured models');
  return { routine, reasoning, advanced };
}

export function createStructuredAgent(plan: TextPlan | PresetPlan<TextPlan>): StructuredAgent<TextReply>;
export function createStructuredAgent<Reply extends object>(
  plan: ResponsePlan<Reply> | PresetPlan<ResponsePlan<Reply>>,
): StructuredAgent<Reply>;
export function createStructuredAgent<Reply extends object>(
  options: TextPlan | PresetPlan<TextPlan> | ResponsePlan<Reply> | PresetPlan<ResponsePlan<Reply>>,
) {
  const plan = snapshotPlan(options);
  return resolveResponse<Reply>({ ...plan, models: resolveModels(plan.provider, plan.models) });
}

function resolveResponse<Reply extends object>(plan: ResponsePlan<Reply> | TextPlan) {
  checkNoRequest(plan);
  if (!isTextPlan(plan)) return bindPlan(plan);
  const { catalog, availableTools } = structuredTools(plan.tools);
  const { settings, store } = textPlan(plan, catalog);
  return bindPlan(settings, store, availableTools);
}

function structuredTools(tools: TextPlan['tools']) {
  if (tools === undefined || Array.isArray(tools))
    return { catalog: (tools ?? []) as readonly ReadTool[], availableTools: undefined };
  const entries = { ...tools } as Record<string, ToolOperation<object, false>>;
  if (needsOwner(entries)) throw new TypeError('Catalog tools require an owner');
  const catalog = toolEntries(entries).map(({ entry, operation }) => {
    if (entry[required] !== undefined) throw new TypeError('Tool permissions require auth');
    if (entry[delegated] || !operation) throw new TypeError('Expected a standalone portable tool');
    return operation;
  });
  return { catalog, availableTools: toolAvailability(entries) };
}

export function textPlan(
  plan: TextPlan,
  catalog: readonly ReturnType<typeof bindOperation>[],
): {
  settings: ResponsePlan<TextReply> & { defaultSteps?: number };
  store?: ConversationStore;
} {
  if (
    plan.required !== undefined ||
    plan.routes !== undefined ||
    plan.branches !== undefined ||
    plan.directReads !== undefined ||
    plan.answerTools !== undefined
  )
    throw new TypeError('Supply an explicit tool list when configuring routes');
  const { tools } = replyTools({ maxLength: plan.maxAnswerLength });
  checkReads(catalog);
  const reads: ReadTool[] = [];
  const operations: ResponsePlan<TextReply>['tools'][number][] = [];
  for (const tool of catalog) {
    if (isRead(tool)) {
      reads.push(tool);
      continue;
    }
    const execute = tool.execute;
    if (!execute || !isOperation(tool)) throw new TypeError('Expected a declared action or proposal: ' + tool.name);
    // Writes end the turn. Never expose private handler results in HTTP or history.
    operations.push({
      ...('confirmation' in tool ? { confirmation: true } : { presentation: true }),
      name: tool.name,
      description: tool.description,
      ...(pairedDescription in tool && { [pairedDescription]: descriptionOf(tool) }),
      parameters: tool.parameters,
      strict: tool.strict,
      validate: tool.validate,
      async execute(call, context) {
        const result = await execute(call, {
          progress: context.progress,
          abortSignal: context.abortSignal,
          context: context.context,
        });
        const message = operationReceipt(result);
        return message ? { message } : undefined;
      },
    });
  }
  const lookups = reads.map(answerRead);
  const { memory, ...rest } = plan;
  const store = memory && 'load' in memory ? memory : undefined;
  if (store && (plan.dialogue || plan.visibleTurnIds))
    throw new TypeError('Choose a conversation store or explicit dialogue');
  return {
    settings: {
      ...rest,
      memory: memory && !('load' in memory) ? memory : undefined,
      ...(reads.length && {
        defaultSteps: defaultReadSteps,
        instructions: [plan.instructions, evidenceInstructions].filter(Boolean).join(' '),
        directReads: { tools: lookups },
      }),
      tools: plan.tools !== undefined && !catalog.length ? [] : [...tools, ...lookups, ...operations],
    },
    store,
  };
}

export function responseRunner<Reply extends object>(
  settings: ResponsePlan<Reply> & { defaultSteps?: number },
  store?: ConversationStore,
  reviewer?: StructuredPreset,
  availableTools?: (context?: object, allowed?: readonly string[]) => readonly string[],
) {
  const compaction = compactionThresholds(settings.compaction);
  const plan = bindBudget(settings);
  const prepared = prepareStructured(plan, reviewer);
  const count = recentWindow(settings.recentCount);

  type Execution = ThreadExecution & { progress?: Progress };
  async function run(
    question: string,
    signal?: AbortSignal,
    request: Execution = {},
  ): Promise<Outcome<Reply>> {
    const state = store && !signal?.aborted ? await store.load() : undefined;
    const { result, next } = await runWithState(question, state, signal, request, !!store);
    if (store && next && !signal?.aborted) await store.save(next);
    return result;
  }
  async function runWithState(
    question: string,
    state: Conversation | undefined,
    signal?: AbortSignal,
    request: Execution = {},
    useHistory = true,
  ): Promise<{ result: Outcome<Reply>; next?: Conversation }> {
    const { observation, progress, context, allowance } = request;
    const base = allowance ? { ...plan, budget: allowance } : plan;
    const funded = {
      ...base,
      maxSteps: base.maxSteps ?? (request.limits?.maxSteps === undefined ? settings.defaultSteps : undefined),
      invocationLimits: request.limits,
      outputContract: request.output,
      instructions: request.output
        ? [base.instructions, request.output.instructions].filter(Boolean).join('\n')
        : base.instructions,
    };
    const allowed = availableTools?.(context, request.allowedTools) ?? request.allowedTools;
    const active = allowed
      ? {
          ...funded,
          tools: funded.tools.filter((t) => isBuiltinReply(t) || allowed.includes(t.name)),
          directReads: funded.directReads && {
            tools: funded.directReads.tools.filter((t) => allowed.includes(t.name)),
          },
        }
      : funded;
    if (!useHistory || signal?.aborted)
      return {
        result: await connect<Reply>(active, prepared, progress, undefined, context).ask(
          question,
          signal,
          undefined,
          observation,
        ),
      };
    const { next, ...history } = prepareDialogue(state, question, count, compaction);
    const facts: Fact[] = [...(observation?.journal?.restored ?? [])];
    const result = await connect<Reply>({ ...active, ...history }, prepared, progress, facts, context).ask(
      question,
      signal,
      undefined,
      observation,
    );
    const { reply, usage, checkpoint } = result;
    if (!(reply instanceof Response) && !signal?.aborted && usage.calls.length > 0 && !usage.budgetStopped) {
      return { result, next: next(threadText(reply), checkpoint, facts) };
    }
    return { result };
  }
  const invoke = (message: string, signal?: AbortSignal, request: Execution = {}) =>
    observeRun(settings.onEvent, signal, async (observation) => ({
      ...(await run(message, signal, { ...request, observation })),
      runId: observation.runId,
    })).catch(rethrowCause);
  return {
    plan,
    invoke,
    runWithState,
    recentCount: count,
    supportsMaxOutputTokens: !!prepared.limitedModels || plan.provider.supportsMaxOutputTokens === true,
  };
}

function bindPlan<Reply extends object>(
  settings: ResponsePlan<Reply>,
  store?: ConversationStore,
  availableTools?: (context?: object, allowed?: readonly string[]) => readonly string[],
): StructuredAgent<Reply> {
  const { plan, invoke: run, runWithState } = responseRunner(settings, store, undefined, availableTools);
  const enqueue = conversationQueue(store);
  function submit(question: string, options: { signal?: AbortSignal; context?: object } = {}) {
    checkHostAccess(options);
    const { signal, context } = options;
    if (signal !== undefined && typeof signal?.throwIfAborted !== 'function')
      throw new TypeError('Expected an AbortSignal');
    return enqueue(async () => {
      const result = await run(question, signal, { context });
      return { ...result, usage: publicUsage(result.usage) };
    });
  }
  return {
    ...threadMethods<Reply>(
      plan.threads,
      !!(store || plan.memory || plan.dialogue || plan.visibleTurnIds),
      (message, memory, signal, observation, context) =>
        runWithState(message, memory, signal, { observation, context }).catch(rethrowCause),
      settings.onEvent,
    ),
    run: submit,
    ask: (question, signal) => submit(question, { signal }),
    handle(request: Request, options: Omit<Delivery, 'signal'> & { message?: string; context?: object } = {}) {
      checkDelivery(options);
      return enqueue(async (hold) => {
        const { message, context, ...delivery } = options;
        const question = await requestMessage(request, message);
        if (question instanceof Response) return question;
        return deliver(
          (signal, progress) => run(question, signal, { progress, context }),
          {
            ...delivery,
            stream: delivery.stream ?? acceptsEvents(request),
            signal: request.signal,
            defer(done) {
              hold(done);
              delivery.defer?.(done);
            },
          },
          !!store,
        );
      });
    },
  };
}

function connect<Reply extends object>(
  plan: BoundPlan<Reply>,
  prepared: ReturnType<typeof prepareStructured>,
  progress?: Progress,
  facts?: Fact[],
  context?: object,
) {
  return structuredRuntime<Reply | Response, Context>(
    {
      ...plan,
      context: { progress, [observations]: facts, context: context },
      onProgress: progress,
      aborted: () => agentError('cancelled'),
      exhausted: plan.exhausted ?? ((reason) => (reason === 'budget' ? budgetExceeded() : agentError('exhausted'))),
      unavailable: plan.unavailable ?? (() => agentError('unavailable')),
    },
    prepared,
  );
}

// Send only the application reply and checkpoint. Model traffic and metering
// stay server-side. A denial before the first progress event keeps its status.
/** Run a `ResponsePlan`/`TextPlan` once: classify, infer, review and return the typed reply or an error `Response`. */
export async function structuredResponse<Reply extends object>(
  question: string,
  plan: ResponsePlan<Reply>,
  delivery: Delivery = {},
): Promise<Response> {
  checkDelivery(delivery);
  plan = snapshotPlan(plan);
  checkNoRequest(plan);
  const bound = bindBudget(plan, true);
  return deliver(
    (signal, progress) =>
      observeRun(plan.onEvent, signal, (obs) =>
        connect(bound, prepareStructured(bound), progress).ask(question, signal, undefined, obs),
      ).catch(rethrowCause),
    delivery,
    false,
  );
}

// The host owns the authenticated turn. handleAssistant supplies the provider.
/** A `ResponsePlan` built per request by `configure` — the user message plus the authorized turn. */
export type RequestPlan<Reply extends object> = Omit<ResponsePlan<Reply>, 'provider'> & { message: string };
/** A `TextPlan` built per request. */
export type TextRequestPlan = Omit<TextPlan, 'provider'> & { message: string };

export interface AssistantHandlerOptions<Input, Reply extends object = object> extends Omit<Delivery, 'signal'> {
  /** Wire schema validating the request body before anything runs. */
  schema: { safeParse(value: unknown): { success: false } | { success: true; data: Input } };
  /** Connection; `undefined` answers `unavailable` without inference. */
  provider: StructuredProvider | undefined;
  /** Admission gate after validation — rate limiting belongs here. */
  allow?(): Promise<boolean>;
  /** Override the default `invalid_request`, `unavailable` and `rate_limited` messages. */
  errors?: { invalid?: string; unavailable?: string; limited?: string };
  /**
   * Build the authorized plan from validated input — never spread the request into it.
   * Return a ready `Response` for an immediate reply.
   */
  configure(input: Input): Promise<Response | RequestPlan<Reply> | TextRequestPlan>;
}

export async function requestBody(request: Request, invalid?: string): Promise<unknown> {
  if (request.method !== 'POST') return agentError('method_not_allowed');
  try {
    return await request.json();
  } catch {
    return agentError('invalid_request', invalid);
  }
}

export async function admitRequest<Input, Reply extends object>(
  body: unknown,
  options: AssistantHandlerOptions<Input, Reply>,
): Promise<Response | { message: string; settings: ResponsePlan<Reply> | TextPlan }> {
  const { schema, provider, allow, errors, configure } = options;
  const unavailable = () => agentError('unavailable', errors?.unavailable);
  const result = schema.safeParse(body);
  if (!result.success) return agentError('invalid_request', errors?.invalid);
  if (!provider) return unavailable();
  if (allow !== undefined && (typeof allow !== 'function' || (await allow.call(options)) !== true))
    return agentError('rate_limited', errors?.limited);
  const config = await configure.call(options, result.data);
  if (config instanceof Response) return config;
  const { message, ...plan } = snapshotPlan(config);
  if (typeof message !== 'string' || !message.trim()) return agentError('invalid_request', errors?.invalid);
  checkRequestBudget(plan);
  return { message, settings: { unavailable, ...plan, provider } };
}

// Bind an application's wire schema and authenticated configuration to the
// same delivery path as createStructuredAgent. Never spread a request into a plan.
/** Serve a `POST` request against `AssistantHandlerOptions` — validates the body, applies `allow`, then runs the configured plan. */
export async function handleAssistant<Input, Reply extends object = object>(
  request: Request,
  options: AssistantHandlerOptions<Input, Reply>,
): Promise<Response> {
  checkDelivery(options);
  const { schema, provider, allow, errors, configure, ...delivery } = options;
  const body = await requestBody(request, errors?.invalid);
  if (body instanceof Response) return body;
  const admitted = await admitRequest(body, options);
  if (admitted instanceof Response) return admitted;
  return resolveResponse<Reply>(admitted.settings).handle(request, { ...delivery, message: admitted.message });
}
