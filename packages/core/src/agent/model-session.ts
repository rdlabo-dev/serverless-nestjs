import { turnProgress } from '../loop/progress.js';
import { attach } from '../providers/ai-sdk/media.js';
import { currentPages, pageBudget } from '../context/page-evidence.js';
import { lookup, isRead } from '../tools/reads.js';
import { compactResult, compressible } from '../context/live-evidence.js';
import { type Observation as RunObservation } from '../conversation/observation.js';
import type { SdkOptions, BoundOptions } from '../tools/contract.js';
import { checkNoRequest, type WithoutRequest } from './admission.js';
import { generateText } from 'ai';
import type { LanguageModel, ModelMessage, Tool, ToolSet } from 'ai';
import { fromAiSdkResult, toModelMessages } from '../providers/ai-sdk/messages.js';
import type { Entry, PackedTurns } from '../context/history.js';
import { jsonBytes } from '../context/outputs.js';
import { recallTurns } from '../context/recall.js';
import type { ContextPolicy } from '../context/recall.js';
import { routeModel } from '../routing/route-model.js';
import type { RoutingPolicy } from '../routing/route-model.js';
import { packTurns, unpackTurns } from '../context/history.js';
import { openSession } from '../conversation/session.js';
import type { AssistantOptions, Session } from '../conversation/session.js';
import { checkCatalog, normalizeTools, recordedTools } from '../providers/ai-sdk/catalog.js';
import type { Inference, Item, ToolCall, TurnTool } from '../loop/turn.js';

// The context supplied to catalog tools: the exact messages sent for the
// step plus the request's abort signal. Matches fromAiSdkTool's context.
export interface ModelContext {
  experimental_context?: object;
  messages: ModelMessage[];
  abortSignal?: AbortSignal;
}

// A catalog tool for the high-level assistant — the shape defineTool
// produces. Entries without `execute` are offered to the model but record
// 'not_offered' when called.
export interface AssistantTool extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute?(call: ToolCall, context: ModelContext): Promise<unknown>;
  // Project the raw result into the facts future inference needs — what the
  // reply actually presented. Without it the whole result is retained.
  retain?(result: unknown): unknown;
  // App-only data kept on the entry — never rendered into model input.
  references?(result: unknown): unknown;
}

// A ToolSet entry with retention projections attached.
export interface AssistantToolSpec extends BoundOptions {
  tool: Tool & SdkOptions;
  retain?(result: unknown): unknown;
  references?(result: unknown): unknown;
}

// The one inference call, replaceable to bring a custom transport
// (streaming, a provider SDK, a proxy). Receives everything generateText
// would; `step` is the turn's step index. Defaults to generateText on the
// configured model — `model` may be omitted only when infer is set.
export type AssistantInfer = (input: {
  model?: LanguageModel;
  system?: string;
  messages: ModelMessage[];
  tools: ToolSet;
  signal?: AbortSignal;
  step: number;
}) => Promise<Inference>;

// High-level assistant config: the session policies of the core
// Execution defaults for a model-bound assistant.
// Replies are plain strings — use the core API for typed replies.
export interface AiAssistantOptions<T extends object> extends WithoutRequest, AssistantOptions<T, string> {
  /** Fixed model when `routing` is absent. A custom `infer` can run without a model. */
  model?: LanguageModel;
  /** Per-call model selection (tier, escalation signal); `model` is the default. */
  routing?: RoutingPolicy<LanguageModel>;
  /** Bounds and retrieval policy for the packed context the model sees. */
  recall?: Pick<ContextPolicy<Entry<T>, Entry<T>>, 'activeBudget' | 'searchable' | 'subjects' | 'locale'>;
  // Either an AI SDK ToolSet (provider-defined tools pass through; tools
  // with execute run locally) or a catalog of defineTool-style definitions.
  // A map entry may also be {tool, retain, references} — retain projects
  // the result into what later inference needs; references stay app-only.
  tools?: Record<string, (Tool & SdkOptions) | AssistantToolSpec> | readonly AssistantTool[];
  /** Additional AI SDK ToolSet merged with `tools`. */
  sdkTools?: Record<string, (Tool & SdkOptions) | AssistantToolSpec>;
  /** Private server data supplied only to tool execution. */
  context?: object;
  /** System guidance prepended to every step. */
  system?: string;
  /** Maximum generate→tool iterations per send. */
  maxSteps?: number;
  /** `single` rejects multiple local calls. `each` can execute a valid subset. */
  dispatch?: 'single' | 'each';
  /** Cancellation for every generation and tool call in the turn. */
  signal?: AbortSignal;
  // A byte budget for the packed conversation envelope, applied on every
  // send through the pack policy (or the default role-based one) — older
  // turns drop first while structured context stays addressable.
  contextBytes?: number;
  /** Combined byte cap for live tool results in each model input. */
  maxToolOutputBytes?: number;
  /** Replaces the inference call entirely — custom transport, proxy or streaming. */
  infer?: AssistantInfer;
  /** Keep tools available after an answer is rejected following a successful tool result. */
  retryRead?(): boolean;
  /** Approve or reject each proposed tool call or answer; defaults to accepting. */
  review?(proposal: { calls: ToolCall[] } | { answer: unknown }, messages: ModelMessage[]): Promise<boolean>;
  /** Incremental token counts from routing and inference. A send may emit multiple counts. */
  onUsage?(tokens: number): void;
  /** Called once per tool dispatch with the tool name. */
  onTool?(name: string): void;
  /** Reply when inference reports that it is unavailable. */
  unavailable?(): string;
  /** Reply when attempts are exhausted without an accepted result. */
  exhausted?(): string;
  /** Reply when the signal aborts the turn. */
  aborted?(): string;
  /** Format the accepted model answer as a string. */
  answer?(value: unknown): string;
}

