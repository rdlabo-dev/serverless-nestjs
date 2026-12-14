import { FailedDecision } from '../failure.js';
import { reportedCost } from '../../usage/cost.js';
import type { DecisionInput, JevDecision } from '../../routing/jev.js';

// Accept the official client's alpha.decisions resource. The host owns
// credentials, request deadlines and the SDK version.
export function openRouterJev(
  decisions: {
    create(input: { decisionsRequest: DecisionInput & { model: string } }): Promise<{
      answers: unknown;
      usage: { inputTokens: number; outputTokens: number; cost?: number };
    }>;
  },
  model = 'typesafe/jev-1.14',
): JevDecision {
  return async (input) => {
    const result = await decisions
      .create({ decisionsRequest: { ...input, model } })
      .catch((error) => new FailedDecision(error, model));
    if (result instanceof FailedDecision) return result;
    if (!result?.usage) return undefined;
    const { answers, usage } = result;
    if (![usage.inputTokens, usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0))
      return new FailedDecision(result, model);
    return {
      answers,
      tokens: usage.inputTokens + usage.outputTokens,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cost: reportedCost(usage.cost),
    };
  };
}

// Accept the client's model factory and Decisions resource without importing either SDK.
export function openRouterProvider(
  model: (id: string) => import('ai').LanguageModel,
  decisions: Parameters<typeof openRouterJev>[0],
  jevModel?: string,
) {
  return {
    model,
    jev: openRouterJev(decisions, jevModel),
    models: { routine: 'openai/gpt-4o-mini', reasoning: 'openai/gpt-4o', advanced: 'openai/gpt-5' },
  };
}
