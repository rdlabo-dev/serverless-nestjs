import type { Rates, TurnUsage } from '../usage/accounting.js';
import type { Tier } from './route-model.js';

/** Persisted per-model review outcomes feeding cost-aware routing. */
export interface ModelStats {
  /** Generations that passed review. */
  accepted: number;
  /** Generations with a review verdict, including rejected ones. */
  attempts: number;
  tokens: number;
  /** Total cost; `null` once any charge was unpriced. */
  cost: number | null;
}
export type Outcomes = Record<string, ModelStats>;

// Count reviewed generations separately by task difficulty. Include failed
// attempts in spend and exclude missing verdicts from quality estimates.
export function modelHistory(initial: Outcomes = {}, minimum = 10) {
  if (!Number.isSafeInteger(minimum) || minimum < 1) throw new RangeError('Invalid sample minimum');
  const stats = new Map(Object.entries(structuredClone(initial)));
  function key(tier: Tier, id: string) {
    return JSON.stringify([tier, id]);
  }
  return {
    record(usage: TurnUsage) {
      for (const sample of usage.samples) {
        if (sample.stage !== 'generate' || !sample.model || !sample.difficulty) continue;
        const id = key(sample.difficulty, sample.model);
        const row = stats.get(id) ?? { accepted: 0, attempts: 0, tokens: 0, cost: 0 };
        row.tokens += sample.tokens;
        row.cost = row.cost === null || sample.cost === undefined ? null : row.cost + sample.cost;
        if (sample.verdict) {
          row.attempts++;
          if (sample.verdict === 'accept') row.accepted++;
        }
        stats.set(id, row);
      }
    },
    // Prefer actual spend per accepted generation when both models have
    // enough observations. Compare tokens only when neither reports a cost.
    observed(tier: Tier, id: string) {
      const row = stats.get(key(tier, id));
      if (!row || row.attempts < minimum) return;
      return {
        unit: row.cost === null ? 'tokens' : 'usd',
        value: row.accepted ? (row.cost ?? row.tokens) / row.accepted : Infinity,
      };
    },
    rates(tier: Tier, prices: Rates) {
      return Object.fromEntries(
        Object.entries(prices).map(([id, price]) => {
          const row = stats.get(key(tier, id));
          return [id, row && row.attempts >= minimum ? { ...price, successRate: row.accepted / row.attempts } : price];
        }),
      );
    },
    snapshot(): Outcomes {
      return structuredClone(Object.fromEntries(stats));
    },
  };
}
export type ModelHistory = ReturnType<typeof modelHistory>;

// This only informs future model selection. Never invalidate a settled turn
// or invite a repeated action because the optional statistics sink failed.
export async function recordRoutingOutcome(history: ModelHistory, usage: TurnUsage): Promise<void> {
  try {
    await history.record(usage);
  } catch {
    // The budget store already committed the authoritative usage.
  }
}

// Merge only the newly completed turn under the account lock.
export function mergeOutcomes(current: Outcomes, delta: Outcomes): Outcomes {
  const merged = new Map(Object.entries(current));
  for (const [key, next] of Object.entries(delta)) {
    const row = merged.get(key);
    merged.set(
      key,
      row
        ? {
            attempts: row.attempts + next.attempts,
            accepted: row.accepted + next.accepted,
            tokens: row.tokens + next.tokens,
            cost: row.cost === null || next.cost === null ? null : row.cost + next.cost,
          }
        : next,
    );
  }
  return Object.fromEntries(merged);
}
export function turnOutcomes(usage: TurnUsage) {
  if (!usage.samples?.length) return {};
  const history = modelHistory();
  history.record(usage);
  return history.snapshot();
}
