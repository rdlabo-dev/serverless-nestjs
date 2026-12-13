import { rethrowCause } from '../usage/settlement.js';
import type { ThreadExecution } from './conversation.js';
import { checkNoRequest, snapshotPlan } from './admission.js';
import { modelHistory } from '../routing/outcomes.js';
import { assistantError, streamError } from '../transport/errors.js';
import { threadText, threadMethods, type ThreadAccess, type ThreadStore } from '../conversation/thread.js';
import { checkBudget } from '../usage/limits.js';
import { budgetExceeded, tokenAllowance, type TokenAllowance, type TurnAccounting } from '../usage/budget.js';
import { observations } from '../tools/reads.js';
import type { Fact, Observer } from '../tools/reads.js';
import { accountStore, type AssistantStorage, conversationQueue, loadDialogue } from '../conversation/store.js';
import type { ConversationStore } from '../conversation/store.js';
import { compactionThresholds, type Memory, type CompactionOptions, type Checkpoint } from '../context/compaction.js';
import type { ReadTool } from '../tools/terminal.js';
import { answerRead, checkReads, isRead, evidenceInstructions } from '../tools/reads.js';
import { isBuiltinReply, replyTools } from '../tools/replies.js';
import type { TextReply } from '../tools/replies.js';
import { requestMessage, replyResponse } from '../transport/http.js';
import { structuredRuntime } from './structured.js';
import type { Tier } from '../routing/route-model.js';
import type { ConnectedPlan, StructuredProvider, StructuredPreset } from './structured.js';

type Progress = (stage: string, detail?: string) => Promise<void>;
type Context = Observer & { progress?: Progress; experimental_context?: object };

type BoundPlan<Reply extends object> = Omit<
  ConnectedPlan<Reply | Response, Context>,
  'context' | 'onProgress' | 'unavailable' | 'aborted' | 'exhausted'
> & {
  threads?: ThreadStore;
  exhausted?(reason?: 'budget'): Reply | Response;
  unavailable?(): Reply | Response;
};

/** A full turn plan: connection, tools, memory, routing and replies for `createResponseAssistant`. */
export type ResponsePlan<Reply extends object> = Omit<BoundPlan<Reply>, 'budget'> & {
  /** Shared persistence supplying `conversations`, `usage` and `modelHistory` in one place. */
  storage?: AssistantStorage;
  /** Applies to stored conversations and threads. Prepacked memory is planned by its owner. */
  compaction?: CompactionOptions;
  /** Per-turn admission: a reserved grant or `{ limitTokens, usedTokens? }` allowance. */
  budget?: BoundPlan<Reply>['budget'] | TokenAllowance;
};

