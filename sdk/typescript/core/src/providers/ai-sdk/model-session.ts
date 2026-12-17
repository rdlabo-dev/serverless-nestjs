import { omittedReads, orderReads } from '../../tools/read-candidates.js';
import { reviewHistory } from '../../conversation/control.js';
import { turnProgress } from '../../loop/progress.js';
import { attach } from './media.js';
import { currentPages, pageBudget } from '../../context/page-evidence.js';
import { lookup, isRead } from '../../tools/reads.js';
import { compactResult, compressible } from '../../context/live-evidence.js';
import { type Observation as RunObservation } from '../../conversation/observation.js';
import { checkBoundTool, type BoundOptions } from '../../tools/contract.js';
import { checkNoRequest, type WithoutRequest } from '../../agent/admission.js';
import { inferOnce } from './inference.js';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { toModelMessages } from './messages.js';
import type { Entry, PackedTurns } from '../../context/history.js';
import { jsonBytes } from '../../context/outputs.js';
import { recallTurns } from '../../context/recall.js';
import type { ContextPolicy } from '../../context/recall.js';
import { routeForTurn } from '../../routing/route-model.js';
import type { RoutingPolicy } from '../../routing/route-model.js';
import { packTurns, unpackTurns } from '../../context/history.js';
import { openSession } from '../../conversation/session.js';
import type { AssistantOptions, Session } from '../../conversation/session.js';
import { registerTools, type AssistantTools } from './registry.js';
import { agentPermissions, delegated, type PortableRead } from '../../tools/registry.js';
import { needsOwner } from '../../tools/collection.js';
import { normalizeTools, recordedTools } from './catalog.js';
import type { Inference, Item, ToolCall, TurnTool } from '../../loop/turn.js';

// Internal model state for a single inference step.
export interface ModelContext {
  context?: object;
  messages: ModelMessage[];
  abortSignal?: AbortSignal;
}

// Bound session operation. Entries without execution are offer-only.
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

// Session history projections for a public read.
export interface AssistantToolSpec extends BoundOptions {
  tool: PortableRead<object, unknown, false>;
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
  tools?: AssistantTools | readonly AssistantTool[];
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
  if ('sdkTools' in options || 'hosted' in options) throw new TypeError('Register tools with tool()');
  const { tools, ...settings } = options;
  if (Array.isArray(tools)) {
    for (const entry of tools) {
      checkBoundTool(entry);
      if (!entry.name || !entry.parameters || 'inputSchema' in entry || (isRead(entry) && entry.execute))
        throw new TypeError('Expected a named tool definition');
    }
    return modelAssistant<T>({ ...settings, tools });
  }
  const entries = { ...tools } as AssistantTools;
  if (needsOwner(entries)) throw new TypeError('Catalog tools require an owner');
  agentPermissions(entries);
  if (Object.values(entries).some(entry => delegated in entry)) throw new TypeError('Delegation requires a parent run');
  const { catalog, hosted } = registerTools(entries);
  return modelAssistant<T>({ ...settings, tools: catalog, hosted });
}

