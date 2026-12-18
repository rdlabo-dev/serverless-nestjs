import type { FailureReason } from '../providers/failure.js';
import type { Tier } from '../routing/route-model.js';
import type { Repair } from '../loop/repair.js';
import type { ModelUsage, UsageStatus } from '../providers/contract.js';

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