// Connect once per assistant, even when each turn builds a fresh transport
// to carry its own abort signal, progress callback and conversation state.
function bindBudget<R extends object>(plan: ResponsePlan<R>): BoundPlan<R> {
  const { budget, storage, ...rest } = plan;
  checkBudget(budget);
  return {
    ...rest,
    threads: rest.threads ?? storage?.conversations,
    modelHistory: rest.modelHistory ?? storage?.modelHistory ?? (budget ? undefined : modelHistory()),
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
  /** Authorized side-effect-free reads Jev may select before generation. */
  tools?: readonly ReadTool[];
  /** Conversation memory: a packed envelope or a store scoped to the conversation. */
  memory?: Memory | ConversationStore;
  required?: never;
  routes?: never;
  branches?: never;
  directReads?: never;
  answerTools?: never;
};

interface Delivery {
  signal?: AbortSignal;
  stream?: boolean;
  defer?(completion: Promise<void>): void;
  errorStatus?(error: unknown): number;
}

// Streams require an explicit Accept entry. Wildcards alone keep JSON.
function acceptsEvents(request: Request) {
  const entries = (request.headers.get('accept') ?? '')
    .toLowerCase()
    .split(',')
    .map((part, index) => {
      const [type, ...params] = part.split(';').map((value) => value.trim());
      const weight = params.find((value) => value.startsWith('q='));
      const q = weight === undefined ? 1 : Number(weight.slice(2));
      return { type, index, q: q >= 0 && q <= 1 ? q : 0 };
    });
  const events = entries.find((entry) => entry.type === 'text/event-stream');
  if (!events?.q) return false;
  const json =
    entries.find((entry) => entry.type === 'application/json') ??
    entries.find((entry) => entry.type === 'application/*') ??
    entries.find((entry) => entry.type === '*/*');
  return !json || events.q > json.q || (events.q === json.q && events.index < json.index);
}

export interface StructuredResult<Reply extends object> extends TurnAccounting {
  denied?: boolean;
  maxStepsReached?: boolean;
  /** Accepted reply or a `Response` to forward on denial or failure. */
  reply: Reply | Response;
  /** Reviewed summary covering earlier turns; persist with the conversation. */
  checkpoint: Checkpoint | undefined;
}

export interface StructuredAssistant<Reply extends object> extends ThreadAccess<Reply> {
  /** Run one turn and return the typed reply with usage and balance. */
  ask(question: string, signal?: AbortSignal): Promise<StructuredResult<Reply>>;
  /** Serve a `POST {message}` request as JSON or, on an `Accept: text/event-stream` request, SSE. */
  handle(request: Request, options?: Omit<Delivery, 'signal'> & { message?: string }): Promise<Response>;
}

function isTextPlan<R extends object>(plan: ResponsePlan<R> | TextPlan): plan is TextPlan {
  if (plan.tools === undefined) return true;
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

export function createResponseAssistant(plan: TextPlan | PresetPlan<TextPlan>): StructuredAssistant<TextReply>;
export function createResponseAssistant<Reply extends object>(
  plan: ResponsePlan<Reply> | PresetPlan<ResponsePlan<Reply>>,
): StructuredAssistant<Reply>;
export function createResponseAssistant<Reply extends object>(
  options: TextPlan | PresetPlan<TextPlan> | ResponsePlan<Reply> | PresetPlan<ResponsePlan<Reply>>,
) {
  const plan = snapshotPlan(options);
  return resolveResponse<Reply>({ ...plan, models: resolveModels(plan.provider, plan.models) });
}

function resolveResponse<Reply extends object>(plan: ResponsePlan<Reply> | TextPlan) {
  checkNoRequest(plan);
  if (!isTextPlan(plan)) return bindPlan(plan);
  const { settings, store } = textPlan(plan);
  return bindPlan(settings, store);
}

export function textPlan(
  plan: TextPlan,
  operations: ResponsePlan<TextReply>['tools'] = [],
): { settings: ResponsePlan<TextReply>; store?: ConversationStore } {
  if (
    plan.required !== undefined ||
    plan.routes !== undefined ||
    plan.branches !== undefined ||
    plan.directReads !== undefined ||
    plan.answerTools !== undefined
  )
    throw new TypeError('Supply an explicit tool list when configuring routes');
  const { tools } = replyTools({ maxLength: plan.maxAnswerLength });
  const reads = plan.tools ?? [];
  checkReads(reads);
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
        maxSteps: plan.maxSteps ?? 5,
        instructions: [plan.instructions, evidenceInstructions].filter(Boolean).join(' '),
        directReads: { tools: lookups },
      }),
      tools: plan.tools?.length === 0 ? [] : [...tools, ...lookups, ...operations],
    },
    store,
  };
}

export function responseRunner<Reply extends object>(settings: ResponsePlan<Reply>, store?: ConversationStore) {
  const compaction = compactionThresholds(settings.compaction);
  const plan = bindBudget(settings);

  async function run(
    question: string,
    signal?: AbortSignal,
    request: ThreadExecution & { store?: ConversationStore; progress?: Progress } = {},
  ): Promise<StructuredResult<Reply>> {
    const { store: memory = store, emit, progress, context, allowance } = request;
    const funded = allowance
      ? { ...plan, budget: allowance, modelHistory: settings.modelHistory ?? settings.storage?.modelHistory }
      : plan;
    const allowed = request.allowedTools;
    const active = allowed
      ? {
          ...funded,
          tools: funded.tools.filter((t) => isBuiltinReply(t) || allowed.includes(t.name)),
          directReads: funded.directReads && {
            tools: funded.directReads.tools.filter((t) => allowed.includes(t.name)),
          },
        }
      : funded;
    if (!memory || signal?.aborted)
      return connect<Reply>(active, progress, undefined, context).ask(question, signal, emit);
    const { save, ...history } = await loadDialogue(memory, question, compaction);
    const facts: Fact[] = [];
    const result = await connect<Reply>({ ...active, ...history }, progress, facts, context).ask(
      question,
      signal,
      emit,
    );
    const { reply, usage, checkpoint } = result;
    if (!(reply instanceof Response) && !signal?.aborted && usage.samples.length > 0 && !usage.budgetStopped) {
      await save(threadText(reply), checkpoint, facts);
    }
    return result;
  }
  return { plan, run };
}

