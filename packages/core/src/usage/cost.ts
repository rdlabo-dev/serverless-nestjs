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
  return new Promise((resolve) => {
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

// The settlement ledger may carry a lower bound that must not be published as a total.
export function publicTokenTotal(usage: {
  totalTokens: number | null;
  calls?: readonly { usageStatus?: string }[];
}) {
  return usage.calls?.some(call => call.usageStatus === 'unknown') ? null : usage.totalTokens;
}
