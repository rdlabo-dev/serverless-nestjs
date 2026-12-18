import { policy } from '../wasm.js';
import { amount, price } from './decimal.js';
import { Observation } from '../conversation/observation.js';
import type { TraceTiming } from '../conversation/event-types.js';
import type { FailureReason } from '../providers/failure.js';
import { usageSummary, reportedCost, tokenCount } from './cost.js';
import type { Tier } from '../routing/route-model.js';
import type { Repair } from '../loop/repair.js';
import type { ModelUsage, UsageStatus } from '../providers/contract.js';
export type { UsageStatus } from '../providers/contract.js';
/** One metered operation inside a turn. */
export interface Sample extends ModelUsage {
  /** Which stage performed the work. */
  stage: 'classify' | 'generate' | 'review' | 'compact';
  /** Provider-reported model id when known. */
  model?: string;
  /** Classified difficulty of the call. */
  difficulty?: Tier;
  /** Provider failure, without transport details. */
  failure?: FailureReason;
  retryAfterMs?: number;
  /** Review outcome for proposed work. */
  verdict?: 'accept' | Repair;
  /** Prices derived from rates are estimates, even with exact counts. */
  costStatus?: UsageStatus;
}

export type TraceEntry = TraceTiming &
  (
    | { stage: 'route'; difficulty: Tier; selected: Tier; confidence?: number }
    | { stage: 'tool' | 'constraint'; name: string }
    | (Readonly<Sample> & {
        readonly compaction?: ReturnType<typeof import('../context/compaction.js').measureHandoff>;
      })
  );

export function tokenTotal(
  calls: readonly { inputTokens?: number | null; outputTokens?: number | null }[],
  field: 'inputTokens' | 'outputTokens',
): number | null {
  let total = 0;
  for (const call of calls) {
    const count = tokenCount(call[field]);
    total = policy().token_sum(total, count ?? NaN);
    if (Number.isNaN(total)) return null;
  }
  return total;
}

export interface TurnUsage {
  /** Whole-turn reported tokens, including classification, review and rejected attempts. */
  totalTokens: number;
  /** Whole-turn cost; `null` when any charge is unpriced rather than a misleading partial total. */
  cost: number | null;
  /** Every metered operation in order. */
  calls: readonly Sample[];
  entries?: readonly import('./records.js').UsageRecord[];
  /** The turn stopped on its token budget. */
  budgetStopped?: true;
}

// Optional host-supplied success per attempt affects selection only. Settlement
// always uses the original prices and actual tokens.
export type Rates = Record<string, { input: number; cachedInput?: number; output: number; successRate?: number }>;

export class InvalidGrant extends RangeError {}
export class InvalidUsage extends RangeError {}

// Rates are per million tokens. Provider-reported cost takes precedence.
// Unknown costs must not turn into a misleading zero or partial total.
export function usageLedger(rates?: Rates, maxTurnTokens?: number, observation = new Observation()) {
  if (maxTurnTokens !== undefined && (!Number.isSafeInteger(maxTurnTokens) || maxTurnTokens < 0))
    throw new RangeError('maxTurnTokens must be a nonnegative integer');
  let tokens = 0;
  let reserved = false;

  // Admission only. Always account for the complete response that crossed
  // the threshold, including work completed during cancellation.
  function canStart() {
    if (observation.owner && !observation.owner.canSpend()) observation.budgetStopped = true;
    if (reserved || maxTurnTokens !== undefined) {
      const { totalTokens } = usageSummary({ totalTokens: tokens, calls: samples });
      if (policy().token_stop(totalTokens ?? NaN, maxTurnTokens ?? NaN, reserved)) observation.budgetStopped = true;
    }
    return !observation.budgetStopped;
  }
  let difficulty: Tier | undefined;
  const samples: Sample[] = [];
  observation.canSpend = canStart;
  observation.chargeChild = sample => {
    const next = policy().token_sum(tokens, tokenCount(sample.tokens) ?? NaN);
    if (Number.isNaN(next)) throw new InvalidUsage('Invalid child token count');
    tokens = next;
    observation.tokens += sample.tokens;
    const { difficulty: _childTier, ...charge } = sample;
    samples.push(charge);
  };
  const trace = observation.entries;
  function add(sample: Sample, status?: 'failed' | 'cancelled') {
    // Normalize provider metadata before pricing, tracing or publishing it.
    sample = { ...sample };
    for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const)
      if (tokenCount(sample[field]) === undefined) delete sample[field];
    if (tokenCount(sample.retryAfterMs) === undefined) delete sample.retryAfterMs;
    if (typeof sample.model !== 'string') delete sample.model;
    if (sample.usageStatus !== undefined && !['reported', 'estimated', 'unknown'].includes(sample.usageStatus))
      sample.usageStatus = 'unknown';
    if (sample.stage === 'generate' && difficulty) sample.difficulty = difficulty;
    // Reject invalid increments before they can reduce spend or poison settlement.
    const next = policy().token_sum(tokens, tokenCount(sample.tokens) ?? NaN);
    if (Number.isNaN(next)) {
      const invalid = {
        stage: sample.stage,
        model: sample.model,
        tokens: 0,
        usageStatus: 'unknown' as const,
        cost: reportedCost(sample.cost),
        costStatus: reportedCost(sample.cost) === undefined ? ('unknown' as const) : ('reported' as const),
      };
      samples.push(invalid);
      observation.meter.model(invalid);
      observation.owner?.chargeChild?.(invalid);
      observation.record(invalid, 'failed');
      throw new InvalidUsage('Invalid token count');
    }
    tokens = next;
    const billed = reportedCost(sample.cost);
    const exact = price(sample, sample.model ? rates?.[sample.model] : undefined, billed);
    const cost = reportedCost(Number(exact));
    const usageStatus = sample.usageStatus ?? 'reported';
    const costStatus = cost === undefined ? 'unknown' : billed === undefined ? 'estimated' : 'reported';
    samples.push({ ...sample, usageStatus, costStatus, cost });
    observation.meter.model(samples.at(-1)!, exact);
    observation.owner?.chargeChild?.(samples.at(-1)!);
    observation.record(samples.at(-1)!, status);
  }
  function total(): TurnUsage {
    const entries = observation.meter.snapshot();
    const charges = entries.filter(entry => entry.unit === 'token');
    const cost = charges.some(entry => !entry.cost)
      ? null
      : (reportedCost(Number(amount(charges.map(entry => [entry.cost!.amount, 1])))) ?? null);
    return {
      calls: samples.map(sample => ({ ...sample })),
      entries,
      totalTokens: tokens,
      ...(observation.budgetStopped && { budgetStopped: true as const }),
      cost,
    };
  }
  return {
    add,
    observation,
    // An estimated reservation requires metering without imposing a per-turn ceiling.
    requireMetering() {
      reserved = true;
    },
    limit(tokens: number) {
      if (!Number.isSafeInteger(tokens) || tokens < 0) throw new InvalidGrant('Invalid turn grant');
      maxTurnTokens = Math.min(tokens, maxTurnTokens ?? Infinity);
    },
    total,
    canStart,
    trace: (): TraceEntry[] => observation.trace(),
    constraint(name: string) {
      trace.push({ ...observation.instant(), stage: 'constraint', name });
    },
    route(tier: Tier, selected: Tier = tier, confidence?: number) {
      observation.route(tier, selected, confidence);
      difficulty = tier;
    },
    reviewed(verdict?: Sample['verdict']) {
      observation.reviewed(verdict);
    },
  };
}
