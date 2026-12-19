import { openAiModels } from '../models.js';
import { cachedTokens, FailedDecision } from '../failure.js';
import { reportedCost } from '../../usage/cost.js';
import type { DecisionInput, JevDecision } from '../../types/provider.js';

// Accept the official client's alpha.decisions resource. The host owns
// credentials, request deadlines and the SDK version.
/** Use OpenRouter for Jev decisions. */
export function openRouterJev(
  decisions: {
    create(
      input: { decisionsRequest: DecisionInput & { model: string } },
      options?: { signal: AbortSignal },
    ): Promise<{
      answers: unknown;
      usage: { inputTokens: number; outputTokens: number; cost?: number };
    }>;
  },
  model = 'typesafe/jev-1.14',
): JevDecision {
  return async (input, signal) => {
    signal?.throwIfAborted();
    const request = { decisionsRequest: { ...input, model } };
    const response = signal ? decisions.create(request, { signal }) : decisions.create(request);
    const result = await response.catch(error => new FailedDecision(error, model));
    if (result instanceof FailedDecision) return result;
    if (!result?.usage) return undefined;
    const { answers, usage } = result;
    if (![usage.inputTokens, usage.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0))
      return new FailedDecision(result, model);
    return {
      answers,
      cachedInputTokens: cachedTokens(usage),
      tokens: usage.inputTokens + usage.outputTokens,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cost: reportedCost(usage.cost),
    };
  };
}

// Accept the client's model factory and Decisions resource without importing either SDK.
/** Connect OpenRouter models to the AI SDK adapter. See the [default tiers](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/providers/openrouter.md). */
export function openRouterProvider(
  model: (id: string) => import('ai').LanguageModel,
  decisions: Parameters<typeof openRouterJev>[0],
  jevModel?: string,
) {
  return {
    /** Resolve an OpenRouter model ID to an AI SDK language model. */
    model,
    /** Classify requests and review proposals using OpenRouter Decisions. */
    jev: openRouterJev(decisions, jevModel),
    models: openAiModels(),
  };
}
