import { isOperation } from '../tools/terminal.js';
import { operationReceipt } from '../tools/receipt.js';
import { toolAdmission } from '../usage/policy.js';
import { mediaRouter, type MediaReviewer, type MediaSupport } from '../providers/ai-sdk/media.js';
import type { ReservationLimits } from '../usage/invocation.js';
import type { ThreadExecution, Runtime } from './conversation.js';

import { checkNoRequest, type WithoutRequest } from './admission.js';
import { inputLimits, type ModelInputBytes } from '../context/live-history.js';
import { managedTools } from './managed-tools.js';
import { sdkInference } from '../providers/ai-sdk/inference.js';
import { checkAdmission, checkBudget, turnTokenLimit } from '../usage/limits.js';
import { turnGeneration, turnLimits } from '../loop/generation.js';
import { outputLimit } from '../context/outputs.js';
import { tokenAllowance, type TokenAllowance, type TokenGrant } from '../usage/budget.js';
import { recordModelUsage, type ModelHistory } from '../routing/outcomes.js';
import { repairs } from '../loop/repair.js';
import { accountStore, type AssistantStorage } from '../conversation/store.js';
export type { ConversationStore } from '../conversation/store.js';
import { languageInstructions } from '../tools/replies.js';
import { isRead, evidenceInstructions } from '../tools/reads.js';
import { lookupQuestion, routingConfidence } from '../routing/questions.js';
import { registerTools, type AssistantTools } from '../providers/ai-sdk/registry.js';
import { BudgetDenied } from '../transport/http.js';
import type { ConversationResult } from '../transport/http.js';
import { prepareConversation, snapshot, recentWindow } from '../context/conversation.js';
import type { Conversation, Observation } from '../context/conversation.js';
export type { Conversation } from '../context/conversation.js';
import type { LanguageModel } from 'ai';
import { modelAssistant } from './model-session.js';
import type { AiAssistantOptions } from './model-session.js';
import { compactionThresholds, type CompactionOptions } from '../context/compaction.js';
import { createJevClassifier, jevMessage } from '../routing/jev.js';
import type { JevDecision } from '../routing/jev.js';
import type { Tier, RoutingPolicy } from '../routing/route-model.js';
import { optionalPrice } from '../usage/cost.js';
import { decisions } from '../loop/decisions.js';
import { withSettlement } from '../usage/settlement.js';
import type { Rates } from '../usage/accounting.js';

/** A per-turn token admission check backed by a shared or reserved balance. */
export interface TurnBudget extends ReservationLimits {
  /** Reservation size and stop threshold between calls. An in-flight call can exceed it. */
  maxTurnTokens: number;
  /** Atomically reserve tokens; resolve `reply` to reject the turn before inference. */
  reserve(tokens: number): Promise<{ reply: Response } | TokenGrant>;
}

/** Options for an assistant bound to explicit models and a Jev decision function. */
export interface ManagedOptions
  extends WithoutRequest, Pick<AiAssistantOptions<Observation>, 'maxSteps' | 'maxToolOutputBytes' | 'recall'> {
  tools?: AssistantTools;
  sdkTools?: never;
  system?: never;
  /** Guidance prepended to every turn. */
  instructions?: string;
  /* Screen policies belong to createAgent. */
  prepare?: never;
  presentation?: never;
  reply?: never;
  provider?: never;
  /** One model per tier; routing escalates from `routine` when review or retries call for it. */
  models: Record<Tier, LanguageModel>;
  /** Shared persistence supplying `conversations`, `usage` and `modelHistory` in one place. */
  storage?: AssistantStorage;
  /** Admission and settlement in tokens. Context size is specified separately. */
  budget?: TurnBudget | TokenAllowance;
  /** Bytes for the packed conversation envelope sent to the model. @default 16384 */
  contextBytes?: number;
  /** Optional UTF-8 JSON message limits keyed by model id, excluding tool schemas. */
  modelInputBytes?: ModelInputBytes;
  /** Jev classification and review callback. Send only authorized context. */
  jev: JevDecision;
  /** Per-model prices for cost-aware routing. */
  rates?: Rates;
  /** Optional record of model usage and reviewer decisions. */
  modelHistory?: ModelHistory;
  /** Messages kept verbatim in `state.recent`. Prompt selection depends on context limits. @default 6 */
  recentCount?: number;
  compaction?: CompactionOptions;
  /** Stop starting work at this token count. An in-flight call can exceed it. */
  maxTurnTokens?: number;
  /** Raise the minimum tier to reasoning when this returns true. */
  reasoningSignal?: RoutingPolicy<unknown>['reasoningSignal'];
}

