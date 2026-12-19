import { optionalPrice, reportedCost } from '../../usage/cost.js';
import type { OpenRouter } from '@openrouter/sdk';
import type { Rates } from '../../types/usage.js';

function perMillion(value: unknown): number | undefined {
  const price = reportedCost(value);
  return price === undefined ? undefined : reportedCost(price * 1_000_000);
}

// Use the SDK's paged catalog. Only compare text token tariffs that apply
// without a fixed request fee. Actual provider cost always wins on settlement.
export function catalogRates(models: Pick<OpenRouter['models'], 'list'>): () => Promise<Rates> {
  let cached: Promise<Rates> | undefined;
  let expires = 0;
  async function load(): Promise<Rates> {
    const rates: Rates = Object.create(null);
    for await (const page of await models.list(undefined, { timeoutMs: 1000 })) {
      for (const { id, pricing, supportedParameters } of page.result.data) {
        if (!supportedParameters.includes('tools') || reportedCost(pricing.request ?? 0) !== 0) continue;
        const input = perMillion(pricing.prompt);
        const output = perMillion(pricing.completion);
        const cachedInput = perMillion(pricing.inputCacheRead);
        if (input !== undefined && output !== undefined)
          rates[id] = { input, output, ...(cachedInput !== undefined && { cachedInput }) };
      }
    }
    return rates;
  }
  return () => {
    if (!cached || Date.now() >= expires) {
      expires = Date.now() + 3600000;
      cached = optionalPrice(load, 1000).then(rates => {
        if (!rates) cached = undefined;
        return rates ?? {};
      });
    }
    return cached;
  };
}
