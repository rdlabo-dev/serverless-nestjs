import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, memoryThreadStore, tool } from '@agent-inside/core';
import { transcriptFormat } from '@agent-inside/core/context';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';
import { z } from 'zod';
import { lockedStore } from './action-fixture.mjs';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };

test('thread handles snapshot their owner and distinguish delimiters in scope keys', async () => {
  const transport = async () => ({
    status: 'calls',
    calls: [{ name: 'answer_question', args: { message: 'ok' } }],
    tokens: 1,
  });
  const agent = createAgent({ model: { models, jev: localProvider.jev, transport } }).threads({
    conversations: memoryThreadStore(),
  });
  const scope = ['a/b', 'c'];
  const thread = agent.startThread({ scope });
  scope[0] = 'changed';
  assert.equal((await thread.run('private')).text, 'ok');
  for (const owner of [['a', 'b/c'], scope, ['a/b', 'other']]) {
    const foreign = await agent.resumeThread(thread.id, { scope: owner }).run('foreign');
    assert.equal(foreign.errorCode, 'thread_not_found');
  }
  assert.equal((await agent.resumeThread(thread.id, { scope: ['a/b', 'c'] }).run('next')).text, 'ok');
});

const stages = ['classify', 'generate', 'review', 'tool'];
for (const stage of stages) {
  test('aborting on ' + stage + ' prevents that operation', async () => {
    const controller = new AbortController();
    const started = [];
    const stock = tool({
      kind: 'read',
      description: 'Stock',
      inputSchema: z.object({}),
      execute: () => started.push('tool'),
    });
    const model = {
      models,
      jev(input) {
        started.push(input.questions.difficulty ? 'classify' : 'review');
        return localProvider.jev(input);
      },
      async transport() {
        started.push('generate');
        return { status: 'calls', calls: [{ name: 'stock', args: {} }], tokens: 1 };
      },
    };
    const result = await createAgent({ model, tools: { stock } }).run('stock?', {
      signal: controller.signal,
      onEvent(event) {
        if ((event.type === 'tool.started' ? 'tool' : event.stage) === stage) controller.abort();
      },
    });
    assert.equal(result.finishReason, 'cancelled');
    assert.deepEqual(started, stages.slice(0, stages.indexOf(stage)));
  });
}

test('incomplete usage stays unknown across thread replies, SSE and completion events', async () => {
  const transport = async () => ({
    status: 'calls',
    calls: [{ name: 'answer_question', args: { message: 'ok' } }],
    tokens: 7,
    inputTokens: 7,
    usageStatus: 'unknown',
  });
  const thread = createAgent({ model: { models, jev: localProvider.jev, transport } }).startThread();
  const events = [];
  const run = thread.runStreamed('red', { onEvent: event => events.push(event) });
  assert.match(await (await run.toResponse()).text(), /"totalTokens":null/);
  assert.equal(events.at(-1).totalTokens, null);
  for (const result of [await run.result, await thread.run('again')]) {
    assert.equal(result.finishReason, 'completed');
    assert.equal(result.usage.totalTokens, null);
    assert.equal((await result.toResponse().json()).meta.usage.totalTokens, null);
  }
});

test('large read results stay in thread storage but are bounded for generation and review', async () => {
  const conversations = lockedStore();
  const data = 'x'.repeat(256 * 1024);
  const stock = tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: () => ({ data }) });
  const prompts = [];
  const reviews = [];
  const model = {
    models,
    jev(input) {
      if (input.questions.review) reviews.push(JSON.stringify(input.state));
      return localProvider.jev(input);
    },
    async transport({ input }) {
      prompts.push(JSON.stringify(input));
      const call =
        prompts.length === 1
          ? { name: 'stock', args: {} }
          : { name: 'answer_question', args: { message: 'Narrow the search' } };
      return { status: 'calls', calls: [call], tokens: 1 };
    },
  };
  const agent = createAgent({ model, tools: { stock } }).threads({ conversations });
  assert.equal((await agent.run('stock?', { scope: ['owner'] })).text, 'Narrow the search');
  for (const input of [prompts[1], reviews[1]]) {
    assert.match(input, /outputOmitted/);
    assert.ok(input.length < 4096);
  }
  assert.ok(JSON.stringify(conversations.rows.values().next().value).includes(data));
});

const timeline = transcriptFormat({
  tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
  maxTextLength: 100,
  metadata: date => ({ date }),
  facts: () => ({}),
});
const rows = [
  { speaker: 'user', id: 'u', time: 1, text: 'old' },
  { speaker: 'assistant', id: 'a', time: 2, text: 'done' },
  { speaker: 'user', id: 'q', time: 3, text: 'retry' },
];
test('client-owned threads retain trailing UI events and report a saved question once', () => {
  const previous = timeline.openTurn([], 'old', { date: String });
  previous.event('UI ', 'stale');
  previous.reply('done');
  previous.event('UI ', 'next');
  assert.throws(() => previous.event('Q ', 'injected'));
  const turn = timeline.openTurn(rows, 'retry', {
    date: String,
    saved: rows[2],
    previous,
  });
  const packed = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(packed.messages, ['Q old', 'A done', 'UI next', 'Q retry']);
  assert.deepEqual(packed.observations.at(-1).origin, { id: 'q', time: 3, date: '3' });
  assert.deepEqual(turn.request({}, { maxBytes: 4096 }), packed);
});
test('a filtered selection cannot inherit an unrelated summary or UI operation', () => {
  const turn = timeline.openTurn(rows, 'new', {
    date: String,
    previous: { events: ['UI stale'] },
    include: () => false,
  });
  const request = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(request.messages, ['Q new']);
  assert.equal(request.memory, undefined);
});

test('changing selection drops old screen actions even when the destination has prior turns', () => {
  const previous = { scope: 'B', events: ['UI private B'] };
  const open = scope => timeline.openTurn(rows, 'again', { date: String, scope, previous, include: q => q.id === 'u' });
  assert.deepEqual(open('A').request({}, { maxBytes: 4096 }).messages, ['Q old', 'A done', 'Q again']);
  assert.deepEqual(open('B').request({}, { maxBytes: 4096 }).messages, ['Q old', 'A done', 'UI private B', 'Q again']);
  assert.equal(open('A').request({}, { maxBytes: 4096 }).memory, undefined);
});

test('a live reply excludes private transcript fields and always keeps the current question', () => {
  const format = transcriptFormat({
    tags: { user: 'Q ', assistant: 'A ' },
    maxTextLength: 100,
    metadata: () => ({}),
    facts: row => row,
  });
  const turn = format.openTurn([], 'hello', { date: String });
  for (const trimTail of ['messages', 'observations', 'memory'])
    assert.throws(() => turn.request({}, { maxBytes: 20, trimTail }), /Cannot trim/);
  turn.reply('safe', {
    ...rows[1],
    context: 'private',
    checkpoint: { summary: 'secret' },
    stock: 5,
    turn: 3,
  });
  const wire = turn.request({}, { maxBytes: 4096 });
  assert.deepEqual(wire.messages, ['Q hello', 'A safe']);
  assert.deepEqual(JSON.parse(JSON.stringify(wire.observations)), [{ turn: 1, stock: 5 }]);
});
