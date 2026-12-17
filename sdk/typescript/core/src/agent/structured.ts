import { automaticClassification } from '../routing/model-decisions.js';
import { reviewHistory } from '../conversation/control.js';
import { checkPlanLimits } from '../usage/invocation.js';
import type { InvocationLimits, PlanLimits } from '../usage/invocation.js';
import type { OutputContract } from './output.js';
import { Observation } from '../conversation/observation.js';
import { applyGrant, withSettlement, rethrowCause } from '../usage/settlement.js';
import {
  checkNoRequest,
  checkHostAccess,
  snapshotPlan,
  type HostAuthorized,
  type WithoutRequest,
} from './admission.js';
import { liveHistory, inputLimits, type ModelInputBytes } from '../context/live-history.js';
import { checkAdmission, checkBudget, turnTokenLimit } from '../usage/limits.js';
import { turnLimits } from '../loop/generation.js';
import { outputLimit } from '../context/page-evidence.js';
import type { ThreadProgress } from '../conversation/events.js';
import { structuredTools } from './structured-tools.js';
import { draftComposer } from '../loop/draft.js';
import { recordModelUsage, type ModelHistory } from '../routing/outcomes.js';
import { preparePlan } from './structured-plan.js';
import type { StructuredPlan, AnswerStep, DialogueMessage } from './structured-plan.js';
import { resumeMemory, fitPending } from '../context/compaction.js';
import type { Memory } from '../context/compaction.js';
import { checkReviewMode, decisions, type ReviewMode } from '../loop/decisions.js';
import { createJevClassifier } from '../routing/jev.js';
import type { JevDecision } from '../routing/jev.js';
import { routeForTurn } from '../routing/route-model.js';
import type { Tier, RoutingPolicy } from '../routing/route-model.js';
import { runTurn } from '../loop/turn.js';
import type { TurnTool } from '../loop/turn.js';
import type { ReservedBudget, TokenGrant } from '../usage/budget.js';
import type { Rates, TurnUsage } from '../usage/accounting.js';

import { structuredInference } from '../loop/structured-inference.js';
import type { Declaration, StructuredTransport, StructuredQuery } from '../loop/structured-inference.js';
export type { StructuredTransport, StructuredQuery } from '../loop/structured-inference.js';
import { constraintQuestion, turnQuestions } from '../routing/questions.js';
export interface StructuredStep {
  readonly abortSignal?: AbortSignal;
  // A nested draft is never dispatched as an action. Only the draft can
  // be regenerated; the tool that supplied its facts is not replayed.
  compose<T>(
    this: void,
    input: unknown[],
    tool: Declaration,
    parse: (args: unknown) => T | undefined,
  ): Promise<T | undefined>;
}