export function modelAssistant<T extends object>(
  options: Omit<AiAssistantOptions<T>, 'tools'> & { tools: readonly AssistantTool[]; hosted?: ToolSet },
  progress?: ReturnType<typeof turnProgress>,
  observation?: RunObservation,
  dialogue?: {
    start(): number;
    project(first: number, bytes: number, recalled?: Set<number>): ModelMessage[];
  },
  media?: import('../../agent/input.js').MediaInput,
) {
  if ('budget' in options) throw new TypeError('Use contextBytes for conversation history');
  if (options.recall && options.contextBytes === undefined) throw new Error('recall requires a conversation budget');
  const { sdkTools, turnTools: rawTools, projections } = normalizeTools(options.tools, options.hosted);
  const reads = options.tools.every(isRead) && !Object.keys(options.hosted ?? {}).length ? options.tools : undefined;
  return {
    open(state?: PackedTurns<T> | readonly Entry<T>[]): AssistantSession<T> {
      let session: Session<T, string>;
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
                ...recordedTools(currentPages(observation?.journal?.items(session.items) ?? session.items), projections),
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
          let attempt = 0;
          let cursor = 0;
          let offered = sdkTools;
          return session.send<ModelContext, { tools: TurnTool<ModelContext, string>[]; messages: ModelMessage[] }>(
            text,
            {
              ...boundary.binding,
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
                if (!progress) {
                  attempt = boundary.core.raw_attempt(items.slice(cursor).some(item => item.kind === 'output' && item.error === undefined));
                }
                cursor = items.length;
                const evidence = currentPages(observation?.journal?.items(items) ?? items);
                const cap = options.maxToolOutputBytes ?? (observation ? pageBudget(evidence) : undefined);
                const messages: ModelMessage[] = [...history, ...toModelMessages(evidence, cap)];
                if (observation?.ephemeral) messages.splice(Math.max(0, history.length - 1), 0, observation.ephemeral);
                const results: { name: string; result: unknown }[] = [];
                for (const message of messages.slice(history.length)) {
                  if (message.role !== 'tool' || message.content.length !== 1) continue;
                  const part = message.content[0];
                  if (part?.type !== 'tool-result' || part.output.type !== 'json' || !readNames.has(part.toolName))
                    continue;
                  const original = part.output.value;
                  results.push({ name: part.toolName, result: original });
                  const reduce = (omit = false) => {
                    const value = compactResult(original, omit, boundary.core);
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
                offered = sdkTools;
                if (reads && progress?.selection.all && !progress.repair &&
                    !control?.instructions.length && !observation?.journal?.restored.length) {
                  if (!step) {
                    const entries = Object.entries(sdkTools);
                    const ordered = orderReads(progress.core, reads, observation?.visibleFields, entries, t => t[0]);
                    if (ordered !== entries) offered = Object.fromEntries(ordered);
                  } else {
                    const omit = omittedReads(progress.core, reads, results);
                    if (omit) {
                      offered = Object.fromEntries(Object.entries(sdkTools).filter(([name]) => !omit.has(name)));
                      return { tools: turnTools.filter(t => !omit.has(t.name)), messages };
                    }
                  }
                }
                return { tools: boundary.replyOnly ? [] : turnTools, messages };
              },
              review:
                review &&
                (async (proposal, query) => {
                  const current = dialogue && history?.at(-1);
                  const question = current?.role === 'user' && current.content === text ? current : undefined;
                  const messages = reviewHistory(query.messages, question, observation?.control);
                  const accepted = await review(proposal, messages);
                  if ('answer' in proposal) {
                    boundary.core.answer_scope(accepted, session.items.some(item => item.kind === 'output' && item.error === undefined));
                  }
                  return accepted;
                }),
              context: (query) => ({
                messages: observation?.ephemeral
                  ? query.messages.filter((m) => m !== observation.ephemeral)
                  : query.messages,
                ...(options.context !== undefined && { context: options.context }),
                ...(signal !== undefined && { abortSignal: signal }),
              }),
              infer: async (query, step) => {
                if (options.routing && !modelForAttempt) {
                  const route = await routeForTurn(boundary.core, options.routing, text ?? '', {
                    hasPriorContext: session.entries.length > (text === undefined ? 0 : 1),
                  });
                  modelForAttempt = route.modelForAttempt;
                  if (route.tokens) options.onUsage?.(route.tokens);
                  signal?.throwIfAborted();
                }
                const model = modelForAttempt?.(progress?.generation() ?? attempt) ?? options.model;
                const input = {
                  ...(model !== undefined && { model }),
                  ...(options.system !== undefined && { system: options.system }),
                  messages: media ? attach(query.messages, history?.at(-1), media) : query.messages,
                  tools: boundary.replyOnly ? {} : offered,
                  ...(signal !== undefined && { signal }),
                  step,
                };
                if (options.infer) {
                  return options.infer(input);
                }
                if (model === undefined) {
                  throw new Error('createModelAssistant requires model or infer');
                }
                return inferOnce({ ...input, model });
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
