import { runtime } from '../loop/runtime.js';
import type { Runtime } from '../loop/abi.js';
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

function modelId(model: unknown) {
  const id =
    typeof model === 'string'
      ? model
      : model && typeof model === 'object' && 'modelId' in model
        ? model.modelId
        : undefined;
  return typeof id === 'string' ? id : undefined;
}

// WebAssembly coerces strings and null to numbers. Preserve invalid inputs
// as missing data so both Rust entry points see the same facts.
function number(value: unknown) {
  return typeof value === 'number' ? value : NaN;
}

/** Pick a model from the tier catalog using classification and configured prices. */
export async function routeModel<Model, Metadata>(
  policy: RoutingPolicy<Model, Metadata>,
  question: string,
  context: { hasPriorContext: boolean; needsReasoning?: boolean },
) {
  return routeForTurn(runtime().core, policy, question, context);
}

export async function routeForTurn<Model, Metadata>(
  core: Runtime,
  policy: RoutingPolicy<Model, Metadata>,
  question: string,
  context: { hasPriorContext: boolean; needsReasoning?: boolean },
) {
  const local = context.needsReasoning || policy.reasoningSignal?.(question, context.hasPriorContext);
  const classify = question ? policy.classify : undefined;
  const result = classify ? await classify(question, context.hasPriorContext) : undefined;
  const confidence = result?.confidence;
  const minimum = core.route_begin(
    !!classify,
    result?.choice === 'routine',
    result?.choice === 'advanced',
    number(confidence),
    number(policy.minConfidence ?? 0.8),
    !!local,
  );
  for (const [index, name] of allTiers.entries()) {
    if (index < minimum || (policy.eligible && !policy.eligible.includes(name))) continue;
    const id = policy.rates && modelId(policy.models[name]);
    const rate = id && policy.rates && Object.hasOwn(policy.rates, id) ? policy.rates[id] : undefined;
    core.route_offer(
      index,
      number(rate?.input),
      number(rate?.output),
      rate?.cachedInput === undefined ? 0 : number(rate.cachedInput),
      number(rate?.successRate ?? 1),
    );
  }
  const attempts: Tier[] = [];
  for (let tier = allTiers[core.route_next()]; tier; tier = allTiers[core.route_next()]) attempts.push(tier);
  const tier = attempts[0];
  if (!tier) throw new Error('No eligible model meets the required tier');
  policy.onRoute?.(allTiers[minimum]!, tier, confidence);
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
