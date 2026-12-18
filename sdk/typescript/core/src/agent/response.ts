import { publicUsage } from './turn.js';
import type { TurnAccounting, Usage } from '../types/result.js';
import { descriptionOf, pairedDescription } from '../tools/contract.js';
import { needsOwner } from '../tools/collection.js';
import { operationReceipt } from '../tools/receipt.js';
import { toolAvailability } from '../tools/access.js';
import { delegated, toolEntries, type ToolOperation } from '../tools/registry.js';
import type { bindOperation } from '../tools/define.js';
import { recentWindow, type Conversation } from '../context/conversation.js';
import { observeRun } from '../conversation/run.js';
import type { Observer as EventObserver } from '../types/events.js';
import { rethrowCause } from '../usage/settlement.js';
import type { ThreadExecution } from '../types/runtime.js';
import { checkNoRequest, snapshotPlan } from './admission.js';
import { agentError } from '../transport/errors.js';
import { threadText, threadMethods, type ThreadAccess } from '../conversation/thread.js';
import type { ThreadStore } from '../conversation/thread-store.js';
import { checkBudget } from '../usage/limits.js';
import { budgetExceeded, tokenAllowance, type TokenAllowance } from '../usage/budget.js';
import { observations } from '../tools/reads.js';
import type { Fact, Observer } from '../tools/reads.js';
import { accountStore, type AssistantStorage, conversationQueue, prepareDialogue } from '../conversation/store.js';
import type { ConversationStore } from '../conversation/store.js';
import { compactionThresholds, type Memory, type CompactionOptions, type Checkpoint } from '../context/compaction.js';
import { isOperation } from '../tools/terminal.js';
import type { ReadTool } from '../types/tool.js';
import { answerRead, checkReads, isRead, evidenceInstructions } from '../tools/reads.js';
import { isBuiltinReply, replyTools } from '../tools/replies.js';
import type { TextReply } from '../tools/replies.js';
import { checkDelivery, acceptsEvents, deliver, type Delivery, type Progress } from '../transport/delivery.js';
import { requestMessage } from '../transport/http.js';
import { prepareStructured, structuredRuntime } from './structured.js';
import type { Tier } from '../types/provider.js';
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
function bindBudget<R extends object>(plan: ResponsePlan<R>): BoundPlan<R> {
  const { budget, storage, ...rest } = plan;
  return {
    ...rest,
    threads: rest.threads ?? storage?.conversations,
    modelHistory: rest.modelHistory ?? storage?.modelHistory,
    budget: responseBudget({ budget, storage }),
  };
}

function responseBudget<R extends object>({ budget, storage }: Pick<ResponsePlan<R>, 'budget' | 'storage'>) {
  checkBudget(budget);
  return budget && ('reserve' in budget ? budget : tokenAllowance(accountStore(budget, storage)));
}

/** A plan for plain-text replies: the built-in reply tools plus optional evidence reads. */
export type TextPlan = Omit<ResponsePlan<TextReply>, 'tools' | 'required' | 'directReads' | 'memory'> & {
  /** Host-authorized operations. Only reads may be selected before generation. */
  tools?: readonly ReadTool[] | Record<string, ToolOperation<object>>;
  /** Conversation memory: a packed envelope or a store scoped to the conversation. */
  memory?: Memory | ConversationStore;
  required?: never;
  routes?: never;
  branches?: never;
  directReads?: never;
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
  run(question: string, options?: { signal?: AbortSignal; context?: object }): Promise<StructuredResult<Reply>>;
  /** Serve a `POST {message}` request as JSON or, on an `Accept: text/event-stream` request, SSE. */
  handle(
    request: Request,
    options?: Omit<Delivery, 'signal'> & { message?: string; context?: object },
  ): Promise<Response>;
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
  const entries = { ...tools } as Record<string, ToolOperation<object>>;
  if (needsOwner(entries)) throw new TypeError('Catalog tools require an owner');
  const catalog = toolEntries(entries).map(({ entry, operation }) => {
    if (entry[delegated] || !operation) throw new TypeError('Expected a standalone portable tool');
    return operation;
  });
  return { catalog, availableTools: toolAvailability(entries) };
}

export function textPlan(
  plan: TextPlan,
  catalog: readonly ReturnType<typeof bindOperation>[],
): {
  settings: ResponsePlan<TextReply>;
  store?: ConversationStore;
} {
  if (plan.required !== undefined || plan.directReads !== undefined)
    throw new TypeError('Unsupported tool selection on a text plan');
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
        instructions: [plan.instructions, evidenceInstructions].filter(Boolean).join(' '),
        directReads: { tools: lookups },
      }),
      tools: plan.tools !== undefined && !catalog.length ? [] : [...tools, ...lookups, ...operations],
    },
    store,
  };
}

export function responseRunner<Reply extends object>(
  settings: ResponsePlan<Reply>,
  store?: ConversationStore,

  availableTools?: (context?: object) => readonly string[],
) {
  const compaction = compactionThresholds(settings.compaction);
  const plan = bindBudget(settings);
  const prepared = prepareStructured(plan);
  const count = recentWindow(settings.recentCount);

  type Execution = ThreadExecution & { progress?: Progress };
  async function run(question: string, signal?: AbortSignal, request: Execution = {}): Promise<Outcome<Reply>> {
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
    tools = plan.tools,
  ): Promise<{ result: Outcome<Reply>; next?: Conversation }> {
    const { observation, progress, context, allowance } = request;
    if (allowance && !('maxOutputTokens' in allowance))
      throw new TypeError('Response reservations require maxOutputTokens');
    const base = allowance ? { ...plan, budget: allowance } : plan;
    const allowed = request.activeNames ?? availableTools?.(context);
    const directReads =
      allowed && base.directReads
        ? { tools: base.directReads.tools.filter(t => allowed.includes(t.name)) }
        : base.directReads;
    const active = {
      ...base,
      tools: allowed ? tools.filter(t => isBuiltinReply(t) || allowed.includes(t.name)) : tools,
      directReads,
      invocationLimits: request.limits,
      outputContract: request.output,
      instructions:
        [[request.instructions, base.instructions].filter(Boolean).join(' '), request.output?.instructions]
          .filter(Boolean)
          .join('\n') || undefined,
    };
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
  function invoke(message: string, signal?: AbortSignal, request: Execution = {}) {
    return observeRun(settings.onEvent, signal, async observation => ({
      ...(await run(message, signal, { ...request, observation })),
      runId: observation.runId,
    })).catch(rethrowCause);
  }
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
  availableTools?: (context?: object) => readonly string[],
): StructuredAgent<Reply> {
  const { plan, invoke: run, runWithState } = responseRunner(settings, store, availableTools);
  const enqueue = conversationQueue(store);
  const fixedNames = availableTools ? undefined : plan.tools.map(tool => tool.name).sort();
  function submit(question: string, options: { signal?: AbortSignal; context?: object } = {}) {
    checkDelivery(options);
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
      (message, memory, signal, observation, context, activeNames) =>
        runWithState(message, memory, signal, { observation, context, activeNames }).catch(rethrowCause),
      settings.onEvent,
      availableTools ?? (() => fixedNames!),
    ),
    run: submit,
    handle(request: Request, options: Omit<Delivery, 'signal'> & { message?: string; context?: object } = {}) {
      checkDelivery(options);
      return enqueue(async hold => {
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
      exhausted: plan.exhausted ?? (reason => (reason === 'budget' ? budgetExceeded() : agentError('exhausted'))),
      unavailable: plan.unavailable ?? (() => agentError('unavailable')),
    },
    prepared,
  );
}
