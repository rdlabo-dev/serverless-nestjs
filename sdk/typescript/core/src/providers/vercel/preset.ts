import { cachedTokens, FailedDecision } from '../failure.js';
import { createGateway } from 'ai';
import type { PresetProvider } from '../../agent/managed.js';
import type { JevDecision } from '../../routing/jev.js';
import { reportedCost, tokenCount } from '../../usage/cost.js';

const model = 'typesafe-ai/jev';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// AI SDK 6 handles generation. Gateway's Decisions API accepts named choices
// in one batch and bills even refused answers.
function decisions(apiKey: string): JevDecision {
  return async ({ state, questions }, signal) => {
    signal?.throwIfAborted();
    const response = await fetch('https://ai-gateway.vercel.sh/v1/decisions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      body: JSON.stringify({
        model,
        input: JSON.stringify(state),
        questions: Object.entries(questions).map(([name, { instructions, criteria }]) => ({
          name,
          type: 'choice',
          instructions,
          choices: Object.entries(criteria).map(([value, description]) => ({ value, description })),
        })),
      }),
    }).catch(() => undefined);
    if (!response) return undefined;
    const data: unknown = await response.json().catch(() => undefined);
    if (!record(data)) return undefined;
    const usage = record(data.usage) ? data.usage : {};
    const inputTokens = tokenCount(usage.input_tokens);
    const outputTokens = tokenCount(usage.output_tokens);
    const tokens =
      tokenCount(usage.total_tokens) ??
      (inputTokens !== undefined && outputTokens !== undefined ? tokenCount(inputTokens + outputTokens) : undefined);

    const gateway = record(data.provider_metadata) ? data.provider_metadata.gateway : undefined;
    const cost = (record(gateway) ? reportedCost(gateway.cost) : undefined) ?? reportedCost(usage.cost);
    if (!response.ok || tokens === undefined) return new FailedDecision({ usage: { ...usage, cost } }, model);
    const answers: Record<string, unknown> = Object.create(null);
    if (Array.isArray(data.answers)) {
      for (const answer of data.answers) {
        if (!record(answer) || typeof answer.name !== 'string' || !Object.hasOwn(questions, answer.name)) continue;
        // A repeated name is ambiguous even when only one entry is a refusal.
        answers[answer.name] = Object.hasOwn(answers, answer.name) ? undefined : answer;
      }
    }
    return {
      answers,
      model,
      tokens,
      inputTokens,
      cachedInputTokens: cachedTokens(usage),
      outputTokens,
      cost,
    };
  };
}

/** Vercel AI Gateway with Jev decisions and three tool-calling model tiers. */
export function vercelGateway(apiKey: string): PresetProvider {
  if (!apiKey?.trim()) throw new TypeError('A Vercel AI Gateway API key is required');
  const key = apiKey.trim();
  return {
    model: createGateway({ apiKey: key }),
    jev: decisions(key),
    models: { routine: 'openai/gpt-4.1-mini', reasoning: 'openai/gpt-4.1', advanced: 'openai/gpt-5' },
  };
}