export interface AssistantSession<T extends object> {
  /** The restored conversation — persist between sends to keep memory. */
  readonly entries: readonly Entry<T>[];
  /** The latest turn's trajectory: every call, output and answer, in order. */
  readonly items: readonly Item[];
  /** Current entries encoded into the `{messages, observations}` envelope. */
  state(): PackedTurns<T>;
  /** Entries packed under a byte budget. */
  pack(budget: number): PackedTurns<T>;
  /** Send one utterance; sends on one session run in order. */
  send(text?: string, options?: { signal?: AbortSignal; maxSteps?: number }): Promise<string>;
}

// The assistant an app embeds: model, tools and step limits are configured
// once; a session restored from `state` answers each send. The conversation
// is rendered as user/assistant messages — entries created by the default
// reply encoder carry {role:'assistant', tools:[...]} context; the turn's
// tool calls and their results ride along so the next utterance can still
// resolve the entities a reply presented ("the second one"), including
// after a state() round-trip. Custom encoders may set context.role and any
// additional context the same way — non-role context is serialized into the
// message content, so keep it model-legible.
export function createModelAssistant<T extends object>(options: AiAssistantOptions<T>) {
  checkNoRequest(options);
  checkCatalog(options.tools);
  if (Array.isArray(options.sdkTools)) throw new TypeError('sdkTools must be an AI SDK tool map');
  checkCatalog(options.sdkTools);
  return modelAssistant(options);
}

