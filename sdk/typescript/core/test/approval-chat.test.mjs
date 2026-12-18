import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalChat } from '../../../../examples/typescript/approval-chat.mjs';

const meta = { threadId: 'booking', usage: { totalTokens: 0 } };
function card(interruptId, summary) {
  return {
    data: { text: summary },
    meta: { ...meta, interrupt: { interruptId, summary, expiresAt: Date.now() + 60000 } },
  };
}

test('a renewed price needs a fresh decision and stale buttons cannot confirm it', async () => {
  const requests = [];
  const chat = createApprovalChat({
    chatEndpoint: '/chat',
    resumeEndpoint: '/resume',
    async fetch(url, { body }) {
      requests.push(JSON.parse(body));
      if (url === '/chat')
        return new Response(
          'event: progress\ndata: {"stage":"generate"}\n\nevent: reply\ndata: ' +
            JSON.stringify(card('first', 'Pay 100?')) +
            '\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      if (requests.length === 2) return Response.json(card('second', 'Pay 120?'));
      return Response.json({ data: { text: 'Declined', finishReason: 'completed' }, meta });
    },
  });
  const stages = [];
  const stop = chat.subscribe(() => stages.push(chat.getSnapshot().stage));
  await Promise.all([chat.send('Book'), chat.send('Duplicate')]);
  assert.ok(stages.includes('generate'));
  await chat.send('yes');
  await Promise.all([chat.decide('first', true), chat.decide('first', true)]);
  assert.equal(chat.getSnapshot().interrupt.summary, 'Pay 120?');
  await chat.decide('first', true);
  await chat.decide('second', false);
  assert.deepEqual(requests, [
    { message: 'Book' },
    { threadId: 'booking', interruptId: 'first', approved: true },
    { threadId: 'booking', interruptId: 'second', approved: false },
  ]);
  assert.equal(chat.getSnapshot().messages.at(-1).text, 'Declined');
  stop();
});

test('an uncertain resume blocks both automatic and repeated writes', async () => {
  let attempts = 0;
  const chat = createApprovalChat({
    chatEndpoint: '/chat',
    resumeEndpoint: '/resume',
    async fetch(url) {
      if (url === '/chat') return Response.json(card('first', 'Confirm?'));
      attempts++;
      throw Error('Lost response');
    },
  });
  await chat.send('Book');
  await chat.decide('first', true);
  await chat.decide('first', true);
  assert.equal(chat.getSnapshot().phase, 'error');
  assert.equal(attempts, 1);
});
