import { optionalPrice, reportedCost } from '../../usage/cost.js';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { OpenRouter } from '@openrouter/sdk';
import { openRouterProvider } from './decisions.js';
import type { PresetProvider } from '../ai-sdk/managed.js';
import type { Rates } from '../../types/usage.js';

function perMillion(value: unknown): number | undefined {
  const price = reportedCost(value);
  return price === undefined ? undefined : reportedCost(price * 1_000_000);
}

// Use the SDK's paged catalog. Only compare text token tariffs that apply
// without a fixed request fee. Actual provider cost always wins on settlement.
/** Load eligible text token rates from the OpenRouter model catalog. */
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

/** Preset connection for the managed assistant: Jev, three tiers and optional catalog pricing. */
export function openRouter(apiKey: string, options: { pricing?: 'catalog' | false } = {}): PresetProvider {
  if (!apiKey?.trim()) throw new TypeError('An OpenRouter API key is required');
  const client = new OpenRouter({ apiKey });
  return {
    ...openRouterProvider(createOpenRouter({ apiKey }), client.alpha.decisions),
    ...(options.pricing !== false && { prices: catalogRates(client.models) }),
  };
}

export { openRouterProvider, openRouterJev } from './decisions.js';
