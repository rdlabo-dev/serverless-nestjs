import test from 'node:test';
import assert from 'node:assert/strict';
import { messageHistory } from '@agent-inside/core/context';
import { aiSdkDecisions } from '@agent-inside/core/ai-sdk';
import { MockLanguageModelV3 } from 'ai/test';

const rows = [
  { id: 'a', role: 'assistant', content: 'unpaired' },
  { id: 'b', role: 'user', content: 'first' },
  { id: 'c', role: 'assistant', content: 'reply' },
  { id: 'd', role: 'user', content: 'next' },
  { id: 'e', role: 'assistant', content: 'answer' },
];
test('message history binds one request and translates checkpoints only at complete reply boundaries', async () => {
  const history = messageHistory(rows, { through: 'c', summary: 'earlier' });
  const state = await history.conversations.load('one');
  assert.deepEqual(state.history.messages, ['first', 'reply', 'next', 'answer']);
  assert.equal(state.checkpoint.through, '1');
  await assert.rejects(history.conversations.load('other'));
  await assert.rejects(history.conversations.save('other', state));
  await history.conversations.save('one', {
    ...state,
    checkpoint: { through: '3', summary: 'updated' },
  });
  assert.deepEqual(history.checkpoint(), { through: 'e', summary: 'updated' });
  const missing = messageHistory(rows, { through: 'gone', summary: 'stale' });
  assert.equal((await missing.conversations.load('one')).checkpoint, undefined);
  assert.throws(() => messageHistory([...rows, ...rows]));
});

test('model decisions keep usage for both valid and invalid choices', async () => {
  for (const choice of ['accept', 'wrong']) {
    const decide = aiSdkDecisions(
      new MockLanguageModelV3({
        modelId: 'reviewer',
        doGenerate: async () => ({
          content: [{ type: 'text', text: JSON.stringify({ review: choice }) }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: [],
        }),
      }),
    );
    const result = await decide({
      state: {},
      questions: {
        review: {
          type: 'choice',
          instructions: 'Check',
          criteria: { accept: 'yes', reject: 'no' },
        },
      },
    });
    assert.equal(result.tokens, 7);
    assert.equal(result.answers?.review.choice, choice === 'accept' ? choice : undefined);
  }
});
