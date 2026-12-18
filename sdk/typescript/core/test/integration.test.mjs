import { defineTerminalTool } from '../dist/tools/terminal.js';
import { conversationContext } from '../dist/request/plan.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent, memoryBudgetStore, tool, ToolKind } from '@agent-inside/core';
import { createStructuredAgent } from '../dist/agent/response.js';
import { reservedResponseTokens, ReplyTool } from '@agent-inside/core/structured';
import { createAgentClient, createReplyDecoder, isEventStream, AgentClientError } from '@agent-inside/core/client';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
function choice(choice, confidence = 1) {
  return { type: 'choice', choice, confidence };
}
function provider(constraint) {
  return {
    async jev({ questions }) {
      return {
        tokens: 1,
        answers: questions.difficulty ? { difficulty: choice('routine'), constraint } : { review: choice('accept') },
      };
    },
    async transport() {
      return {
        status: 'calls',
        tokens: 5,
        cost: 0.01,
        calls: [{ name: ReplyTool.Answer, args: { message: 'ok' } }],
      };
    },
  };
}

test('one classification can return a static constraint, but ambiguous matches proceed normally', async () => {
  for (const [label, confidence, blocked] of [
    ['offline', 1, true],
    ['offline', 0.89, false],
    ['__proto__', 1, false],
    ['other', 1, false],
  ]) {
    const agent = createStructuredAgent({
      provider: provider(choice(label, confidence)),
      models,
      constraints: {
        offline: { description: 'Restore an interrupted operation', reply: { message: 'Check first' } },
      },
    });
    const result = await agent.run('status');
    assert.equal(result.reply.message, blocked ? 'Check first' : 'ok');
    assert.equal(result.usage.totalTokens, blocked ? 1 : 7);
    assert.equal(
      result.trace.some(row => row.stage === 'constraint'),
      blocked,
    );
  }
});

test('validated constraints stop the handler, never run for malformed input and stay off the wire', async () => {
  const calls = [];
  const tool = defineTerminalTool({
    name: 'read',
    description: 'Read',
    inputSchema: z.strictObject({ id: z.number() }),
    constraints: [
      async ({ id }) => {
        calls.push('guard');
        if (id !== 1) return { message: 'denied' };
      },
    ],
    execute() {
      calls.push('read');
      return { message: 'allowed' };
    },
  });
  assert.equal(await tool.execute({ args: { id: '1' } }), undefined);
  assert.equal((await tool.execute({ args: { id: 2 } })).message, 'denied');
  assert.equal((await tool.execute({ args: { id: 1 } })).message, 'allowed');
  assert.deepEqual(calls, ['guard', 'guard', 'read']);
  assert.equal('constraints' in tool, false);
});

test('shared storage restores threads and review counts separately from server-only traces', async () => {
  const rows = new Map();
  const usage = memoryBudgetStore();
  const storage = {
    conversations: {
      async load(id) {
        return rows.get(id);
      },
      async save(id, state) {
        rows.set(id, state);
      },
    },
    usage,
  };
  function make() {
    return createStructuredAgent({
      storage,
      provider: provider(),
      models,
      budget: { scope: 'a', limitTokens: 500 },
    });
  }
  const thread = make().startThread();
  const first = await thread.run('secret');
  assert.deepEqual(
    first.trace.map(row => row.stage),
    ['classify', 'route', 'generate', 'review', 'tool'],
  );
  assert.equal(first.trace.at(-1).name, ReplyTool.Answer);
  assert.equal(first.trace[1].confidence, 1);
  assert.equal(first.trace[2].verdict, 'accept');
  assert.ok(!JSON.stringify(first.trace).includes('secret'));
  const resumed = make().resumeThread(thread.id);
  const response = await resumed.handle(
    new Request('https://app.test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'again' }),
    }),
  );
  const wire = await response.json();
  assert.equal(wire.meta.budget.usedTokens, 14);
  assert.ok(!('trace' in wire));
  const stats = await usage.update(JSON.stringify(['a']), account => account.outcomes);
  assert.equal(stats[JSON.stringify(['routine', 'small'])].accepted, 2);
});

