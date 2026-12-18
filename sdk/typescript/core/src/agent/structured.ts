import { automaticClassification } from '../routing/model-decisions.js';
import { reviewHistory } from '../conversation/control.js';
import { stepLimit } from '../usage/invocation.js';
import type { InvocationLimits } from '../usage/invocation.js';
import type { OutputContract } from './output.js';
import { Observation } from '../conversation/observation.js';
import { applyGrant, withSettlement } from '../usage/settlement.js';
import { liveHistory, inputLimits, type ModelInputBytes } from '../context/live-history.js';
import { checkAdmission, checkBudget, turnTokenLimit } from '../usage/limits.js';
import { outputLimit } from '../context/page-evidence.js';
import { structuredTools } from './structured-tools.js';
import type { ModelHistory } from '../routing/outcomes.js';
import { preparePlan } from './structured-plan.js';
import type { StructuredPlan, StructuredStep } from '../types/structured-plan.js';
import { resumeMemory, fitPending } from '../context/compaction.js';
import type { Memory } from '../context/compaction.js';
import { checkReviewMode, decisions, type ReviewMode } from '../loop/decisions.js';
import { createJevClassifier } from '../routing/jev.js';
import type { JevDecision, Tier, StructuredTransport, StructuredQuery } from '../types/provider.js';
import { routeForTurn } from '../routing/route-model.js';
import { runTurn } from '../loop/turn.js';
import type { ReservedBudget, TokenGrant } from '../usage/budget.js';
import type { Rates } from '../types/usage.js';

import { structuredInference } from '../loop/structured-inference.js';
import { turnQuestions } from '../routing/questions.js';

export type ConnectedPlan<Reply, Context extends object> = StructuredPlan<Context, Reply> &
  (Record<never, never> extends Context ? { context?: Context } : { context: Context }) & {
    provider: StructuredProvider;
    models: Record<Tier, string>;
    invocationLimits?: InvocationLimits;
    outputContract?: OutputContract;
    /** Per-model prices for cost-aware routing. */
    rates?: Rates;
    /** Optional record of model usage and reviewer decisions. */
    modelHistory?: ModelHistory;
    /** Packed conversation memory carried into each prompt. */
    memory?: Memory;
    /** IDs already in the dialogue. Deduplicates pending history and does not control access. */
    visibleTurnIds?: ReadonlySet<string>;
    /** Whether earlier context exists beyond the current message. */
    hasPriorContext?: boolean;
    /** Optional UTF-8 JSON message limits keyed by model id, excluding tool schemas. */
    modelInputBytes?: ModelInputBytes;
    /** Proposal review policy (`'all'` by default). Independent of classification. */
    review?: ReviewMode;
    budget?: ReservedBudget<Reply>;
    unavailable(): Reply;
    exhausted(reason?: 'budget'): Reply;
    aborted?(): Reply;
  };

// A provisional concurrency allowance, never the charge. Use the same step
// policy as ask(), with room for generation and review per step.
export function estimateStructuredTokens(
  first: StructuredQuery,
  options: { maxOutputTokens: number; memory?: Memory; maxSteps?: number },
) {
  const { maxOutputTokens, memory } = options;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new RangeError('Invalid output limit');
  const steps = stepLimit(options.maxSteps);
  if (!steps) return 0;
  const bytes = new TextEncoder().encode(JSON.stringify([first, memory])).byteLength;
  const allowance = 2 * steps * (bytes + 1024 + maxOutputTokens);
  return allowance + (memory?.batch ? 16384 : 0);
}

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

// Bind immutable provider settings once. Each request still owns its tools, history and allowance.
export function prepareStructured(settings: {
  review?: ReviewMode;
  provider: StructuredProvider;
  models: Record<Tier, string>;
  modelInputBytes?: ModelInputBytes;
}) {
  checkReviewMode(settings.review);
  const limits = inputLimits(settings.modelInputBytes);
  const { provider, models } = settings;
  const connection = typeof provider === 'function' ? provider(models) : provider;
  if (typeof connection?.jev !== 'function' || typeof connection.transport !== 'function')
    throw new TypeError('A structured provider must supply jev and transport');
  return {
    limits,
    automatic: automaticClassification in connection && connection[automaticClassification] === true,
    limitedModels: connection.limitedModels,
    jev: connection.jev.bind(connection),
    transport: connection.transport.bind(connection),
  };
}

