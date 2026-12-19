import type { TurnUsage } from '../types/usage.js';

/** Per-model usage and reviewer decisions, grouped by task difficulty. */
export interface ModelStats {
  /** Generations that passed review. */
  accepted: number;
  /** Generations with a review verdict, including rejected ones. */
  attempts: number;
  tokens: number;
  /** Total cost; `null` once any charge was unpriced. */
  cost: number | null;
}
/** Model statistics keyed by difficulty and model identifier. */
export type Outcomes = Record<string, ModelStats>;

// Count reviewed generations separately by task difficulty. Include failed
// attempts in spend and exclude missing verdicts from review counts.
/** Track generation costs and review verdicts by model and difficulty. */
export function modelHistory(initial: Outcomes = {}) {
  const stats = new Map(Object.entries(structuredClone(initial)));
  return {
    /** Add generation costs and reviewer verdicts from a turn. */
    record(usage: TurnUsage) {
      for (const sample of usage.calls) {
        if (sample.stage !== 'generate' || !sample.model || !sample.difficulty) continue;
        const id = JSON.stringify([sample.difficulty, sample.model]);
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
    /** Return an independent copy of the model statistics. */
    snapshot(): Outcomes {
      return structuredClone(Object.fromEntries(stats));
    },
  };
}
export type ModelHistory = ReturnType<typeof modelHistory>;

// A statistics failure must never invalidate a settled turn or invite a repeated action.
export async function recordModelUsage(history: ModelHistory, usage: TurnUsage): Promise<void> {
  try {
    await history.record(usage);
  } catch {
    // The budget store already committed the authoritative usage.
  }
}

// Merge only the newly completed turn under the account lock.
/** Add a newly completed turn's statistics to an existing history. */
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
  if (!usage.calls?.length) return {};
  const history = modelHistory();
  history.record(usage);
  return history.snapshot();
}
