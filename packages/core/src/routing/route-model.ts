import { validRate } from '../usage/cost.js';
import type { ModelHistory } from './outcomes.js';
import type { Rates } from '../usage/accounting.js';
import type { Tier } from '../providers/contract.js';
export type { Tier } from '../providers/contract.js';

/** How each generation picks its model: a tier catalog plus optional classification. */
export interface RoutingPolicy<Model, Metadata = unknown> {
  /** One model per tier. */
  models: Record<Tier, Model>;
  eligible?: readonly Tier[];
  /** Per-model prices for comparing eligible tiers. */
  rates?: Rates;
  /** Past review outcomes adjusting selection. */
  history?: ModelHistory;
  /** Observe the classified tier vs the model actually selected. */
  onRoute?(tier: Tier, selected: Tier, confidence?: number): void;
  /** Minimum confidence to accept a routine classification. @default 0.8 */
  minConfidence?: number;
  /** Raise the minimum tier to reasoning when this returns true. */
  reasoningSignal?(question: string, hasPriorContext: boolean): boolean;
  /** Estimate difficulty for a request; default picks the cheapest safe tier. */
  classify?(
    question: string,
    hasPriorContext: boolean,
  ): Promise<
    | {
        choice?: Tier;
        confidence?: number;
        tokens: number;
        metadata?: Metadata;
      }
    | undefined
  >;
}

const allTiers: Tier[] = ['routine', 'reasoning', 'advanced'];

// Compare like-for-like workloads without guessing the eventual output
// length. Incomparable prices or missing data preserve the configured tier.
function modelId(model: unknown) {
  const id =
    typeof model === 'string'
      ? model
      : model && typeof model === 'object' && 'modelId' in model
        ? model.modelId
        : undefined;
  return typeof id === 'string' ? id : undefined;
}
function effectiveRates(model: unknown, rates: Rates) {
  const id = modelId(model);
  if (!id || !Object.hasOwn(rates, id)) return;
  const rate = rates[id]!;
  const success = rate.successRate ?? 1;
  if (
    !Number.isFinite(success) ||
    success < 0 ||
    success > 1 ||
    !validRate(rate.input) ||
    !validRate(rate.output) ||
    (rate.cachedInput !== undefined && !validRate(rate.cachedInput))
  )
    return;
  return { input: success ? rate.input / success : Infinity, output: success ? rate.output / success : Infinity };
}

function preferredTier<Model>(models: Record<Tier, Model>, minimum: Tier, tiers: readonly Tier[], rates?: Rates) {
  if (!rates) return minimum;
  let selected = minimum;
  let best = effectiveRates(models[minimum], rates);
  if (!best) return minimum;
  for (const candidate of tiers.slice(tiers.indexOf(minimum) + 1)) {
    const next = effectiveRates(models[candidate], rates);
    if (
      next &&
      next.input <= best.input &&
      next.output <= best.output &&
      (next.input < best.input || next.output < best.output)
    ) {
      best = next;
      selected = candidate;
    }
  }
  return selected;
}

// No classifier configured means local-only. A configured classifier that
// cannot decide must never silently authorize the cheapest model.
/** Pick a model from the tier catalog using classification, prices and review history. */
export async function routeModel<Model, Metadata>(
  policy: RoutingPolicy<Model, Metadata>,
  question: string,
  context: { hasPriorContext: boolean; needsReasoning?: boolean },
) {
  const local = context.needsReasoning || policy.reasoningSignal?.(question, context.hasPriorContext);
  const classify = question ? policy.classify : undefined;
  const result = classify ? await classify(question, context.hasPriorContext) : undefined;
  const confidence = result?.confidence;
  const agreed =
    result?.choice === 'routine' &&
    confidence !== undefined &&
    confidence >= (policy.minConfidence ?? 0.8) &&
    confidence <= 1;
  const minimum: Tier =
    result?.choice === 'advanced' ? 'advanced' : local || (classify && !agreed) ? 'reasoning' : 'routine';
  const tiers = allTiers.filter(t => !policy.eligible || policy.eligible.includes(t));
  const first = tiers.find(t => allTiers.indexOf(t) >= allTiers.indexOf(minimum));
  if (!first) throw new Error('No eligible model meets the required tier');
  const rates = policy.rates && policy.history ? policy.history.rates(minimum, policy.rates) : policy.rates;
  function select(start: Tier) {
    const initial = preferredTier(policy.models, start, tiers, rates);
    if (!policy.history) return initial;
    let selected = initial;
    const observed = (tier: Tier) => {
      const model = policy.models[tier];
      const sample = policy.history?.observed(minimum, modelId(model) ?? '');
      // Token counts are comparable only while both models lack a tariff.
      if (sample?.unit === 'tokens' && rates && effectiveRates(model, rates)) return;
      return sample;
    };
    let best = observed(initial);
    if (!best) return initial;
    for (const candidate of tiers.slice(tiers.indexOf(start))) {
      const next = observed(candidate);
      if (next && next.unit === best.unit && next.value < best.value) {
        selected = candidate;
        best = next;
      }
    }
    return selected;
  }
  const tier = select(first);
  policy.onRoute?.(minimum, tier, confidence);
  const attempts = [tier];
  while (attempts.at(-1) !== tiers.at(-1)) {
    const higher = tiers[tiers.indexOf(attempts.at(-1)!) + 1]!;
    attempts.push(select(higher));
  }
  return {
    tier,
    metadata: result?.metadata,
    tokens: result?.tokens ?? 0,
    modelForAttempt(attempt: number) {
      if (!Number.isSafeInteger(attempt) || attempt < 0) throw new RangeError('Expected a zero-based attempt');
      return policy.models[attempts[Math.min(attempt, attempts.length - 1)]!];
    },
  };
}
