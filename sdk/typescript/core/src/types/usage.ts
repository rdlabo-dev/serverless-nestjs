import type { Repair } from '../loop/repair.js';
import type { FailureReason, ModelUsage, Tier, UsageStatus } from './provider.js';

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

/** One metered quantity for a run, with its source, unit, reporting status and optional USD cost. */
export interface UsageRecord {
  readonly id: string;
  readonly runId: string;
  readonly source: string;
  readonly metric: string;
  readonly quantity: number | null;
  readonly unit: string;
  readonly status: UsageStatus;
  readonly cost?: {
    readonly currency: 'USD';
    readonly amount: string;
    readonly status: 'reported' | 'estimated';
  };
}

export interface TurnUsage {
  /** Whole-turn reported tokens, including classification, review and rejected attempts. */
  totalTokens: number;
  /** Whole-turn cost; `null` when any charge is unpriced rather than a misleading partial total. */
  cost: number | null;
  /** Every metered operation in order. */
  calls: readonly Sample[];
  entries?: readonly UsageRecord[];
  /** The turn stopped on its token budget. */
  budgetStopped?: true;
}

/** USD prices per million tokens by model. Optional success rates affect selection only. */
export type Rates = Record<string, { input: number; cachedInput?: number; output: number; successRate?: number }>;