test('an atomic reservation keeps previous outcomes out of routing and receives only the new delta', async () => {
  const key = id => JSON.stringify(['routine', id]);
  const outcomes = {
    [key('small')]: { attempts: 10, accepted: 1, tokens: 200, cost: 1 },
    [key('medium')]: { attempts: 10, accepted: 10, tokens: 800, cost: 3 },
    [key('large')]: { attempts: 9, accepted: 9, tokens: 50, cost: 0.1 },
  };
  let saved;
  const budget = reservedResponseTokens({
    scope: 'org',
    period: () => 'month',
    limitTokens: 500,
    store: {
      async reserve() {
        return { status: 'reserved', id: '1', outcomes };
      },
      async settle(...args) {
        saved = args;
        return { usedTokens: 10 };
      },
    },
  });
  const turn = await createStructuredAgent({ budget, provider: provider(), models }).run('hi');
  assert.equal(turn.trace[1].selected, 'routine');
  assert.equal(turn.trace[2].model, 'small');
  assert.equal(turn.budget.usedTokens, 10);
  assert.deepEqual(saved, [
    'org',
    'month',
    '1',
    7,
    { [key('small')]: { attempts: 1, accepted: 1, tokens: 5, cost: 0.01 } },
  ]);
});

test('isolated context retains recent dialogue but cannot inherit a wider summary', () => {
  const source = {
    observations: [{ origin: { id: 'r' } }],
    memory: { checkpoint: { through: 'old', summary: 'private' } },
  };
  const history = [{ role: 'user', content: 'here', internal: 'secret' }];
  const result = conversationContext({ source, history, context: {}, isolated: true });
  assert.equal(result.memory, undefined);
  assert.deepEqual(result.dialogue, [{ role: 'user', content: 'here' }]);
  assert.deepEqual([...result.visibleTurnIds], ['r']);
  assert.equal(result.hasPriorContext, false);
  assert.equal(conversationContext({ source, history, context: {} }).hasPriorContext, true);
});

function envelope(data, meta = {}) {
  return {
    data,
    meta: { threadId: null, usage: { totalTokens: 1 }, ...meta },
  };
}

test('SSE progress treats a stage starting with a brace as text and preserves the final reply', async () => {
  const stages = [];
  const client = createAgentClient({
    endpoint: 'https://example.test',
    replySchema: z.object({ message: z.string() }),
    fetch: () =>
      createAgent({
        model: provider(),
        models,
        replies: {},
        tools: [
          {
            name: ReplyTool.Answer,
            description: 'Answer',
            parameters: {},
            async execute(_, { progress }) {
              await progress('{Searching}');
              return { message: 'done' };
            },
          },
        ],
      }).handle(new Request('https://example.test', { method: 'POST' }), { message: 'stock?', stream: true }),
  });
  const result = await client.send('stock?', { onProgress: stage => stages.push(stage) });
  assert.ok(stages.includes('{Searching}'));
  assert.equal(result.data.message, 'done');
});

test('a progress event requires a JSON stage and an optional string detail', () => {
  for (const data of ['interpret', '{}', '{"stage":1}', '{"stage":"lookup","detail":false}']) {
    const decoder = createReplyDecoder();
    assert.throws(() => decoder.feed('event: progress\ndata: ' + data + '\n\n'), { status: 502 });
  }
});