interface Options<Reply, Context extends object> extends WithoutRequest, HostAuthorized, PlanLimits {
  /** Model id per tier. */
  models: Record<Tier, string>;
  /** The classification and review function — Jev. */
  jev: JevDecision;
  /** The wire adapter turning a `StructuredQuery` into an `Inference`. */
  transport: StructuredTransport;
  /** Per-model prices for cost-aware routing. */
  rates?: Rates;
  /** Optional record of model usage and reviewer decisions. */
  modelHistory?: ModelHistory;
  // Only for fixed explanatory replies. Authorization runs in the actual tools.
  constraints?: Record<string, { description: string; reply: Reply }>;
  /** Packed conversation memory carried into each prompt. */
  memory?: Memory;
  /** IDs already in the dialogue. Deduplicates pending history and does not control access. */
  visibleTurnIds?: ReadonlySet<string>;
  /** Extra questions appended to each classification call. */
  classification?: Parameters<typeof createJevClassifier>[1];
  // Recent dialogue for the classifier's context projection.
  dialogue?: readonly DialogueMessage[];
  /** Whether earlier context exists beyond the current message. */
  hasPriorContext?: boolean;
  /** Require at least the reasoning tier for this turn. */
  needsReasoning?: boolean;
  /** Combined UTF-8 JSON size of live tool results per model input. @default 16384 */
  maxToolOutputBytes?: number;
  /** Optional UTF-8 JSON message limits keyed by model id, excluding tool schemas. */
  modelInputBytes?: ModelInputBytes;
  /** Maximum infer→dispatch iterations. */
  maxSteps?: number;
  /** Stop starting work at this token count. An in-flight call can exceed it. */
  maxTurnTokens?: number;
  /** Review policy: `'all'` (default) reviews reads, writes and answers; `'writes'` reviews write/action proposals only; `'off'` skips LLM review. */
  review?: ReviewMode;
  /** Raise the minimum tier to reasoning when this returns true. */
  reasoningSignal?: RoutingPolicy<unknown>['reasoningSignal'];
  budget?: never;
  prepare(
    attempt: number,
    metadata: Record<string, string | undefined>,
  ): Omit<StructuredQuery, 'tools'> & {
    tools: readonly (Declaration & TurnTool<Context & StructuredStep, Reply>)[];
  };
  context: Context;
  selected?(name: string): Promise<void>;
  progress?(): Promise<void>;
  unavailable(): Reply;
  exhausted(reason?: 'budget'): Reply;
  aborted?(): Reply;
  settle?(usage: TurnUsage): Promise<void>;
}

// A provisional concurrency allowance, never the charge. Use the same step
// policy as ask(), with room for an action and its reviewed draft per step.
export function estimateStructuredTokens(
  first: StructuredQuery,
  options: { maxOutputTokens: number; memory?: Memory; maxSteps?: number },
) {
  const { maxOutputTokens, memory } = options;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new RangeError('Invalid output limit');
  const bytes = new TextEncoder().encode(JSON.stringify([first, memory])).byteLength;
  const allowance = 2 * turnLimits('structured', options.maxSteps).steps * (bytes + 1024 + maxOutputTokens);
  return allowance + (memory?.batch ? 16384 : 0);
}

type PlanBase<Reply, Context extends object> = Omit<
  Options<Reply, Context>,
  'prepare' | 'progress' | 'selected' | 'settle' | 'context' | 'budget' | 'jev' | 'transport'
> &
  (Record<never, never> extends Context ? { context?: Context } : { context: Context }) &
  StructuredPlan<Context, Reply> & {
    prepare?: never;
    settle?: never;
    budget?: ReservedBudget<Reply>;
  };

type Connection = { jev: JevDecision; transport: StructuredTransport; limitedModels?: Record<Tier, string> };
/** Builds the `{jev, transport}` connection once per model-id set. */
export type StructuredFactory = (models: Record<Tier, string>) => Connection;
/** A direct `{jev, transport}` connection or a factory that builds one per model set. */
export type StructuredProvider = (Connection | StructuredFactory) & {
  models?: Record<Tier, string>;
  /** The transport enforces query.maxOutputTokens for every generation, including summaries. */
  supportsMaxOutputTokens?: true;
};
/** A provider that also ships default model ids per tier. */
export type StructuredPreset = StructuredProvider & { models: Record<Tier, string> };

/** A plan bound to a `StructuredProvider`; `jev`/`transport` come from the provider. */
export type ConnectedPlan<Reply, Context extends object> = PlanBase<Reply, Context> & {
  provider: StructuredProvider;
  jev?: never;
  transport?: never;
};
type Declarative<Reply, Context extends object> = PlanBase<Reply, Context> & Connection;

// For applications where each accepted function produces a typed terminal
// reply (including UI actions). The application owns rendering and storage.
export function createStructuredAssistant<Reply, Context extends object = Record<never, never>>(
  input: Options<Reply, Context> | Declarative<Reply, Context> | ConnectedPlan<Reply, Context>,
) {
  const { ask } = structuredRuntime<Reply, Context>(input);
  return {
    ask: (message: string, signal?: AbortSignal, emit?: (event: ThreadProgress) => void) =>
      ask(message, signal, emit).catch(rethrowCause),
  };
}