function bindPlan<Reply extends object>(
  settings: ResponsePlan<Reply>,
  store?: ConversationStore,
): StructuredAssistant<Reply> {
  const { plan, run: execute } = responseRunner(settings, store);
  const run = (...args: Parameters<typeof execute>) => execute(...args).catch(rethrowCause);
  const enqueue = conversationQueue(store);
  return {
    ...threadMethods<Reply>(
      plan.threads,
      !!(store || plan.memory || plan.dialogue || plan.visibleTurnIds),
      (message, memory, signal, emit) => run(message, signal, { store: memory, emit }),
    ),
    ask(question: string, signal?: AbortSignal): Promise<StructuredResult<Reply>> {
      return enqueue(() => run(question, signal));
    },
    handle(request: Request, options: Omit<Delivery, 'signal'> & { message?: string } = {}) {
      return enqueue(async (hold) => {
        const { message, ...delivery } = options;
        const question = await requestMessage(request, message);
        if (question instanceof Response) return question;
        return deliver(
          (signal, progress) => run(question, signal, { progress }),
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

function connect<Reply extends object>(plan: BoundPlan<Reply>, progress?: Progress, facts?: Fact[], context?: object) {
  return structuredRuntime<Reply | Response, Context>({
    ...plan,
    context: { progress, [observations]: facts, experimental_context: context },
    onProgress: progress,
    aborted: () => assistantError('cancelled'),
    exhausted: plan.exhausted ?? ((reason) => (reason === 'budget' ? budgetExceeded() : assistantError('exhausted'))),
    unavailable: plan.unavailable ?? (() => assistantError('unavailable')),
  });
}

// Send only the application reply and checkpoint. Model traffic and metering
// stay server-side. A denial before the first progress event keeps its status.
/** Run a `ResponsePlan`/`TextPlan` once: classify, infer, review and return the typed reply or an error `Response`. */
export async function structuredResponse<Reply extends object>(
  question: string,
  plan: ResponsePlan<Reply>,
  delivery: Delivery = {},
): Promise<Response> {
  plan = snapshotPlan(plan);
  checkNoRequest(plan);
  checkRequestBudget(plan);
  const bound = bindBudget(plan);
  return deliver(
    (signal, progress) => connect(bound, progress).ask(question, signal).catch(rethrowCause),
    delivery,
    false,
  );
}

async function deliver(
  run: (
    signal?: AbortSignal,
    progress?: Progress,
  ) => Promise<{ reply: object; checkpoint?: Checkpoint } & TurnAccounting>,
  delivery: Delivery,
  privateMemory: boolean,
) {
  async function complete(signal?: AbortSignal, progress?: Progress) {
    const result = await run(signal, progress);
    const { reply, checkpoint } = result;
    if (reply instanceof Response) return reply;
    if (privateMemory) return replyResponse(reply, result);
    const body =
      reply && typeof reply === 'object' && !Array.isArray(reply) ? { ...reply, checkpoint } : { reply, checkpoint };
    return replyResponse(body, result);
  }
  if (!delivery.stream) return complete(delivery.signal);
  const abort = new AbortController();
  const signal = delivery.signal ? AbortSignal.any([delivery.signal, abort.signal]) : abort.signal;
  const encoder = new TextEncoder();
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  let open!: (response: Response) => void;
  const started = new Promise<Response>((resolve) => {
    open = resolve;
  });
  function event(name: string, value: string) {
    if (abort.signal.aborted) return;
    const lines = value.replace(/\r\n|\r|\n/g, '\ndata: ');
    output?.enqueue(encoder.encode('event: ' + name + '\ndata: ' + lines + '\n\n'));
  }
  const work = complete(signal, async (stage, detail) => {
    if (!output) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller;
        },
        cancel() {
          abort.abort();
        },
      });
      open(
        new Response(body, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store, no-transform',
            'Content-Encoding': 'identity',
          },
        }),
      );
    }
    event('progress', detail === undefined ? stage : JSON.stringify({ stage, detail }));
  });
  const response = await Promise.race([started, work]);
  if (output) {
    const sending = work
      .then(async (result) => {
        if (result.ok) event('reply', await result.text());
        else event('error', streamError(result.status, result));
      })
      .catch((error) => {
        if (!abort.signal.aborted) event('error', streamError(delivery.errorStatus?.(error) ?? 500));
      })
      .finally(() => {
        if (!abort.signal.aborted) output?.close();
      });
    delivery.defer?.(sending);
  }
  return response;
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

// Bind an application's wire schema and authenticated configuration to the
// same delivery path as createResponseAssistant. Never spread a request into a plan.
/** Serve a `POST` request against `AssistantHandlerOptions` — validates the body, applies `allow`, then runs the configured plan. */
export async function handleAssistant<Input, Reply extends object = object>(
  request: Request,
  options: AssistantHandlerOptions<Input, Reply>,
): Promise<Response> {
  const { schema, provider, allow, errors, configure, ...delivery } = options;
  const unavailable = () => assistantError('unavailable', errors?.unavailable);
  if (request.method !== 'POST') return assistantError('method_not_allowed');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return assistantError('invalid_request', errors?.invalid);
  }
  const result = schema.safeParse(body);
  if (!result.success) return assistantError('invalid_request', errors?.invalid);
  if (!provider) return unavailable();
  if (allow !== undefined && (typeof allow !== 'function' || (await allow.call(options)) !== true))
    return assistantError('rate_limited', errors?.limited);
  const config = await configure.call(options, result.data);
  if (config instanceof Response) return config;
  const { message, ...plan } = snapshotPlan(config);
  checkRequestBudget(plan);
  return resolveResponse<Reply>({ unavailable, ...plan, provider }).handle(request, { ...delivery, message });
}