test('the fetch client handles UTF-8 fragments, progress, budget and server JSON errors', async () => {
  const events = [];
  const data = new TextEncoder().encode(
    'event: progress\ndata: {"stage":"interpret"}\n\nevent: reply\ndata: {"data":{"message":"Done ✓"},"meta":{"threadId":null,"usage":{"totalTokens":1},"budget":{"limitTokens":5,"usedTokens":1,"remainingTokens":4}}}\n\n',
  );
  const client = createAgentClient({
    replySchema: z.object({ message: z.string() }),
    endpoint: 'https://example.test',
    async fetch(_, init) {
      assert.equal(JSON.parse(init.body).message, 'hello');
      assert.match(init.headers.get('accept'), /event-stream/);
      return new Response(
        new ReadableStream({
          start(c) {
            for (const byte of data) c.enqueue(Uint8Array.of(byte));
            c.close();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      );
    },
  });
  const reply = await client.send('hello', { onProgress: stage => events.push(stage) });
  assert.equal(reply.data.message, 'Done ✓');
  assert.equal(reply.meta.budget.remainingTokens, 4);
  assert.deepEqual(events, ['interpret']);
  const unavailable = createAgentClient({
    endpoint: '/',
    fetch: async () => Response.json({ code: 'budget_busy', message: 'busy' }, { status: 429 }),
  });
  await assert.rejects(unavailable.send('hi'), { code: 'budget_busy', status: 429 });
});

test('the client only advances history after a whole reply and rejects duplicate or incomplete events', async () => {
  let advanced = 0;
  const history = {
    prepare() {
      return {
        body: { messages: ['hello'] },
        transcript: {
          advance(c) {
            advanced++;
            return c;
          },
        },
      };
    },
  };
  const endpoint = '/';
  const client = createAgentClient({
    replySchema: z.object({ message: z.string() }),
    endpoint,
    history,
    fetch: async () => Response.json(envelope({ message: 'ok' }, { checkpoint: { summary: 's', through: '1' } })),
  });
  assert.equal((await client.send('hello')).meta.checkpoint.through, '1');
  const broken = createAgentClient({
    endpoint,
    history,
    fetch: async () => new Response('event: reply\ndata: {}', { headers: { 'content-type': 'text/event-stream' } }),
  });
  await assert.rejects(broken.send('hello'), AgentClientError);
  assert.equal(advanced, 1);
  const decoder = createReplyDecoder();
  const frame = 'event: reply\ndata: {}\n\n';
  decoder.cumulative(frame);
  decoder.cumulative(frame);
  assert.throws(() => decoder.feed(frame), AgentClientError);
  await assert.rejects(decoder.finish(), AgentClientError);
});

test('cached input affects the estimate while reported charges take precedence', async () => {
  const sample = { inputTokens: 4, cachedInputTokens: 3, outputTokens: 1 };
  for (const cost of [undefined, 0, 0.4]) {
    const p = provider();
    const turn = await createStructuredAgent({
      provider: {
        transport: async () => ({ ...sample, ...(await p.transport()), cost }),
        jev: async input => ({ ...(await p.jev(input)), ...sample, tokens: 5, model: 'small', cost }),
      },
      models,
      rates: { small: { input: 10, cachedInput: 1, output: 20 } },
    }).run('example');
    assert.deepEqual(
      turn.usage.calls.map(s => s.stage),
      ['classify', 'generate', 'review'],
    );
    for (const call of turn.usage.calls) {
      assert.equal(call.cachedInputTokens, 3, call.stage);
      assert.equal(call.cost, cost ?? 33 / 1_000_000, call.stage);
    }
  }
});

test('cancellation during a guard stops subsequent guards and execution', async () => {
  const controller = new AbortController();
  const calls = [];
  const tool = defineTerminalTool({
    name: 'change',
    description: 'Change',
    inputSchema: z.strictObject({}),
    constraints: [
      async () => {
        calls.push('check');
        await Promise.resolve();
        controller.abort();
      },
      () => {
        calls.push('next');
      },
    ],
    execute: () => calls.push('write'),
  });
  const call = () => tool.execute({ args: {} }, { abortSignal: controller.signal });
  await assert.rejects(call, { name: 'AbortError' });
  await assert.rejects(call, { name: 'AbortError' });
  assert.deepEqual(calls, ['check']);
});

test('a numeric budget, including zero, cannot silently disable structured accounting', () => {
  for (const budget of [0, 50000]) {
    assert.throws(() => createStructuredAgent({ provider: provider(), models, budget }), /limitTokens/);
  }
});

for (const mode of ['json', 'sse']) {
  test(mode + ' validates the reply and metering before advancing the transcript', async () => {
    let advanced = 0;
    const turn = envelope({ text: 'done', finishReason: 'completed' });
    let payload = turn;
    const options = {
      endpoint: '/',
      history: {
        prepare: () => ({
          body: {},
          transcript: {
            advance() {
              advanced++;
            },
          },
        }),
      },
      fetch: async () =>
        mode === 'json'
          ? Response.json(payload)
          : new Response('event: reply\ndata: ' + JSON.stringify(payload) + '\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            }),
    };
    const client = createAgentClient(options);
    for (const invalid of [
      {},
      envelope({ ...turn.data, text: 12 }),
      envelope(turn.data, { usage: { tokens: 3 } }),
      envelope(turn.data, { usage: { totalTokens: -1 } }),
      envelope(turn.data, { budget: { remaining: 3 } }),
      envelope(turn.data, { checkpoint: { through: 'last' } }),
    ]) {
      payload = invalid;
      await assert.rejects(client.send('test'), { status: 502 });
    }
    const custom = createAgentClient({ ...options, replySchema: z.object({ message: z.string() }) });
    payload = envelope({ message: false }, { checkpoint: { through: 'last', summary: 'secret' } });
    await assert.rejects(custom.send('test'), { status: 502 });
    const controller = new AbortController();
    for (const parse of [() => new Date(), () => Promise.reject(new Error('private'))]) {
      const invalid = createAgentClient({ ...options, replySchema: z.unknown().transform(parse) });
      await assert.rejects(invalid.send('test'), { status: 502 });
    }
    const cancelling = createAgentClient({
      ...options,
      replySchema: z.unknown().transform(async () => {
        await Promise.resolve();
        controller.abort();
        return { message: 'late' };
      }),
    });
    await assert.rejects(cancelling.send('test', { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(advanced, 0);
    payload = turn;
    assert.equal((await client.send('test')).data.text, 'done');
    payload = envelope({ message: 'ok' });
    assert.equal((await custom.send('test')).meta.usage.totalTokens, 1);
    assert.equal(advanced, 2);
  });
}

test('custom transports validate JSON and SSE with the same payload and accounting contract', async () => {
  const replySchema = z.strictObject({ stock: z.number() });
  const reply = envelope({ stock: 12 }, { usage: { totalTokens: 42 } });
  const decoder = createReplyDecoder({ replySchema });
  decoder.feed('event: reply\ndata: ' + JSON.stringify(reply) + '\n\n');
  assert.deepEqual(await decoder.finish(), { ...reply, finishReason: 'completed' });
  assert.deepEqual(await createReplyDecoder({ replySchema }).finish(JSON.stringify(reply)), {
    ...reply,
    finishReason: 'completed',
  });
  for (const invalid of [
    envelope({ stock: '12' }),
    envelope(reply.data, { usage: { totalTokens: -1 } }),
    envelope(reply.data, { budget: {} }),
  ]) {
    await assert.rejects(createReplyDecoder({ replySchema }).finish(JSON.stringify(invalid)), {
      status: 502,
      code: 'invalid_response',
    });
  }
});

test('a malformed stream cannot later publish a prior valid reply', async () => {
  const decoder = createReplyDecoder({ replySchema: z.object({ stock: z.number() }) });
  decoder.feed('event: reply\ndata: {"stock":12}\n\n');
  assert.throws(() => decoder.feed('event: reply\ndata: {"stock":13}\n\n'), AgentClientError);
  await assert.rejects(decoder.finish(), AgentClientError);
});

test('XHR and fetch agree on stream type and error envelopes', () => {
  assert.equal(isEventStream('Text/Event-Stream ; charset=UTF-8'), true);
  assert.equal(isEventStream(null), false);
  assert.equal(isEventStream('text/event-stream-extra'), false);
  for (const body of [{ code: 'busy' }, '{"code":"busy"}']) {
    assert.equal(AgentClientError.fromResponse(429, body).code, 'busy');
  }
  assert.equal(AgentClientError.fromResponse(502, 'proxy').code, 'unknown');
});

test('client accepts async Valibot validation without a model converter', async () => {
  const v = await import('valibot');
  const replySchema = v.pipeAsync(
    v.strictObject({ n: v.number() }),
    v.transformAsync(async ({ n }) => ({ count: n })),
  );
  const decoder = createReplyDecoder({ replySchema });
  decoder.feed('event: reply\ndata: {"data":{"n":2},"meta":{"threadId":null,"usage":{"totalTokens":4}}}\n\n');
  assert.deepEqual(await decoder.finish(), {
    ...envelope({ count: 2 }, { usage: { totalTokens: 4 } }),
    finishReason: 'completed',
  });
  await assert.rejects(decoder.finish(), AgentClientError);
});

test('cancellation settles a pending reply without waiting for validation or advancing history', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const client = createAgentClient({
    endpoint: '/chat',
    fetch: async () => Response.json(envelope({ message: 'ok' })),
    replySchema: z.unknown().transform(async () => {
      started.resolve();
      return pending.promise;
    }),
    history: { prepare: () => ({ body: {}, transcript: { advance: assert.fail } }) },
  });
  const result = client.send('stock', { signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  pending.reject(new Error('late failure'));
});

test('structured clients validate controls before application schemas over JSON and SSE', async () => {
  const interrupt = { summary: 'Reserve?', interruptId: 'confirm', expiresAt: 100 };
  const meta = { threadId: 'thread', interrupt, usage: { totalTokens: 3 } };
  const data = { text: interrupt.summary };
  const replySchema = z.any().transform(() => assert.fail('Control reached business validation'));
  for (const stream of [true, false]) {
    function decode(payload) {
      const decoder = createReplyDecoder({ replySchema });
      if (!stream) return decoder.finish(JSON.stringify(payload));
      decoder.feed('event: reply\ndata: ' + JSON.stringify(payload) + '\n\n');
      return decoder.finish();
    }
    const result = await decode({ data, meta });
    assert.equal(result.finishReason, 'interrupted');
    assert.deepEqual(result.interrupt, interrupt);
    const detailed = {
      ...interrupt,
      title: 'Wine reservation',
      changes: { fee: { before: 0, after: 3000 }, seat: { after: { tables: ['A', 'B'], note: null } } },
      warnings: ['Outdoor seating only'],
    };
    assert.deepEqual((await decode({ data, meta: { ...meta, interrupt: detailed } })).interrupt, detailed);
    for (const fields of [
      { changes: null },
      { changes: [] },
      { changes: { fee: {} } },
      { changes: { fee: 3000 } },
      { changes: { fee: { after: 0, extra: 3000 } } },
      { warnings: 'Fee' },
      { warnings: [true] },
      { warnings: ['€'.repeat(6000)] },
      { title: 42 },
      { revision: 'hidden' },
      { idempotencyKey: 'private' },
    ]) {
      await assert.rejects(decode({ data, meta: { ...meta, interrupt: { ...detailed, ...fields } } }), {
        code: 'invalid_response',
      });
    }
    for (const malformed of [
      { data, meta: { ...meta, threadId: null } },
      { data, meta: { ...meta, checkpoint: { through: '1', summary: 'unsafe' } } },
      { data: { text: 'different' }, meta },
      { data: { ...data, finishReason: 'completed' }, meta },
    ])
      await assert.rejects(decode(malformed), { code: 'invalid_response' });
  }
});

test('reply plans reject request settings on literals and class instances alike', () => {
  class Settings {
    get transcript() {
      return assert.fail;
    }
  }
  for (const replies of [{ transcript: assert.fail }, new Settings()]) {
    assert.throws(() => createAgent({ model: provider(), models, replies }), /Request admission/);
  }
});

test('only visible reads extend the default reply generation budget', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    enabled: context => context.visible,
    execute: assert.fail,
  });
  for (const [visible, maxSteps, expected] of [
    [false, undefined, 2],
    [true, undefined, 5],
    [true, 1, 1],
    [false, 3, 3],
  ]) {
    const offers = [];
    const model = {
      ...provider(),
      async transport({ tools }) {
        offers.push(tools.map(t => t.name));
        return { status: 'calls', tokens: 1, calls: [{ name: 'unknown', args: {} }] };
      },
    };
    const agent = createAgent({ model, models, replies: { maxSteps }, tools: { stock } });
    const result = await agent.run('hello', { context: { visible } });
    assert.equal(result.reply.status, 422);
    assert.equal(offers[0].includes('stock'), visible);
    assert.equal(offers.length, expected);
  }
});
