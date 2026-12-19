import { runTurn } from '../../loop/turn.js';
import { contextBytes, type Observation } from '../../context/conversation.js';
import type { AssistantTool, ModelContext } from '../../types/ai-sdk.js';
import { reviewHistory } from '../../conversation/control.js';
import type { turnProgress } from '../../loop/progress.js';
import { attach } from './media.js';
import { currentPages, pageBudget } from '../../context/page-evidence.js';
import { lookup, isRead } from '../../tools/reads.js';
import { compactResult, compressible } from '../../context/live-evidence.js';
import { type Observation as RunObservation } from '../../conversation/observation.js';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { toModelMessages } from './messages.js';
import type { Entry, PackedTurns } from '../../context/history.js';
import { jsonBytes } from '../../context/outputs.js';
import { routeForTurn } from '../../routing/route-model.js';
import type { RoutingPolicy } from '../../routing/route-model.js';
import { packEntries, packTurns, unpackTurns } from '../../context/history.js';
import { normalizeTools, recordedTools } from './catalog.js';
import type { Inference } from '../../types/provider.js';
import type { Item, TurnTool } from '../../types/turn.js';
import type { ToolCall } from '../../types/tool.js';

export interface ModelTurn {
  routing: RoutingPolicy<LanguageModel>;
  tools: readonly AssistantTool[];
  hosted: ToolSet;
  context?: object;
  maxSteps: number;
  signal?: AbortSignal;
  maxToolOutputBytes?: number;
  infer(model: LanguageModel, messages: ModelMessage[], tools: ToolSet): Promise<Inference>;
  review(
    proposal: { calls: ToolCall[] } | { answer: unknown },
    history: ReturnType<typeof reviewHistory<ModelMessage>>,
  ): Promise<boolean>;
  unavailable(): string;
  exhausted(): string;
  progress: ReturnType<typeof turnProgress>;
  observation: RunObservation;
  start: number;
  project(first: number, bytes: number): ModelMessage[];
  media?: import('../../types/input.js').MediaInput;
}

export async function runModelTurn(text: string, state: PackedTurns<Observation> | undefined, options: ModelTurn) {
  const { progress, observation, signal, media } = options;
  const { sdkTools, turnTools: rawTools, projections } = normalizeTools(options.tools, options.hosted);
  const entries = state ? unpackTurns(state) : [];
  entries.push(text);
  function historyMessages() {
    const packed = packTurns(entries.slice(options.start), contextBytes, {
      maxTextLength: Number.MAX_SAFE_INTEGER,
      startsTurn: (_text, entry) => typeof entry === 'string' || entry.context.role !== 'assistant',
    });
    const rendered = unpackTurns(packed).map(renderEntry);
    if (!rendered.length) throw new RangeError('The current question exceeds the conversation budget');
    return [...options.project(entries.length - rendered.length, jsonBytes(rendered)), ...rendered];
  }
  const readNames = new Set(rawTools.filter(tool => lookup in tool || isRead(tool)).map(tool => tool.name));
  for (const fact of observation.journal?.restored ?? []) readNames.add(fact.name);
  const turnTools = rawTools.map(tool =>
    observation.instrument(tool, signal, readNames.has(tool.name) ? progress.observed : undefined),
  );
  let history: ModelMessage[] | undefined;
  let modelForAttempt: ((attempt: number) => LanguageModel) | undefined;
  const items: Item[] = [];
  const reply = await runTurn<ModelContext, string, { tools: TurnTool<ModelContext>[]; messages: ModelMessage[] }>({
    runtime: progress.runtime,
    items,
    maxSteps: options.maxSteps,
    control: observation.control,
    onRejected: observation.rejected,
    maxParallelReads: observation.maxParallelReads,
    ...(signal !== undefined && { signal }),
    query() {
      const control = observation.control;
      if (control?.begin()) {
        progress.redirect();
      }
      history ??= historyMessages();
      const evidence = currentPages(observation.journal?.items(items) ?? items);
      const cap = options.maxToolOutputBytes ?? pageBudget(evidence);
      const messages: ModelMessage[] = [...history, ...toModelMessages(evidence, cap)];
      if (observation.ephemeral) messages.splice(Math.max(0, history.length - 1), 0, observation.ephemeral);
      for (const message of messages.slice(history.length)) {
        if (message.role !== 'tool' || message.content.length !== 1) continue;
        const part = message.content[0];
        if (part?.type !== 'tool-result' || part.output.type !== 'json' || !readNames.has(part.toolName)) continue;
        const original = part.output.value;
        function reduce(omit = false) {
          const value = compactResult(original, omit, progress.core);
          return value ? { ...message, content: [{ ...part, output: { type: 'json' as const, value } }] } : message;
        }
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
      return { tools: progress.replyOnly ? [] : turnTools, messages };
    },
    async review(proposal, query) {
      const current = history?.at(-1);
      const question = current?.role === 'user' && current.content === text ? current : undefined;
      const accepted = await options.review(proposal, reviewHistory(query.messages, question, observation.control));
      if ('answer' in proposal) {
        progress.core.answer_scope(
          accepted,
          items.some(item => item.kind === 'output' && item.error === undefined),
        );
      }
      return accepted;
    },
    context: query => ({
      messages: observation.ephemeral ? query.messages.filter(m => m !== observation.ephemeral) : query.messages,
      ...(options.context !== undefined && { context: options.context }),
      ...(signal !== undefined && { abortSignal: signal }),
    }),
    async infer(query) {
      if (!modelForAttempt) {
        const route = await routeForTurn(progress.core, options.routing, text, { hasPriorContext: entries.length > 1 });
        modelForAttempt = route.modelForAttempt;
        signal?.throwIfAborted();
      }
      return options.infer(
        modelForAttempt(progress.generation()),
        media ? attach(query.messages, history?.at(-1), media) : query.messages,
        progress.replyOnly ? {} : sdkTools,
      );
    },
    declined: message => (observation.receipt = message),
    unavailable: options.unavailable,
    answer: value => (typeof value === 'string' ? value : JSON.stringify(value)),
    aborted: () => 'The request was aborted.',
    exhausted: options.exhausted,
  });
  const evidence = currentPages(observation.journal?.items(items) ?? items);
  entries.push({ text: reply, context: { role: 'assistant', ...recordedTools(evidence, projections) } });
  return { reply, history: packEntries(entries) };
}

// References are for the app alone. Only the retained projection enters model history.
function renderEntry(entry: Entry<Observation>): ModelMessage {
  if (typeof entry === 'string') {
    return { role: 'user', content: entry };
  }
  const { role, references: _references, ...context } = entry.context;
  return {
    role: role === 'assistant' ? 'assistant' : 'user',
    content: Object.keys(context).length ? JSON.stringify({ ...context, reply: entry.text }) : entry.text,
  };
}