/** A connection supplying models, the Jev decision function and optional pricing. */
export interface AssistantProvider {
  media?: MediaSupport;
  /** Opt in to review of the original image and audio input. */
  reviewMedia?: MediaReviewer;
  /** Current prices per model for cost-aware routing. */
  prices?(): Promise<Rates>;
  /** Resolve a model id to a LanguageModel. */
  model(id: string): LanguageModel;
  /** The classification and review function. */
  jev: JevDecision;
}

/** A provider that also ships default model ids per tier. */
export interface PresetProvider extends AssistantProvider {
  /** Default model id for each tier; callers may override subsets. */
  models: Record<Tier, string>;
}

/** AI SDK models already instantiated by the application. */
export interface ModelProvider {
  media?: MediaSupport;
  /** Opt in to review of the original image and audio input. */
  reviewMedia?: MediaReviewer;
  models: Record<Tier, LanguageModel>;
  jev: JevDecision;
  model?: never;
  transport?: never;
}

type Connection =
  | { provider: ModelProvider; models?: never }
  | { provider: PresetProvider; models?: Partial<Record<Tier, string>> }
  | { provider: AssistantProvider; models: Record<Tier, string> };

export type ConnectedOptions = Connection &
  Omit<ManagedOptions, 'provider' | 'models' | 'jev'> & {
    jev?: never;
  };