export function structuredRuntime<Reply, Context extends object = Record<never, never>>(
  config: ConnectedPlan<Reply, Context>,
  prepared?: ReturnType<typeof prepareStructured>,
) {
  const { invocationLimits: invocation, outputContract: output } = config;
  const { automatic, limitedModels, limits, jev, transport } = prepared ?? prepareStructured(config);
  const models = invocation?.maxOutputTokens && limitedModels ? limitedModels : config.models;
  checkBudget(config.budget, 'response');
  if (config.budget && !('reserve' in config.budget)) throw new TypeError('Structured budgets require reserve');
  const maxSteps = stepLimit(invocation?.maxSteps);
  const outputBytes = outputLimit(invocation?.maxToolOutputBytes);
  return {
    async ask(question: string, signal?: AbortSignal, observation = new Observation()) {
      const maxTurnTokens = turnTokenLimit(invocation?.maxTokens, config.budget?.maxTurnTokens);
      const {
        ledger,
        classify,
        progress,
        review: inspect,
        generation: createGeneration,
        checkpoint: advance,
      } = decisions(
        question,
        { jev, rates: config.rates, review: config.review, maxTurnTokens },
        observation,
        signal,
        output,
      );
      const plan = preparePlan(config, question);
      const review: typeof inspect = (proposal, messages, ...args) =>
        inspect(proposal, reviewHistory(messages, plan.currentQuestion, observation.control), ...args);
      const classification = turnQuestions(plan, config.dialogue);
      let grant: TokenGrant | undefined;
      if (maxSteps && config.budget && !signal?.aborted && ledger.canStart()) {
        const { budget } = config;
        // Estimate before classification, using the largest initial tool selection.
        const estimate = Math.max(
          ...plan.estimates().map(query =>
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
        grant = admission;
      }
      let checkpoint = config.memory?.checkpoint;
      const inference = structuredInference(
        transport,
        models.routine,
        ledger,
        limits,
        signal,
        invocation?.maxOutputTokens,
        observation.maxParallelReads,
      );
      function unavailable() {
        observation.failure = 'unavailable';
        return config.unavailable();
      }
      async function run() {
        function exhausted() {
          if (signal?.aborted) observation.failure = 'cancelled';
          else if (ledger.total().budgetStopped) observation.failure = 'budget_exceeded';
          else if (progress.stopped === 'unavailable') return unavailable();
          else {
            observation.failure = 'exhausted';
            observation.maxStepsReached = progress.core.remaining() === 0;
          }
          return config.exhausted(ledger.total().budgetStopped ? 'budget' : undefined);
        }
        function aborted() {
          observation.failure = 'cancelled';
          return config.aborted ? config.aborted() : exhausted();
        }
        if (signal?.aborted) return aborted();
        if (!maxSteps || !ledger.canStart()) return exhausted();
        checkpoint = await advance(config.memory, signal, inference.summarize);
        if (signal?.aborted) return aborted();
        if (!ledger.canStart()) return exhausted();
        // Skip only a built-in difficulty prediction with no observable routing choice.
        const singleModel = new Set(Object.values(models)).size === 1;
        const skipClassification = automatic && singleModel && !Object.keys(classification.options.questions).length;
        const route = await routeForTurn(
          progress.core,
          {
            models,
            rates: config.rates,
            onRoute: ledger.route,
            classify: skipClassification ? undefined : createJevClassifier(classify, classification.options),
          },
          question,
          {
            hasPriorContext: config.hasPriorContext ?? classification.hasPriorContext,
          },
        );
        const live = liveHistory();
        const generation = createGeneration({
          steps: maxSteps,
          maxRetries: invocation?.maxRetries,
          live,
          limits,
        });
        const generate = inference.generator(route.modelForAttempt, generation);
        const restored = resumeMemory(config.memory, checkpoint, config.visibleTurnIds);
        // A rejected oversized batch remains in storage. Bound its prompt fallback too.
        if (config.memory?.batch && checkpoint?.through !== config.memory.batch.through && restored.pending) {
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
        const selection = structuredTools<Context, Reply>({
          observation,
          metadata: route.metadata,
          plan,
          progress,
          review,
          withMemory,
          outputBytes,
          signal,
        });
        return runTurn<Context & StructuredStep, Reply, ReturnType<typeof selection.query>>({
          ...progress.binding,
          maxSteps,
          signal,
          control: observation.control,
          onRejected: observation?.rejected,
          calendar: observation.calendar,
          maxParallelReads: observation.maxParallelReads,
          query(step) {
            const control = observation.control;
            if (control?.begin()) {
              progress.redirect();
            }
            return selection.query(step);
          },
          async infer(query) {
            if (!progress.canGenerate(generation.remaining, query.tools.length > 0))
              return { status: 'unavailable', tokens: 0 };
            return generate(query, progress.generation());
          },
          usage() {}, // The inference adapter already recorded usage.
          review: selection.review,
          context() {
            return { ...config.context, abortSignal: signal } as Context & StructuredStep;
          },
          unavailable: () => (progress.stopped || ledger.total().budgetStopped ? exhausted() : unavailable()),
          exhausted,
          aborted,
          answer: exhausted,
        });
      }
      const { value: reply, budget } = await withSettlement(
        ledger,
        grant?.settle.bind(grant),
        async () => {
          if (grant) applyGrant(ledger, grant, config.budget);
          return run();
        },
        unavailable,
        config.modelHistory,
      );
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
