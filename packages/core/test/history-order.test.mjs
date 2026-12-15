import test from 'node:test';
import assert from 'node:assert/strict';
import { messageHistory } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { actionSdk } from './action-fixture.mjs';

async function render(turns, question, checkpoint, contextBytes, recall) {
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
    recall,
    tools: {},
    compaction: { bytes: 50000 },
    storage: { conversations: history.conversations },
  });
  const reply = await agent.run(question, { threadId: history.threadId, scope: ['test'] });
  assert.equal(reply.finishReason, 'completed');
  return prompt;
}

test('an explicit search can restore a parcel number outside the default tail', async () => {
  const turns = ['My parcel number is 123', 'ok', 'later', 'x'.repeat(1750), 'other', 'y'.repeat(1750), 'recent', 'ok'];
  const tail = await render(turns, 'parcel?', undefined, 1000);
  assert.match(tail, /missingHistory/);
  assert.doesNotMatch(tail, /My parcel number is 123/);
  const prompt = await render(turns, 'parcel?', undefined, 1000, {
    activeBudget: 500,
    searchable: (entry) => typeof entry === 'string' ? entry : entry.text,
  });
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

test('an unavailable correction never leaves its original request behind', async () => {
  const prompt = await render([
    'France only', 'French', 'Correction to Italy only', 'Italian',
    'later', 'x'.repeat(1750), 'other', 'y'.repeat(1750), 'recent', 'ok',
  ], 'France?', undefined, 1000);
  assert.match(prompt, /missingHistory/);
  assert.doesNotMatch(prompt, /France only/);
});

test('a keyword hit cannot revive a superseded request across a gap', async () => {
  const turns = [
    '配送先は東京都', '了解', '別件', '了解', '訂正、札幌へ', '了解',
    'later', 'x'.repeat(1750), 'other', 'y'.repeat(1750), 'recent', 'ok',
  ];
  for (const question of ['配送先は？', 'どこへ送る？']) {
    const prompt = await render(turns, question, undefined, 1000);
    assert.match(prompt, /missingHistory/);
    assert.doesNotMatch(prompt, /東京都/);
    const withCorrection = await render(turns, question, undefined, 1250);
    assert.match(withCorrection, /札幌/);
  }
});

test('a transcript restores the same authorized tail regardless of Japanese wording', async () => {
  const { transcriptFormat } = await import('@agent-inside/core/context');
  const chat = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ' },
    historyBytes: 450, maxTextLength: 200, metadata: () => ({}), facts: () => ({}),
  });
  const rows = ['配送先は東京', '了解', 'private', 'hidden', '訂正、札幌へ', '了解', '続き', 'はい']
    .map((text, i) => ({ id: String(i), text, speaker: i % 2 ? 'assistant' : 'user', time: i }));
  const restore = (question) => chat.restore(rows, question, String, (row) => row.id !== '2');
  const latest = restore('どこへ送る？');
  assert.deepEqual(restore('配送先は？'), latest);
  assert.match(JSON.stringify(latest), /札幌/);
  assert.doesNotMatch(JSON.stringify(latest), /private|hidden/);
});