function managedAssistant(options: ManagedOptions, prices?: () => Promise<Rates>, media?: MediaSupport, reviewer?: MediaReviewer): Runtime {
  const decide = reviewer?.decide.bind(reviewer);
  const { routine, reasoning, advanced } = options.models;
  const models = { routine, reasoning, advanced };
  for (const tier of ['routine', 'reasoning', 'advanced'] as const) {
    const model = models[tier];
    if (typeof model === 'string' ? !model.trim() : typeof model?.doGenerate !== 'function')
      throw new TypeError('Missing or invalid model for ' + tier);
  }
  const history = options.modelHistory ?? options.storage?.modelHistory;
  if (options.sdkTools !== undefined)
    throw new TypeError('Register all tools in the tools map with tool or defineTool');
  checkNoRequest(options);
  checkBudget(options.budget, 'turn');
  const { catalog, sdkTools, names } = registerTools(options.tools);
  const defaultQuestion = lookupQuestion(catalog.filter(isRead));
  const hasSdkTools = Object.keys(sdkTools).length > 0;
  const hasTools = catalog.length > 0 || hasSdkTools;
  const guidance = [languageInstructions, hasTools && evidenceInstructions, options.instructions]
    .filter(Boolean)
    .join(' ');

  const compaction = compactionThresholds(options.compaction);
  const limits = inputLimits(options.modelInputBytes);
  const outputBytes = options.maxToolOutputBytes === undefined ? undefined : outputLimit(options.maxToolOutputBytes);
  const count = recentWindow(options.recentCount);
  const account = options.budget;
  const defaultAllowance =
    account && ('reserve' in account ? account : tokenAllowance(accountStore(account, options.storage)));
  const contextBytes = options.contextBytes ?? 16384;
  if (!Number.isSafeInteger(contextBytes) || contextBytes < 1)
    throw new RangeError('Expected a positive contextBytes limit');
  turnTokenLimit(options.maxTurnTokens, defaultAllowance?.maxTurnTokens);
  turnLimits('managed', options.maxSteps);
  async function run(
    question: string,
    state?: Conversation,
    signal?: AbortSignal,
    thread?: ThreadExecution,
  ): Promise<ConversationResult> {
    signal?.throwIfAborted();

    const allowance = thread?.allowance ?? defaultAllowance;
    const invocation = thread?.limits;
    const { steps: maxSteps, generations } = turnLimits('managed', options.maxSteps, invocation?.maxSteps);
    const maxTurnTokens = turnTokenLimit(invocation?.maxTokens, options.maxTurnTokens, allowance?.maxTurnTokens);
    const rates = prices ? Object.assign(Object.create(null) as Rates, options.rates) : options.rates;
    const {
      ledger,
      classify,
      progress,
      review,
      checkpoint: advance,
    } = decisions(
      question,
      {
        jev: options.jev.bind(options),
        hasAttachments: !!thread?.media,
        mediaReview: decide && thread?.media ? { decide, parts: thread.media.parts } : undefined,
        rates,
        maxTurnTokens,
      },
      thread?.observation,
      signal,
      thread?.output,
    );
    const admission = allowance && maxTurnTokens ? checkAdmission(await allowance.reserve(maxTurnTokens)) : undefined;
    if (admission && 'reply' in admission) throw new BudgetDenied(admission.reply);
    const { value: result, budget: balance } = await withSettlement<ConversationResult>(
      ledger,
      admission ? (usage) => admission.settle(usage) : undefined,
      async () => {
        signal?.throwIfAborted();
        if (admission) ledger.observation.admitTool = toolAdmission(admission, allowance);
        if (admission?.grantedTokens !== undefined) ledger.limit(admission.grantedTokens);
        if (prices && rates && maxTurnTokens !== 0) {
          // Catalog outages must not prevent a turn. Fall back to configured tiers.
          const catalog = (await optionalPrice(prices, 1000, signal)) ?? {};
          for (const [id, price] of Object.entries(catalog)) rates[id] = { ...rates[id], ...price };
          signal?.throwIfAborted();
        }
        const { restored, memory, projectHistory, live, dialogueStart } = prepareConversation(state, count, contextBytes, compaction);
        let checkpoint = memory.checkpoint;
        const allowed = thread?.allowedTools;
        const active = allowed ? catalog.filter((tool) => allowed.includes(tool.name)) : catalog;
        const readQuestion = allowed ? lookupQuestion(active.filter(isRead)) : defaultQuestion;
        let activeSdk = sdkTools;
        if (allowed && hasSdkTools) {
          activeSdk = Object.create(null);
          for (const name of allowed) if (Object.hasOwn(sdkTools, name)) activeSdk[name] = sdkTools[name];
        }
        const selection = managedTools(active, progress, review, invocation?.maxParallelReads);
        const decide = createJevClassifier(classify, {
          ...(readQuestion && { questions: { read: readQuestion }, minimumConfidence: { read: routingConfidence.read } }),
          context:
            count && state?.recent.length
              ? {
                  recent: state.recent.slice(-Math.min(count, 6)).map(jevMessage),
                }
              : undefined,
        });
        let errorCode: ConversationResult['errorCode'];
        function receipt() {
          // Only the local dispatcher can attest to an operation. A Read
          // can return any status, and a remote result can reuse the name.
          for (const entry of ledger.observation.entries) {
            if (entry.stage !== 'tool') continue;
            const tool = active.find(tool => tool.name === entry.name);
            if (!tool || isRead(tool) || !isOperation(tool)) continue;
            const outcome = operationReceipt(entry);
            // A write still needs the requested schema. A no-action notice
            // ends generation and goes through the normal output check.
            return outcome?.executed && thread?.output ? undefined : outcome;
          }
        }
        function failure(fallback: 'exhausted' | 'unavailable') {
          const outcome = receipt();
          if (outcome && !signal?.aborted) return outcome.text;
          errorCode = progress.stopped ?? fallback;
          if (ledger.total().budgetStopped) return 'The turn reached its token budget.';
          return errorCode === 'unavailable'
            ? 'The assistant is unavailable.'
            : 'The assistant could not complete the request.';
        }
        const generation = turnGeneration({
          steps: generations,
          maxRetries: invocation?.maxRetries,
          ledger,
          live,
          limits,
          signal,
        });
        const inference = sdkInference({
          hasAttachments: !!thread?.media,
          generation,
          ledger,
          live,
          limits,
          routine: models.routine,
          maxOutputTokens: invocation?.maxOutputTokens,
          signal,
        });

        const system = thread?.output ? guidance + '\n' + thread.output.instructions : guidance;
        const assistant = modelAssistant<Observation>(
          {
            onTool: selection.onTool,
            tools: selection.tools,
            sdkTools: activeSdk,
            context: thread?.context,
            system,
            contextBytes,
            maxToolOutputBytes: outputBytes,
            pack: {
              maxTextLength: Number.MAX_SAFE_INTEGER,
              startsTurn: (_text, entry) => typeof entry === 'string' || entry.context.role !== 'assistant',
            },
            recall: options.recall,
            routing: {
              models,
              eligible: thread?.media?.tiers,
              rates,
              onRoute: ledger.route,
              reasoningSignal: options.reasoningSignal,
              async classify(question, prior) {
                const result = await decide(question, prior);
                const { control, journal } = ledger.observation;
                if (!thread?.media && !journal?.restored.length && !control?.instructions.length)
                  progress.selectRead(result?.metadata.read);
                return result;
              },
            },
            maxSteps,
            // The SDK sends system guidance separately from the message history.
            review: (proposal, messages) => selection.review(proposal, [{ role: 'system', content: system }, ...messages]),
            exhausted: () => failure('exhausted'),
            unavailable: () => failure('unavailable'),
            async infer({ model, system, messages, tools, signal }) {
              if (model === undefined) throw new Error('Missing routed model');
              const outcome = receipt();
              if (signal?.aborted || (outcome && !outcome.executed)) return { status: 'unavailable', tokens: 0 };
              const correction = progress.repair?.reason;
              const offered = selection.offer(tools);
              if (!progress.canGenerate(generation.remaining, offered.hasTool, 'text'))
                return { status: 'unavailable', tokens: 0 };
              const instructions = correction ? [system, repairs[correction]].filter(Boolean).join(' ') : system;
              const optional = !!outcome;
              return offered.restrict(await inference.generate(model, messages, instructions, offered, optional));
            },
          },
          progress,
          ledger.observation,
          {
            start: () => dialogueStart(checkpoint, !!options.recall),
            project: (first, bytes, recalled) => projectHistory(first, bytes, checkpoint, recalled),
          },
          thread?.media,
        );
        const session = assistant.open(restored);
        checkpoint = await advance(memory, signal, inference.summarize);
        const reply = await session.send(question, { signal });
        const usage = ledger.total();
        if (usage.budgetStopped) errorCode = 'budget_exceeded';
        if (signal?.aborted) errorCode = 'cancelled';
        const next = errorCode
          ? (state ?? snapshot({ messages: [] }, count))
          : snapshot(session.state(), count, checkpoint);
        return {
          reply,
          state: next,
          usage,
          trace: ledger.trace(),
          ...(errorCode === 'exhausted' && generation.remaining === 0 && { maxStepsReached: true }),
          ...(errorCode && { errorCode }),
        };
      },
      () => ({
        reply: 'The assistant is unavailable.',
        errorCode: 'unavailable',
        state: state ?? snapshot({ messages: [] }, count),
        usage: ledger.total(),
        trace: ledger.trace(),
      }),
    );
    if (history) await recordModelUsage(history, ledger.total());
    if (balance) result.budget = balance;
    return result;
  }
  return { catalog, names, run, recentCount: count, mediaTiers: mediaRouter(models, media, reviewer) };
}

