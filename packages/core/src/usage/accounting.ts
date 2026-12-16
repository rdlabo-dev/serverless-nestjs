import { amount } from './decimal.js';
import { Observation } from '../conversation/observation.js';
import type { TraceTiming } from '../conversation/event-types.js';
import type { FailureReason } from '../providers/failure.js';
import { reportedCost, validRate, tokenCount } from './cost.js';
import type { Tier } from '../routing/route-model.js';
import type { Repair } from '../loop/repair.js';
import type { UsageStatus } from '../providers/contract.js';
export type { UsageStatus } from '../providers/contract.js';
/** One metered operation inside a turn. */
export interface Sample {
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
  /** Unknown means no reliable token count, even when the numeric placeholder is zero. */
  usageStatus?: UsageStatus;
  /** Prices derived from rates are estimates, even with exact counts. */
  costStatus?: UsageStatus;
  /** Total reported tokens for the call. */
  tokens: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  /** Provider-reported or priced cost for the call. */
  cost?: number;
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
    if (count === undefined || !Number.isSafeInteger(total + count)) return null;
    total += count;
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
    if (maxTurnTokens !== undefined && tokens >= maxTurnTokens) observation.budgetStopped = true;
    if ((reserved || maxTurnTokens !== undefined) && samples.some(s => s.usageStatus === 'unknown'))
      observation.budgetStopped = true;
    return !observation.budgetStopped;
  }
  let difficulty: Tier | undefined;
  const samples: Sample[] = [];
  observation.canSpend = canStart;
  observation.chargeChild = sample => {
    if (!Number.isSafeInteger(tokens + sample.tokens)) throw new InvalidUsage('Invalid child token count');
    tokens += sample.tokens;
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
    if (!Number.isSafeInteger(sample.tokens) || sample.tokens < 0 || !Number.isSafeInteger(tokens + sample.tokens)) {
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
    tokens += sample.tokens;
    const rate = sample.model && rates?.[sample.model];
    const billed = reportedCost(sample.cost);
    let cost = billed;
    let estimate: string | undefined;
    if (
      cost === undefined &&
      rate &&
      validRate(rate.input) &&
      validRate(rate.output) &&
      (rate.cachedInput === undefined || validRate(rate.cachedInput)) &&
      sample.inputTokens !== undefined &&
      sample.outputTokens !== undefined
    ) {
      const hit = sample.cachedInputTokens ?? 0;
      const cached = Number.isSafeInteger(hit) && hit >= 0 && hit <= sample.inputTokens ? hit : 0;
      estimate = amount([
        [rate.input, sample.inputTokens - cached],
        [rate.cachedInput ?? rate.input, cached],
        [rate.output, sample.outputTokens],
      ], 6);
      cost = Number(estimate);
    }
    const usageStatus = sample.usageStatus ?? 'reported';
    cost = reportedCost(cost);
    const costStatus = cost === undefined ? 'unknown' : billed === undefined ? 'estimated' : 'reported';
    samples.push({ ...sample, usageStatus, costStatus, cost });
    observation.meter.model(samples.at(-1)!, estimate);
    observation.owner?.chargeChild?.(samples.at(-1)!);
    observation.record(samples.at(-1)!, status);
  }
  function total(): TurnUsage {
    const entries = observation.meter.snapshot();
    const charges = entries.filter(entry => entry.unit === 'token');
    const cost = charges.some(entry => !entry.cost) ? null
      : reportedCost(Number(amount(charges.map(entry => [entry.cost!.amount, 1])))) ?? null;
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
