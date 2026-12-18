import type { Outcomes } from '../routing/outcomes.js';

/** One scoped account row: settled charges plus pending reservations. */
export interface MonthlyAccount {
  /** Per-model usage and reviewer decisions. */
  outcomes?: Outcomes;
  /** Settled token spend. */
  tokens: number;
  /** Settled dollar spend. */
  usd: string;
  /** Settled turns whose cost could not be priced. */
  unpriced: number;
  incompleteTokens?: boolean;
  /** Open reservations by hold id. */
  holds: Record<string, { tokens: number; usd: number; createdAt: number; expiresAt: number }>;
}

// Implement this operation as a transaction over one account key.
// Returning without committing the callback's changes is a storage error.
export interface BudgetStore {
  update<T>(key: string, change: (account: MonthlyAccount) => T): Promise<T>;
}

export function checkBudgetStore(store: BudgetStore | undefined, field: string) {
  if (store !== undefined && typeof store?.update !== 'function') throw new TypeError('Expected ' + field + '.update');
}
export function memoryBudgetStore(): BudgetStore {
  const accounts = new Map<string, MonthlyAccount>();
  return {
    async update(key, change) {
      const account = structuredClone(accounts.get(key) ?? { tokens: 0, usd: '0', unpriced: 0, holds: {} });
      const result = change(account);
      accounts.set(key, account);
      return result;
    },
  };
}