// Bind immutable provider settings once. Each request still owns its tools, history and allowance.
export function prepareStructured(settings: {
  provider: StructuredProvider;
  models: Record<Tier, string>;
  modelInputBytes?: ModelInputBytes;
  maxToolOutputBytes?: number;
}, reviewer?: StructuredPreset) {
  const limits = inputLimits(settings.modelInputBytes);
  const outputBytes = outputLimit(settings.maxToolOutputBytes);
  const { provider, models } = settings;
  const connection = typeof provider === 'function' ? provider(models) : provider;
  if (typeof connection?.jev !== 'function' || typeof connection.transport !== 'function')
    throw new TypeError('A structured provider must supply jev and transport');
  const judge = typeof reviewer === 'function' ? reviewer(reviewer.models) : reviewer;
  if (reviewer && typeof judge?.jev !== 'function') throw new TypeError('Expected a reviewer decision function');
  return {
    limits,
    outputBytes,
    automatic: automaticClassification in connection && connection[automaticClassification] === true,
    reviewDecision: judge?.jev.bind(judge),
    limitedModels: connection.limitedModels,
    jev: connection.jev.bind(connection),
    transport: connection.transport.bind(connection),
  };
}

export function structuredRuntime<Reply, Context extends object>(
  input:
    | Options<Reply, Context>
    | Declarative<Reply, Context>
    | (PlanBase<Reply, Context> & {
        provider: StructuredProvider;
        invocationLimits?: InvocationLimits;
        outputContract?: OutputContract;
      }),
  prepared?: ReturnType<typeof prepareStructured>,
) {
  checkHostAccess(input);
  if (!('provider' in input)) checkPlanLimits(input, true);
  const invocation = 'provider' in input ? input.invocationLimits : undefined;
  const output = 'provider' in input ? input.outputContract : undefined;
  checkNoRequest(input);
  let config: Options<Reply, Context> | Declarative<Reply, Context>;
  if ('provider' in input) {
    const { provider, ...plan } = snapshotPlan(input);
    prepared ??= prepareStructured({ ...plan, provider });
    config = {
      ...plan,
      ...(invocation?.maxOutputTokens && prepared.limitedModels && { models: prepared.limitedModels }),
      jev: prepared.jev,
      transport: prepared.transport,
    };
  } else {
    config = input;
  }
  checkBudget(config.budget, 'response');
  const reviewMode = checkReviewMode(config.review);
  if (config.budget && !('reserve' in config.budget)) throw new TypeError('Structured budgets require reserve');
  if (config.prepare && config.budget) throw new TypeError('Use tools and routes with budget instead of prepare');
  if (!config.prepare && config.settle) throw new TypeError('Return settle from budget.reserve when using tools');
  const constraint = constraintQuestion(config.constraints);
  const { steps: maxSteps, generations } = turnLimits('structured', config.maxSteps, invocation?.maxSteps);
  const limits = prepared?.limits ?? inputLimits(config.modelInputBytes);
  const outputBytes = prepared?.outputBytes ?? outputLimit(config.maxToolOutputBytes);
  return {
    async ask(
      question: string,
      signal?: AbortSignal,
      emit?: (event: ThreadProgress) => void,
      observation = new Observation(undefined, emit),
    ) {
      const maxTurnTokens = turnTokenLimit(invocation?.maxTokens, config.maxTurnTokens, config.budget?.maxTurnTokens);
      const {
        ledger,
        classify,
        progress,
        review: inspect,
        generation: createGeneration,
        checkpoint: advance,
      } = decisions(question, { ...config, review: reviewMode, maxTurnTokens, reviewDecision: prepared?.reviewDecision }, observation, signal, output);
      const plan = config.prepare ? undefined : preparePlan(config, question);
      const review: typeof inspect = (proposal, messages, ...args) =>
        inspect(proposal, reviewHistory(messages, plan?.currentQuestion, observation.control), ...args);
      const classification = turnQuestions(config.classification, plan, constraint, config.dialogue);
      const options = config.prepare ? config : { ...config, ...plan! };
      let settle: TokenGrant['settle'] | undefined = config.settle;
      let grant: TokenGrant | undefined;
      if (plan && config.budget && !signal?.aborted && ledger.canStart()) {
        const { budget } = config;
        // Estimate before classification, using the largest offered route.
        const estimate = Math.max(
          ...plan.estimates().map((query) =>
            estimateStructuredTokens(query, {
              memory: config.memory,
              maxOutputTokens: Math.min(budget.maxOutputTokens, invocation?.maxOutputTokens ?? Infinity),
              maxSteps,
            }),
          ),
        );
        const admission = checkAdmission(await budget.reserve(Math.min(estimate, maxTurnTokens ?? Infinity)));
        if ('reply' in admission)
          return {
            denied: true,
            reply: admission.reply,
            checkpoint: config.memory?.checkpoint,
            usage: ledger.total(),
            trace: ledger.trace(),
          };
        settle = (usage) => admission.settle(usage);
        grant = admission;
      }
      let checkpoint = options.memory?.checkpoint;
      const inference = structuredInference(
        options.transport,
        options.models.routine,
        ledger,
        limits,
        signal,
        invocation?.maxOutputTokens,
        observation.maxParallelReads,
        reviewMode !== 'all' && !output && observation.canStreamDelta
          ? (text) => observation.delta(text)
          : undefined,
      );
      const unavailable = () => {
        observation.failure = 'unavailable';
        return options.unavailable();
      };
      async function run() {
        const exhausted = () => {
          if (signal?.aborted) observation.failure = 'cancelled';
          else if (ledger.total().budgetStopped) observation.failure = 'budget_exceeded';
          else if (progress.stopped === 'unavailable') return unavailable();
          else observation.failure = 'exhausted';
          return options.exhausted(ledger.total().budgetStopped ? 'budget' : undefined);
        };
        const aborted = () => {
          observation.failure = 'cancelled';
          return options.aborted ? options.aborted() : exhausted();
        };
        if (signal?.aborted) return aborted();
        if (!ledger.canStart()) return exhausted();
        await options.progress?.();
        checkpoint = await advance(options.memory, signal, inference.summarize);
        if (signal?.aborted) return aborted();
        if (!ledger.canStart()) return exhausted();
        // Skip only a built-in difficulty prediction with no observable routing choice,
        // or when review mode opts out of classification.
        const singleModel = new Set(Object.values(options.models)).size === 1;
        const skipClassification =
          reviewMode === 'off' ||
          (reviewMode === 'writes' &&
            singleModel &&
            !config.classification &&
            !('branches' in config && config.branches) &&
            !constraint) ||
          (prepared?.automatic && singleModel && !config.classification &&
            !Object.keys(classification.options.questions).length);
        const route = await routeForTurn(
          progress.core,
          {
            models: options.models,
            rates: options.rates,
            onRoute: ledger.route,
            reasoningSignal: options.reasoningSignal,
            classify: skipClassification ? undefined : createJevClassifier(classify, classification.options),
          },
          question,
          {
            hasPriorContext: options.hasPriorContext ?? classification.hasPriorContext,
            needsReasoning: options.needsReasoning,
          },
        );
        const chosen = route.metadata?.constraint;
        if (
          constraint &&
          chosen &&
          chosen !== 'other' &&
          options.constraints &&
          Object.hasOwn(options.constraints, chosen)
        ) {
          if (signal?.aborted) return aborted();
          ledger.constraint(chosen);
          return options.constraints[chosen]!.reply;
        }
        const live = liveHistory();
        // Default: two proposals plus one draft. Explicit limits include retries.
        const generation = createGeneration({ steps: generations, maxRetries: invocation?.maxRetries, live, limits });
        const generate = inference.generator(route.modelForAttempt, generation);
        const restored = resumeMemory(options.memory, checkpoint, options.visibleTurnIds);
        // A rejected oversized batch remains in storage. Bound its prompt fallback too.
        if (options.memory?.batch && checkpoint?.through !== options.memory.batch.through && restored.pending) {
          const fitted = fitPending(restored.pending, 16384);
          restored.pending = fitted.pending;
          restored.incomplete ||= fitted.incomplete;
        }
        const context = live.render(restored);
        function withMemory(input: unknown[]) {
          const approval = observation.approvalEvidence;
          const { ephemeral, control } = observation;
          if (!approval && !context && !ephemeral && !control?.instructions.length) return input;
          // Keep the entire system prefix together, including retry and app guidance.
          let start = 0;
          for (const row of input) {
            if (!row || typeof row !== 'object' || !('role' in row) || row.role !== 'system') break;
            start++;
          }
          const messages = input.slice(0, start);
          if (approval) messages.push({ role: 'system', content: approval });
          if (context) messages.push(context);
          if (ephemeral) messages.push(ephemeral);
          return messages.concat(input.slice(start), control?.instructions ?? []);
        }
        const draft = draftComposer({ generation, generate, progress, review, withMemory, signal });
        const selection = structuredTools<Context, Reply>({
          observation,
          registered: config.prepare ? undefined : config.tools,
          prepare: (step, metadata) => options.prepare(step, metadata),
          metadata: route.metadata,
          plan,
          progress,
          review,
          withMemory,
          outputBytes,
          signal,
        });
        return runTurn<Context & AnswerStep, Reply, ReturnType<typeof selection.query>>({
          // The final draft slot may instead carry a reviewed clarification.
          // It cannot authorize another read or action. Explicit limits still win.
          ...progress.binding,
          maxSteps: plan ? generations : maxSteps,
          signal,
          control: observation.control,
          onRejected: observation?.rejected,
          calendar: observation.calendar,
          maxParallelReads: observation.maxParallelReads,
          query: (step) => {
            const control = observation.control;
            if (control?.begin()) {
              progress.redirect();
            }
            progress.core.proposal(maxSteps, progress.clarifyingRejectedCall);
            return draft.started ? { tools: [], input: [], required: undefined } : selection.query(step);
          },
          async infer(query, step) {
            if (draft.started || !progress.canGenerate(generation.remaining, query.tools.length > 0))
              return { status: 'unavailable', tokens: 0 };
            if (step && ledger.canStart()) await options.progress?.();
            return generate(
              query,
              progress.generation(),
              options.selected &&
                (async (name) => {
                  if (query.tools.some((t) => t.name === name)) await options.selected!(name);
                }),
            );
          },
          usage: () => {}, // generation and nested drafts share the same ledger
          review: selection.review,
          context: () => {
            const { compose } = draft;
            return {
              ...options.context,
              abortSignal: signal,
              compose,
              ...(plan && { answer: plan.answerFor(compose, outputBytes, output?.instructions) }),
            } as Context & AnswerStep;
          },
          unavailable: () =>
            draft.started || progress.stopped || ledger.total().budgetStopped ? exhausted() : unavailable(),
          exhausted: () => {
            observation.maxStepsReached = generation.remaining === 0;
            return exhausted();
          },
          aborted,
          answer: exhausted,
        });
      }
      const { value: reply, budget } = await withSettlement(
        ledger,
        settle,
        async () => {
          if (grant) applyGrant(ledger, grant, config.budget);
          return run();
        },
        unavailable,
      );
      if (config.modelHistory) await recordModelUsage(config.modelHistory, ledger.total());
      return {
        reply,
        checkpoint,
        usage: ledger.total(),
        trace: ledger.trace(),
        ...(observation.maxStepsReached ? { maxStepsReached: true } : {}),
        ...(budget && { budget }),
      };
    },
  };
}