export function modelAssistant<T extends object>(
  options: AiAssistantOptions<T>,
  progress?: ReturnType<typeof turnProgress>,
  observation?: RunObservation,
  dialogue?: {
    start(): number;
    project(first: number, bytes: number, recalled?: Set<number>): ModelMessage[];
  },
  media?: import('./input.js').MediaInput,
) {
  if ('budget' in options) throw new TypeError('Use contextBytes for conversation history');
  if (options.recall && options.contextBytes === undefined) throw new Error('recall requires a conversation budget');
  let normalized:
    | Promise<{
        sdkTools: ToolSet;
        turnTools: TurnTool<ModelContext, string>[];
        projections: Map<string, Pick<AssistantToolSpec, 'retain' | 'references'>>;
      }>
    | undefined;
  const catalog = () =>
    (normalized ??= (async () => {
      const result = await normalizeTools(options.tools);
      if (options.sdkTools) {
        const extra = await normalizeTools(options.sdkTools);
        for (const name of Object.keys(extra.sdkTools)) {
          if (Object.hasOwn(result.sdkTools, name)) throw new TypeError('Duplicate tool: ' + name);
        }
        result.sdkTools = { ...result.sdkTools, ...extra.sdkTools };
        result.turnTools.push(...extra.turnTools);
        for (const [name, projection] of extra.projections) result.projections.set(name, projection);
      }
      return result;
    })());
  return {
    open(state?: PackedTurns<T> | readonly Entry<T>[]): AssistantSession<T> {
      let session: Session<T, string>;
      // Resolved once at the first send; encode.reply runs after the turn,
      // when projections are already populated.
      let projections = new Map<string, Pick<AssistantToolSpec, 'retain' | 'references'>>();
      const assistant: AssistantOptions<T, string> = {
        encode: {
          user: options.encode?.user,
          reply:
            options.encode?.reply ??
            ((reply) => ({
              text: reply,
              context: {
                role: 'assistant',
                // The turn's tool traffic is the reply's evidence — keep
                // the retained projection (and app-only references) as
                // structured context rather than only the prose the model
                // happened to write.
                ...recordedTools(currentPages(observation?.journal?.items(session.items, 'history') ?? session.items), projections),
              } as T,
            })),
        },
        pack: options.pack ?? (options.contextBytes !== undefined ? defaultPack : undefined),
      };
      session = openSession(assistant, state);
      const historyMessages = (question: string) => {
        if (options.contextBytes === undefined) return session.entries.map(renderEntry);
        const pack = assistant.pack!;
        const entries = session.entries;
        const policy = options.recall;
        const start = dialogue?.start() ?? 0;
        const render = (packed: PackedTurns<T>, recent = packed.messages.length, recalled?: Set<number>) => {
          const rendered = unpackTurns(packed).map(renderEntry);
          if (!dialogue) return rendered;
          if (!rendered.length) throw new RangeError('The current question exceeds the conversation budget');
          const suffix = rendered.slice(-recent);
          return [...dialogue.project(entries.length - suffix.length, jsonBytes(suffix), recalled), ...suffix];
        };
        if (!policy) return render(packTurns(entries.slice(start), options.contextBytes, pack));
        const recalled = new Set<number>();
        const { archived, recent } = recallTurns(entries.map((_, index) => index).slice(start), question, {
          activeBudget: policy.activeBudget,
          locale: policy.locale,
          startsTurn: (index) => {
            const row = entries[index]!;
            return pack.startsTurn(typeof row === 'string' ? row : row.text, row, entries[index - 1]);
          },
          searchable: (index) => policy.searchable(entries[index]!),
          subjects: (index) => policy.subjects?.(entries[index]!) ?? [],
          project: (index, archived) => {
            if (archived) recalled.add(index);
            return entries[index]!;
          },
        });
        const packed = packTurns<T>([...archived, ...recent], options.contextBytes, {
          ...pack,
          archived: (_, index) => index < archived.length,
        });
        return render(packed, recent.length, packed.messages.length > recent.length ? recalled : undefined);
      };
      return {
        entries: session.entries,
        get items() {
          return session.items;
        },
        state: () => session.state(),
        pack: (budget) => session.pack(budget),
        async send(text, sendOptions) {
          const { sdkTools, turnTools: rawTools, projections: resolved } = await catalog();
          projections = resolved;
          const signal = sendOptions?.signal ?? options.signal;
          const readNames = new Set(rawTools.filter((tool) => lookup in tool || isRead(tool)).map((tool) => tool.name));
          for (const fact of observation?.journal?.restored ?? []) readNames.add(fact.name);
          const turnTools = observation
            ? rawTools.map((tool) =>
                observation.instrument(tool, signal, readNames.has(tool.name) ? progress?.observed : undefined),
              )
            : rawTools;
          // Per-send state is initialized inside the serialized turn, after
          // earlier queued replies have been recorded.
          let history: ModelMessage[] | undefined;
          let modelForAttempt: ((attempt: number) => LanguageModel) | undefined;
          const review = options.review;
          const boundary = progress ?? turnProgress();
          let retries = 0;
          let cursor = 0;
          return session.send<ModelContext, { tools: TurnTool<ModelContext, string>[]; messages: ModelMessage[] }>(
            text,
            {
              maxSteps: sendOptions?.maxSteps ?? options.maxSteps ?? 3,
              control: observation?.control,
              onRejected: observation?.rejected,
              calendar: observation?.calendar,
              maxParallelReads: observation?.maxParallelReads,
              onTool: options.onTool,
              dispatch: options.dispatch ?? 'single',
              ...(signal !== undefined && { signal }),
              query: (step, items) => {
                const control = observation?.control;
                if (control?.begin()) {
                  boundary.redirect();
                }
                history ??= historyMessages(text ?? '');
                if (
                  !progress &&
                  step &&
                  !items.slice(cursor).some((item) => item.kind === 'output' && item.error === undefined)
                ) {
                  retries++;
                }
                cursor = items.length;
                const evidence = currentPages(observation?.journal?.items(items, 'prompt') ?? items);
                const cap = options.maxToolOutputBytes ?? (observation ? pageBudget(evidence) : undefined);
                const messages: ModelMessage[] = [...history, ...toModelMessages(evidence, cap)];
                if (observation?.ephemeral) messages.splice(Math.max(0, history.length - 1), 0, observation.ephemeral);
                for (const message of messages.slice(history.length)) {
                  if (message.role !== 'tool' || message.content.length !== 1) continue;
                  const part = message.content[0];
                  if (part?.type !== 'tool-result' || part.output.type !== 'json' || !readNames.has(part.toolName))
                    continue;
                  const original = part.output.value;
                  const reduce = (omit = false) => {
                    const value = compactResult(original, omit);
                    return value
                      ? { ...message, content: [{ ...part, output: { type: 'json' as const, value } }] }
                      : message;
                  };
                  compressible(
                    message,
                    () => reduce(),
                    () => reduce(true),
                  );
                }
                const last = items.at(-1);
                if (last?.kind === 'answer' && last.rejected) {
                  messages.push({
                    role: 'user',
                    content:
                      'The proposed answer failed review. Correct it using the available evidence. Do not repeat completed actions.',
                  });
                }
                if (control) messages.push(...control.instructions);
                return { tools: boundary.scope === 'answer' ? [] : turnTools, messages };
              },
              review:
                review &&
                (async (proposal, query) => {
                  // The reviewer already receives the current question separately.
                  // Match by identity so an identical earlier question survives.
                  const current = history?.at(-1);
                  const messages = dialogue && current?.role === 'user' && current.content === text
                    ? query.messages.filter(message => message !== current)
                    : query.messages;
                  const accepted = await review(proposal, messages);
                  if (
                    !accepted &&
                    'answer' in proposal &&
                    session.items.some((item) => item.kind === 'output' && item.error === undefined)
                  ) {
                    if (boundary.scope === 'all' && !options.retryRead?.()) boundary.seal();
                  }
                  return accepted;
                }),
              context: (query) => ({
                messages: observation?.ephemeral
                  ? query.messages.filter((m) => m !== observation.ephemeral)
                  : query.messages,
                ...(options.context !== undefined && { experimental_context: options.context }),
                ...(signal !== undefined && { abortSignal: signal }),
              }),
              infer: async (query, step) => {
                if (options.routing && !modelForAttempt) {
                  const route = await routeModel(options.routing, text ?? '', {
                    hasPriorContext: session.entries.length > (text === undefined ? 0 : 1),
                  });
                  modelForAttempt = route.modelForAttempt;
                  if (route.tokens) options.onUsage?.(route.tokens);
                  signal?.throwIfAborted();
                }
                const model = modelForAttempt?.(progress?.generation() ?? retries) ?? options.model;
                const input = {
                  ...(model !== undefined && { model }),
                  ...(options.system !== undefined && { system: options.system }),
                  messages: media ? attach(query.messages, history?.at(-1), media) : query.messages,
                  tools: boundary.scope === 'answer' ? {} : sdkTools,
                  ...(signal !== undefined && { signal }),
                  step,
                };
                if (options.infer) {
                  return options.infer(input);
                }
                if (model === undefined) {
                  throw new Error('createModelAssistant requires model or infer');
                }
                return fromAiSdkResult(
                  await generateText({
                    model,
                    ...(options.system !== undefined && { system: options.system }),
                    messages: query.messages,
                    tools: boundary.scope === 'answer' ? {} : sdkTools,
                    ...(signal !== undefined && { abortSignal: signal }),
                  }),
                );
              },
              usage: (tokens) => options.onUsage?.(tokens),
              unavailable: options.unavailable ?? (() => 'The assistant is unavailable.'),
              answer: options.answer ?? ((value) => (typeof value === 'string' ? value : JSON.stringify(value))),
              aborted: options.aborted ?? (() => 'The request was aborted.'),
              exhausted: options.exhausted ?? (() => 'The assistant could not complete the request.'),
            },
          );
        },
      };
    },
  };
}

// History entries render as user messages unless their context says
// otherwise — the default reply encoder tags replies {role:'assistant'}.
// Remaining context is serialized into the content so structured facts
// (recorded tool calls, domain observations) stay model-legible, except
// `references` — app-only data that never reaches the model.
const renderEntry = <T extends object>(entry: Entry<T>): ModelMessage => {
  if (typeof entry === 'string') {
    return { role: 'user', content: entry };
  }
  const { role, references: _references, ...context } = entry.context as { role?: unknown } & Record<string, unknown>;
  return {
    role: role === 'assistant' ? 'assistant' : 'user',
    content: Object.keys(context).length ? JSON.stringify({ ...context, reply: entry.text }) : entry.text,
  };
};

const defaultPack: NonNullable<AssistantOptions<{ role?: string }, string>['pack']> = {
  maxTextLength: 2000,
  startsTurn: (_text, entry) => typeof entry === 'string' || (entry.context as { role?: unknown }).role !== 'assistant',
};
