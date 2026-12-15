import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV3 } from 'ai/test';
import { createAgent } from '@agent-inside/core';
import { localProvider } from '../../../examples/support/local-provider.mjs';

function setup(configure = () => {}) {
  const calls = [], decisions = [], saved = [], events = [];
  function model(modelId) {
    return new MockLanguageModelV3({
      modelId,
      async doGenerate({ prompt }) {
        calls.push({ modelId, prompt });
        return {
          content: [{ type: 'text', text: 'Accepted.' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: [],
        };
      },
    });
  }
  const provider = {
    models: { routine: model('small'), reasoning: model('vision'), advanced: model('mixed') },
    media: {
      vision: { mediaTypes: ['image/png'], maxBytes: 8 },
      mixed: { mediaTypes: ['image/png', 'audio/wav', 'application/pdf'], maxBytes: 16 },
    },
    jev(input) {
      decisions.push(input);
      return localProvider.jev(input);
    },
  };
  configure(provider);
  let loads = 0;
  const agent = createAgent({
    provider, onEvent: e => events.push(e),
    storage: { conversations: { load: async () => { loads++; return saved.at(-1); }, save: async (_, value) => saved.push(value) } },
  });
  return { agent, calls, decisions, saved, events, loads: () => loads };
}
function image() {
  return { type: 'image', mediaType: 'image/png', data: new Uint8Array([87, 88, 89, 90]) };
}
test('media stays ordered and private to generation, even when the caller mutates the buffer', async () => {
  const { agent, calls, decisions, saved, events } = setup();
  const part = image();
  const thread = agent.startThread({ scope: ['owner'] });
  const run = thread.runStreamed({ content: [
    { type: 'text', text: 'Look' }, part, { type: 'text', text: 'Listen' },
    { type: 'audio', mediaType: 'audio/wav', data: new Uint8Array([1, 2]) },
  ] });
  part.data.fill(0);
  assert.equal((await run.result).text, 'Accepted.');
  assert.equal(calls[0].modelId, 'mixed');
  const parts = calls[0].prompt.at(-1).content;
  assert.deepEqual(parts.map(p => p.text ?? p.mediaType), ['Look', 'image/png', 'Listen', 'audio/wav']);
  assert.deepEqual([...Buffer.from(parts[1].data, 'base64')], [87, 88, 89, 90]);
  assert.equal((await thread.run('What next?')).text, 'Accepted.');
  assert.ok(saved.length && decisions.length && events.length);
  assert.doesNotMatch(JSON.stringify([saved, decisions, events, calls[1]]), /image\/png|audio\/wav|V1hZWg|87,88,89/);
});
test('unsupported inputs never reach routing, storage or inference', async () => {
  const { agent, calls, decisions, saved, loads } = setup();
  for (const media of [{ ...image(), mediaType: 'image/gif' }, { ...image(), data: new Uint8Array(17) }]) {
    await assert.rejects(agent.run({ content: [media] }, { scope: ['owner'] }), /attachments/);
  }
  assert.equal(loads(), 0);
  assert.deepEqual([calls, decisions, saved], [[], [], []]);
});

test('image-only questions select vision while text-only parts retain normal routing', async () => {
  const { agent, calls } = setup();
  const thread = agent.startThread({ scope: ['owner'] });
  assert.equal((await thread.run({ content: [image()] })).text, 'Accepted.');
  assert.equal((await thread.run({ content: [{ type: 'text', text: 'Next' }] })).text, 'Accepted.');
  assert.deepEqual(calls.map(c => c.modelId), ['vision', 'small']);
});

test('empty or malformed attachments fail before provider work', async () => {
  const { agent, calls, decisions } = setup();
  for (const content of [[], [{ ...image(), mediaType: 'audio/wav' }], [{ ...image(), data: new Uint8Array() }]]) {
    assert.equal((await agent.run({ content }, { scope: ['owner'] })).errorCode, 'invalid_request');
  }
  assert.deepEqual([calls, decisions], [[], []]);
});

test('a MIME-sensitive provider receives the admitted type even with a misleading signature', async () => {
  const { agent, calls } = setup();
  await agent.run({ content: [{ ...image(), data: Buffer.from('GIF89a') }] }, { scope: ['owner'] });
  assert.equal(calls[0].prompt.at(-1).content[0].mediaType, 'image/png');
});

test('different providers cannot share an attachment allowlist entry', () => {
  assert.throws(() => setup(({ models }) => {
    models.advanced = new MockLanguageModelV3({ provider: 'external', modelId: 'vision' });
  }), /Ambiguous/);
});

test('difficulty cannot be downgraded to satisfy attachment constraints', async () => {
  const { agent, calls } = setup(provider => {
    delete provider.media.mixed;
    provider.jev = async () => ({ tokens: 1, answers: {
      difficulty: { type: 'choice', choice: 'advanced', confidence: 1 },
    } });
  });
  const result = await agent.run({ content: [image()] }, { scope: ['owner'] });
  assert.notEqual(result.finishReason, 'completed');
  assert.equal(calls.length, 0);
});

test('model catalogs may expose tiers through prototype getters', async () => {
  const { agent, calls } = setup(provider => {
    const { routine, reasoning, advanced } = provider.models;
    provider.models = new class {
      get routine() { return routine; }
      get reasoning() { return reasoning; }
      get advanced() { return advanced; }
    }();
  });
  await agent.run('Hello', { scope: ['owner'] });
  assert.equal(calls[0].modelId, 'small');
});
