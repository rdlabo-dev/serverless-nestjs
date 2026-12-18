import { expect, it, vi } from 'vitest';
import { createJevClassifier } from './jev.js';
import { openRouterJev } from '../providers/openrouter/decisions.js';
import { runtime } from '../loop/runtime.js';
import { routeForTurn } from './route-model.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
const intent = {
  type: 'choice',
  instructions: 'Which task?',
  criteria: { stock: 'inventory', other: 'other' },
} as const;

it('sends one OpenRouter Decisions request and accounts for both token counters', async () => {
  const create = vi.fn(async () => ({
    answers: {
      difficulty: { type: 'choice', choice: 'routine', confidence: 0.9 },
      intent: { type: 'choice', choice: 'stock' },
    },
    usage: { inputTokens: 6, outputTokens: 3 },
  }));
  const classify = createJevClassifier(openRouterJev({ create }), {
    context: { sku: 'red' },
    questions: { intent },
    criteria: { routine: 'Inventory lookup' },
  });
  const route = await routeForTurn(runtime().core, { models, classify }, 'stock?', { hasPriorContext: true });
  expect(route).toMatchObject({ tier: 'routine', tokens: 9, metadata: { intent: 'stock' } });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({
    decisionsRequest: {
      model: 'typesafe/jev-1.14',
      state: { question: 'stock?', hasPriorContext: true, sku: 'red' },
      questions: {
        intent,
        difficulty: expect.objectContaining({
          criteria: expect.objectContaining({ routine: 'Inventory lookup', advanced: expect.any(String) }),
        }),
      },
    },
  });
});

it('keeps usage and valid choices when another answer is malformed', async () => {
  const answers = {
    difficulty: { type: 'choice', choice: 'routine', confidence: 2 },
    intent: { type: 'choice', choice: 'stock' },
  };
  const classify = createJevClassifier(async () => ({ answers, tokens: 17 }), { questions: { intent } });
  expect(await classify('read', false)).toMatchObject({ tokens: 17, metadata: { intent: 'stock' } });
  expect((await routeForTurn(runtime().core, { models, classify }, 'read', { hasPriorContext: false })).tier).toBe(
    'reasoning',
  );
  answers.difficulty.confidence = 1;
  answers.intent.choice = 'constructor';
  const next = await classify('read', false);
  expect(next?.metadata.intent).toBeUndefined();
  expect(next?.choice).toBe('routine');
});

it('distinguishes skipped and unavailable classifications', async () => {
  const decide = vi.fn(async () => undefined);
  const classify = createJevClassifier(decide);
  expect((await routeForTurn(runtime().core, { models, classify }, '', { hasPriorContext: false })).tier).toBe(
    'routine',
  );
  expect(decide).not.toHaveBeenCalled();
  expect((await routeForTurn(runtime().core, { models, classify }, 'read', { hasPriorContext: false })).tier).toBe(
    'reasoning',
  );
});

it('does not force a tool on an uncertain decision or change the chosen model', async () => {
  for (const confidence of [undefined, 0.79, 0.8]) {
    const classify = createJevClassifier(
      async () => ({
        tokens: 4,
        answers: {
          difficulty: { type: 'choice', choice: 'routine', confidence: 1 },
          intent: { type: 'choice', choice: 'stock', confidence },
        },
      }),
      { questions: { intent }, minimumConfidence: { intent: 0.8 } },
    );
    const result = await classify('Which one?', true);
    expect(result?.choice).toBe('routine');
    expect(result?.metadata.intent).toBe(confidence === 0.8 ? 'stock' : undefined);
  }
});
