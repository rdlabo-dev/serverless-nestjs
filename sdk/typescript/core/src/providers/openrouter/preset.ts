import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { OpenRouter } from '@openrouter/sdk';
import { openRouterProvider } from './decisions.js';
import type { PresetProvider } from '../ai-sdk/managed.js';
import { catalogRates } from './catalog.js';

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
