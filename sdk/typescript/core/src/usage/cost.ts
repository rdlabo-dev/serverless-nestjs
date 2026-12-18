import { policy } from '../wasm.js';
import type { TurnUsage } from '../types/usage.js';
import { amount } from './decimal.js';

// Some gateways serialize USD as a decimal string. Never coerce missing
// values, booleans or empty strings to a free request.
export function reportedCost(value: unknown): number | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return validRate(value) ? value : undefined;
}

export function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function validRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0;
}

// Price lookups may be shared across turns. Cancel only this caller's wait.
export function optionalPrice<T>(
  load: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T | undefined> {
  if (timeoutMs <= 0 || signal?.aborted) return Promise.resolve(undefined);
  return new Promise(resolve => {
    function finish(value?: T) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(value);
    }
    const stop = () => finish();
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    Promise.resolve().then(load).then(finish, stop);
  });
}

// The settlement ledger keeps a lower bound. Only complete totals may leave the turn.
// An exception can leave just the meter records, without a returned call list.
export function usageSummary<T extends number | null>({
  totalTokens: knownTokens,
  calls,
  entries,
  cost,
}: {
  totalTokens: T;
  calls?: readonly { usageStatus?: string }[];
  entries?: readonly { unit: string; status: string }[];
  cost?: number | null;
}) {
  const incomplete = calls
    ? calls.some(call => call.usageStatus === 'unknown')
    : entries?.some(entry => entry.unit === 'token' && entry.status === 'unknown');
  const total = policy().complete_tokens(knownTokens ?? NaN, !!incomplete);
  return { knownTokens, totalTokens: Number.isNaN(total) ? null : total, cost: cost ?? null };
}

// Detailed records preserve fractions lost by the numeric summary. Never
// substitute a missing record for a known charge or trust conflicting amounts.
export function settledUSD(usage: TurnUsage) {
  const calls = usage.calls ?? [];
  const details = usage.entries?.filter(entry => entry.unit === 'token');
  if (details && details.length !== calls.length) throw new RangeError('Inconsistent cost records');
  if (!calls.length) return amount([[usage.cost ?? 0, 1]]);
  const total = amount(
    calls.map((call, i) => {
      const cost = call.cost;
      const exact = details?.[i]?.cost;
      if (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) throw new RangeError('Invalid cost');
      if (exact && (exact.currency !== 'USD' || Number(exact.amount) !== cost))
        throw new RangeError('Inconsistent cost record');
      return [exact?.amount ?? cost ?? 0, 1];
    }),
  );
  if (usage.cost !== null && Number(total) !== usage.cost) throw new RangeError('Inconsistent usage total');
  return total;
}
