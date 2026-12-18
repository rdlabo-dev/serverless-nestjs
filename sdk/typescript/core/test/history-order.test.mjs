import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, messageHistory } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { actionSdk } from './action-fixture.mjs';

async function render(turns, question, checkpoint) {
  const rows = turns.map((content, i) => ({ id: String(i), content, role: i % 2 ? 'assistant' : 'user' }));
  const history = messageHistory(rows, checkpoint);
  const provider = actionSdk([]);
  let prompt;
  provider.models.routine.doGenerate = async input => {
    prompt = JSON.stringify(input.prompt);
    return {
      content: [{ type: 'text', text: 'Italy' }],
      finishReason: { unified: 'stop' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      warnings: [],
    };
  };
  const agent = createAgent({ model: aiSdk(provider) }).threads({ conversations: history.conversations });
  const reply = await agent.run(question, { scope: ['reader'], threadId: history.threadId });
  assert.equal(reply.errorCode, undefined);
  return prompt;
}

for (const checkpoint of [true, false]) {
  test(
    'conversation history respects corrections ' + (checkpoint ? 'after a checkpoint' : 'in pending history'),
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
      const prompt = await render(turns, 'France?', checkpoint ? { through: '3', summary: 'Italy only' } : undefined);
      assert.match(prompt, /Italy only/);
      if (checkpoint) assert.doesNotMatch(prompt, /France only/);
      else {
        assert.equal(prompt.split('France only').length, 2);
        assert.ok(prompt.indexOf('France only') < prompt.indexOf('Italy only'));
      }
    },
  );
}

test('a keyword hit cannot revive a superseded request across a gap', async () => {
  const turns = detail => [
    'Ship to London',
    'Got it',
    'Another topic',
    'Got it',
    'Correction: send it to Leeds',
    'Got it',
    'later',
    detail,
    'other',
    'y'.repeat(25000),
    'recent',
    'ok',
  ];
  for (const question of ['Ship to which city?', 'Where should it go?']) {
    const prompt = await render(turns('x'.repeat(25000)), question);
    assert.match(prompt, /missingHistory/);
    assert.doesNotMatch(prompt, /London|Leeds/);
    const withCorrection = await render(turns('short'), question);
    assert.match(withCorrection, /Leeds/);
  }
});

test('a transcript restores the same authorized tail regardless of question wording', async () => {
  const { transcriptFormat } = await import('@agent-inside/core/context');
  const chat = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ' },
    historyBytes: 450,
    maxTextLength: 200,
    metadata: () => ({}),
    facts: () => ({}),
  });
  const rows = [
    'Ship to London',
    'Got it',
    'private',
    'hidden',
    'Correction: send it to Leeds',
    'Got it',
    'Continue',
    'Yes',
  ].map((text, i) => ({ id: String(i), text, speaker: i % 2 ? 'assistant' : 'user', time: i }));
  const restore = question => chat.restore(rows, question, String, row => row.id !== '2');
  const latest = restore('Where should it go?');
  assert.deepEqual(restore('Ship to which city?'), latest);
  assert.match(JSON.stringify(latest), /Leeds/);
  assert.doesNotMatch(JSON.stringify(latest), /private|hidden/);
});