// Both connection styles use the same managed runtime.
// Single-model sessions and custom delivery protocols have separate entry points.
export type AssistantOptions = ConnectedOptions | ManagedOptions;

export function managedRuntime(options: AssistantOptions): Runtime {
  if ('model' in options || 'routing' in options || 'infer' in options)
    throw new TypeError(
      "For custom sessions import createModelAssistant from '@agent-inside/core/experimental/agent'.",
    );
  if (options.provider === undefined) {
    if (!options.models || typeof options.jev !== 'function')
      throw new TypeError(
        "Supply a provider or models and jev. For single-model sessions import createModelAssistant from '@agent-inside/core/experimental/agent'.",
      );
    if (options.system !== undefined) throw new TypeError('Use instructions for system guidance.');
    return managedAssistant(options);
  }
  if (
    !options.provider ||
    typeof options.provider !== 'object' ||
    'transport' in options.provider ||
    (options.provider.model === undefined
      ? !('models' in options.provider)
      : typeof options.provider.model !== 'function')
  )
    throw new TypeError('Expected a model provider. For direct transports import @agent-inside/core/structured.');
  if (options.jev !== undefined || options.system !== undefined)
    throw new TypeError('A provider supplies its own jev. Use instructions for system guidance.');
  if (typeof options.provider.jev !== 'function') throw new TypeError('Expected provider.jev');
  const { provider, models: overrides, instructions, ...rest } = options;
  if (provider.model === undefined) {
    if (overrides !== undefined) throw new TypeError('Set models only inside the AI SDK provider');
    return managedAssistant({
      ...rest,
      instructions,
      jev: provider.jev.bind(provider),
      models: provider.models,
    }, undefined, provider.media, provider.reviewMedia);
  }
  const models = { ...('models' in provider ? provider.models : {}), ...overrides };
  const select = (tier: Tier) => {
    const id = models[tier];
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('Missing model for ' + tier);
    return provider.model(id);
  };
  return managedAssistant(
    {
      ...rest,
      instructions,
      jev: provider.jev.bind(provider),
      models: {
        routine: select('routine'),
        reasoning: select('reasoning'),
        advanced: select('advanced'),
      },
    },
    provider.prices?.bind(provider),
    provider.media,
    provider.reviewMedia,
  );
}
