import test from 'node:test';
import assert from 'node:assert/strict';
import { messageHistory } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { actionSdk } from './action-fixture.mjs';

async function render(turns, question, checkpoint, contextBytes) {
  const rows = turns.map((content, i) => ({ id: String(i), content, role: i % 2 ? 'assistant' : 'user' }));
  const history = messageHistory(rows, checkpoint);
  const provider = actionSdk([]);
  let prompt;
  provider.models.routine.doGenerate = async (input) => {
    prompt = JSON.stringify(input.prompt);
    return {
      content: [{ type: 'text', text: 'Italy' }],
      finishReason: { unified: 'stop' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      warnings: [],
    };
  };
  const agent = createAgent({
    provider,
    contextBytes,
    tools: {},
    compaction: { bytes: 50000 },
    storage: { conversations: history.conversations },
  });
  const reply = await agent.run(question, { threadId: history.threadId, scope: ['test'] });
  assert.equal(reply.finishReason, 'completed');
  return prompt;
}

test('a matching pending turn survives truncation of unrelated backlog', async () => {
  const prompt = await render(
    ['My parcel number is 123', 'ok', 'later', 'x'.repeat(1750), 'other', 'y'.repeat(1750), 'recent', 'ok'],
    'parcel?',
    undefined,
    1000,
  );
  assert.match(prompt, /My parcel number is 123/);
});

for (const checkpoint of [true, false]) {
  test(
    'recalled prose respects corrections ' + (checkpoint ? 'after a checkpoint' : 'in pending history'),
    async () => {
      const turns = [
        'France only',
        'French',
        'Correction to Italy only',
        'Italian',
        'later',
        'reply'.repeat(900),
        'other',
        'answer'.repeat(900),
        'recent',
        'value'.repeat(900),
      ];
      const prompt = await render(
        turns,
        'France?',
        checkpoint ? { through: '3', summary: 'Italy only' } : undefined,
        16384,
      );
      assert.match(prompt, /Italy only/);
      if (checkpoint) assert.doesNotMatch(prompt, /France only/);
      else {
        assert.equal(prompt.split('France only').length, 2);
        assert.ok(prompt.indexOf('France only') < prompt.indexOf('Italy only'));
      }
    },
  );
}

test('a search hit keeps the next correction across a later gap', async () => {
  const prompt = await render([
    'France only', 'French', 'Correction to Italy only', 'Italian',
    'later', 'x'.repeat(1750), 'other', 'y'.repeat(1750), 'recent', 'ok',
  ], 'France?', undefined, 1000);
  assert.match(prompt, /missingHistory/);
  assert.match(prompt, /France only/);
  assert.ok(prompt.indexOf('Italy only') > prompt.indexOf('France only'));
});
