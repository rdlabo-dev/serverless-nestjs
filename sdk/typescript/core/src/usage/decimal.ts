import { policy, policyText } from '../wasm.js';
import type { Rates, Sample } from '../types/usage.js';

function measure(facts: object) {
  const core = policy(JSON.stringify(facts));
  return policyText(core, core.measure());
}

export function price(sample: Sample, rate: Rates[string] | undefined, cost?: number) {
  const { inputTokens, outputTokens, cachedInputTokens } = sample;
  return (
    measure({
      cost,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      rate:
        cost === undefined && rate
          ? {
              input: typeof rate.input === 'number' ? rate.input : null,
              output: typeof rate.output === 'number' ? rate.output : null,
              cachedInput:
                rate.cachedInput === undefined || typeof rate.cachedInput === 'number' ? rate.cachedInput : null,
            }
          : undefined,
    }) || undefined
  );
}

export function amount(terms: readonly (readonly [number | string, number])[]) {
  const total = measure({ terms });
  if (!total) throw new RangeError('Invalid decimal amount');
  return total;
}

export function within(limit: number, unknown: boolean, terms: readonly (number | string)[]) {
  const result = measure({ terms: terms.map(value => [value, 1]), limit, unknown });
  if (!result) throw new RangeError('Invalid decimal amount');
  return result === 'true';
}
