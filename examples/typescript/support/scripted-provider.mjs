// Deterministic test double for examples/typescript/offline.mjs. Real providers supply
// the model, reviewer and token counts in production.
import assert from 'node:assert/strict';
import { MockLanguageModelV3 } from 'ai/test';

export function scriptedProvider() {
  let decisions = 0;
  function call(toolName, sku) {
    return {
      type: 'tool-call',
      toolCallId: crypto.randomUUID(),
      toolName,
      input: JSON.stringify({ sku }),
    };
  }
  const text = value => ({ type: 'text', text: value });
  const steps = [
    call('stock', 'blue'), // Intentional error. Review should prevent this lookup.
    call('stock', 'red'),
    text('12 red bottles in stock.'),
    text('Six bottles would remain.'),
    text('Two cases of six cover the order.'),
    call('reserve', 'red'),
  ];
  const tiers = ['routine', 'routine', 'reasoning', 'routine'];
  const verdicts = ['arguments', 'accept', 'accept', 'accept', 'accept', 'accept', 'accept'];
  const choice = value => ({ type: 'choice', choice: value, confidence: 1 });
  const prompts = [];
  const proposed = [];
  function model(modelId) {
    return new MockLanguageModelV3({
      modelId,
      async doGenerate({ prompt }) {
        prompts.push(prompt);
        const part = steps.shift();
        assert.ok(part);
        if (part.type === 'tool-call') proposed.push(JSON.parse(part.input).sku);
        return {
          content: [part],
          finishReason: { unified: part.type === 'tool-call' ? 'tool-calls' : 'stop', raw: undefined },
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: [],
        };
      },
    });
  }
  const provider = {
    models: { routine: model('routine'), reasoning: model('reasoning'), advanced: model('advanced') },
    async jev({ questions }) {
      decisions++;
      if (questions.difficulty)
        return {
          tokens: 1,
          answers: { difficulty: choice(tiers.shift()), read: choice(prompts.length ? 'other' : 'stock') },
        };
      return { tokens: 1, answers: { review: choice(verdicts.shift()) } };
    },
  };

  return {
    provider,
    prompts,
    proposed,
    get decisions() {
      return decisions;
    },
  };
}
