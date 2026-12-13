import { expect, it } from 'vitest';
import { routeModel } from './route-model.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
const context = { hasPriorContext: false };

it('uses classifier confidence independently of wording and keeps auxiliary decisions', async () => {
  const policy = {
    models,
    classify: async () => ({ choice: 'routine' as const, confidence: 0.8, tokens: 7, metadata: 'stock' }),
  };
  const route = await routeModel(policy, 'stock', context);
  expect(route).toMatchObject({ tier: 'routine', metadata: 'stock', tokens: 7 });
  expect([0, 1, 2, 3].map(route.modelForAttempt)).toEqual(['small', 'medium', 'large', 'large']);
  for (const question of ['比較', '来月の３日', '1kg equivalent to 2g']) {
    expect((await routeModel(policy, question, context)).tier).toBe('routine');
  }
  expect((await routeModel(policy, '訂正', context)).tier).toBe('routine');
  expect((await routeModel(policy, '訂正', { hasPriorContext: true })).tier).toBe('routine');
  expect((await routeModel({ ...policy, minConfidence: 0.9 }, 'stock', context)).tier).toBe('reasoning');
  expect((await routeModel(policy, 'stock', { ...context, needsReasoning: true })).tier).toBe('reasoning');
});

it('distinguishes bypass, uncertain classification and explicit escalation', async () => {
  expect((await routeModel({ models }, 'stock', context)).tier).toBe('routine');
  expect((await routeModel({ models, classify: async () => undefined }, 'stock', context)).tier).toBe('reasoning');
  const route = await routeModel(
    { models, classify: async () => ({ choice: 'advanced', tokens: 1 }) },
    'stock',
    context,
  );
  expect(route.modelForAttempt(1)).toBe('large');
});

it('allows an explicit escalation policy while preserving explicit escalation and Jev confidence', async () => {
  const policy = {
    models,
    reasoningSignal: (question: string) => question.includes('comparer'),
    classify: async () => ({ choice: 'routine' as const, confidence: 1, tokens: 2 }),
  };
  expect((await routeModel(policy, 'comparer', context)).tier).toBe('reasoning');
  expect((await routeModel(policy, '比較', context)).tier).toBe('routine');
  expect((await routeModel(policy, '比較', { ...context, needsReasoning: true })).tier).toBe('reasoning');
  expect((await routeModel({ ...policy, classify: async () => undefined }, '比較', context)).tier).toBe('reasoning');
  expect((await routeModel({ models }, '歩留まり', context)).tier).toBe('routine');
});

it('uses prices per successful attempt without guessing an input/output mix or lowering capability', async () => {
  const rates = {
    small: { input: 1, output: 3, successRate: 0.25 },
    medium: { input: 2, output: 6 },
    large: { input: 1, output: 9 },
  };
  const policy = { models, rates };
  const route = await routeModel(policy, 'stock?', context);
  expect([0, 1, 2].map(route.modelForAttempt)).toEqual(['medium', 'large', 'large']);
  expect(
    (await routeModel({ ...policy, classify: async () => ({ choice: 'advanced', tokens: 1 }) }, 'stock?', context))
      .tier,
  ).toBe('advanced');
  expect((await routeModel({ ...policy, rates: { medium: rates.medium } }, 'stock?', context)).tier).toBe('routine');
  expect(
    (
      await routeModel({ ...policy, rates: { ...rates, small: { input: 1, output: 3 } } }, 'stock?', {
        ...context,
        needsReasoning: true,
      })
    ).tier,
  ).toBe('reasoning');
});

it('uses token counts only while both candidates are unpriced', async () => {
  const { modelHistory } = await import('./outcomes.js');
  const history = modelHistory({
    [JSON.stringify(['routine', 'small'])]: { attempts: 10, accepted: 10, cost: null, tokens: 500 },
    [JSON.stringify(['routine', 'large'])]: { attempts: 10, accepted: 10, cost: null, tokens: 400 },
  });
  expect((await routeModel({ models, history }, 'stock', context)).tier).toBe('advanced');
  for (const name of ['small', 'large']) {
    const rates = { [name]: { input: 500, output: 500 } };
    expect((await routeModel({ models, history, rates }, 'stock', context)).tier).toBe('routine');
  }
});
