import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent } from '@agent-inside/core';
import { defineProvider } from '@agent-inside/core/provider';

const capable = { tools: true, maxOutputTokens: true };
const options = {
  models: { routine: 'small', reasoning: 'small', advanced: 'large' },
  capabilities: { small: { tools: false, maxOutputTokens: false }, large: capable },
  async decide({ questions }) {
    const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
    return { tokens: 1, answers: questions.difficulty ? { difficulty: choice('routine') } : { review: choice('accept') } };
  },
  async generate() {
    return { tokens: 3, status: 'calls', calls: [{ name: 'answer_question', args: { message: '12 bottles' } }] };
  },
};

test('custom provider promotes incapable tiers before routing, preserving limits and accounting', async () => {
  const requests = [];
  const provider = defineProvider({
    ...options,
    async generate(query) {
      requests.push(query);
      return options.generate();
    },
  });
  const agent = createAgent({ provider });
  const result = await agent.run('Stock?', { limits: { maxOutputTokens: 100 }, signal: new AbortController().signal });
  assert.equal(result.text, '12 bottles');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'large');
  assert.equal(requests[0].maxOutputTokens, 100);
  assert.ok(requests[0].signal instanceof AbortSignal);
  assert.equal(result.usage.totalTokens, 5);
});

test('incompatible or undeclared models fail before classification', () => {
  assert.throws(() => defineProvider({ ...options, models: 'unknown' }), /capabilities/);
  assert.throws(() => defineProvider({ ...options, models: 'small' }), /tool calls/);
  const provider = defineProvider({ ...options, models: 'large' });
  assert.throws(() => createAgent({ provider, models: { routine: 'small' } }), /Unsupported provider model/);
});

test('per-run output limits use only compatible models after overrides', async () => {
  const calls = [];
  const provider = defineProvider({
    ...options,
    capabilities: { small: { tools: true, maxOutputTokens: false }, large: capable },
    async generate({ model, maxOutputTokens }) {
      calls.push([model, maxOutputTokens]);
      return options.generate();
    },
  });
  const limits = { maxOutputTokens: 32 };
  const mixed = createAgent({ provider });
  await mixed.run('Stock?');
  await mixed.run('Stock?', { limits });
  const restricted = createAgent({ provider, models: { routine: 'large', reasoning: 'large' } });
  await restricted.run('Stock?', { limits });
  assert.deepEqual(calls, [['small', undefined], ['large', 32], ['large', 32]]);
});
