import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent, immediateReply, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { ReplyTool } from '@agent-inside/core/structured';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

function post(input, accept = 'application/json') {
  return new Request('https://example.test/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept },
    body: JSON.stringify(input),
  });
}
const models = { routine: 'a', reasoning: 'b', advanced: 'c' };

test('one authorized stock read per turn, including streamed and resumed turns', async () => {
  const calls = [];
  const stock = tool({
    kind: 'read',
    description: 'Look up stock',
    inputSchema: z.object({ sku: z.string() }),
    enabled: ctx => ctx.canRead,
    execute({ sku }, { context }) {
      calls.push([context.shop, sku]);
      return { sku, count: 12 };
    },
  });
  const agent = createAgent({ model: aiSdk(localProvider), tools: { stock } });
  const context = { canRead: true, shop: 'private-shop' };
  const first = await agent.run('red', { context });
  const second = await agent.resumeThread(first.threadId).runStreamed('blue', { context }).result;
  for (const turn of [first, second]) {
    assert.equal(turn.finishReason, 'completed');
    assert.doesNotMatch(turn.text, /private-shop/);
    assert.equal(turn.threadId, first.threadId);
    assert.ok(turn.usage.totalTokens > 0);
  }
  assert.deepEqual(calls, [
    ['private-shop', 'red'],
    ['private-shop', 'blue'],
  ]);
});

test('typed clarification keeps choices and review across direct and HTTP calls', async () => {
  let generations = 0;
  const provider = {
    jev: localProvider.jev,
    async transport() {
      generations++;
      return {
        status: 'calls',
        tokens: 2,
        calls: [{ name: ReplyTool.Ask, args: { message: 'red or blue?', options: ['red', 'blue'] } }],
      };
    },
  };
  const agent = createAgent({ model: provider, models, replies: {} });
  const turn = await agent.run('Stock?');
  assert.deepEqual(turn.reply.replyOptions, ['red', 'blue']);
  assert.deepEqual(
    turn.usage.calls.map(c => c.stage),
    ['classify', 'generate', 'review'],
  );
  const response = await agent.handle(post({ message: 'Stock?' }));
  assert.deepEqual((await response.json()).data, turn.reply);
  assert.equal((await agent.handle(post({ message: 'Stock?', context: {} }))).status, 400);
  assert.equal(generations, 2);
});

test('validated screen input cannot supply authority or force a model call', async () => {
  let preparations = 0;
  const agent = createAgent({
    model: { jev: assert.fail, transport: assert.fail, models },
    tools: {},
    request: {
      schema: z.object({ shop: z.string() }),
      prepare(input, context) {
        preparations++;
        return context?.shop === input.shop
          ? immediateReply({ message: 'Selected' })
          : new Response(null, { status: 403 });
      },
    },
  });
  const context = { shop: 'a' };
  const responses = await Promise.all([
    agent.handle(post({ shop: 'a' }, 'text/event-stream'), { context }),
    agent.handle(post({ shop: 'a', context })),
    agent.handle(post({ shop: false }), { context }),
  ]);
  assert.deepEqual(
    responses.map(r => r.status),
    [200, 403, 400],
  );
  assert.equal((await responses[0].json()).meta.usage.totalTokens, 0);
  assert.equal(preparations, 2);
});

test('provider tiers resolve once with overrides before the first turn', async () => {
  const ids = [];
  const model = aiSdk(
    {
      jev: localProvider.jev,
      models,
      model(id) {
        ids.push(id);
        return localProvider.models.routine;
      },
    },
    { advanced: 'override' },
  );
  createAgent({ model });
  assert.deepEqual(ids, ['a', 'b', 'override']);
});

test('reply tools see only the current turn context on direct, HTTP and thread calls', async () => {
  const offered = [];
  const sent = [];
  let lookup = false;
  const model = {
    models,
    async jev(input) {
      sent.push(JSON.stringify(input));
      const result = await localProvider.jev(input);
      delete result.answers.read;
      return result;
    },
    async transport(input) {
      sent.push(JSON.stringify(input));
      const { tools } = input;
      if (lookup) {
        lookup = false;
        return { status: 'calls', tokens: 2, calls: [{ name: 'stock', args: {} }] };
      }
      offered.push(tools.some(t => t.name === 'stock'));
      return {
        status: 'calls',
        tokens: 2,
        calls: [{ name: ReplyTool.Ask, args: { message: 'red or blue?', options: ['red', 'blue'] } }],
      };
    },
  };
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({}),
    enabled: context => context.canRead,
    execute: (_, { context }) => ({ count: context.count }),
  });
  const agent = createAgent({ model, tools: { stock }, replies: {} });
  const staff = { context: { canRead: true, count: 123456 } };
  const guest = { context: { canRead: false } };
  await agent.run('Stock?', staff);
  await agent.handle(post({ message: 'Stock?' }), guest);
  const thread = agent.thread({ scope: ['staff'] });
  lookup = true;
  await thread.runStreamed('Stock?', staff).result;
  assert.match(sent.join(''), /123456/);
  sent.length = 0;
  await agent.thread({ scope: ['guest'] }).run('Stock?', guest);
  assert.doesNotMatch(sent.join(''), /123456/);
  assert.deepEqual(offered, [true, false, true, false]);
});

test('reply configuration keeps inherited budget and rejects misplaced grants', async () => {
  const model = { models, jev: assert.fail, transport: assert.fail };
  const replies = Object.create({ budget: { limitTokens: 0 } });
  const agent = createAgent({ model, replies });
  assert.equal((await agent.run('hello')).reply.status, 429);
  for (const invalid of [{ budget: { limitTokens: 0 } }, { limits: { maxTokens: 0 } }, { threadId: 'other' }]) {
    await assert.rejects(async () => agent.run('hello', invalid), TypeError);
    assert.throws(() => createAgent(Object.assign(Object.create(invalid), { model, replies: {} })), TypeError);
  }
  assert.throws(() => createAgent({ model, replies: Object.create({ permissions: ['read'] }) }), TypeError);
});

test('handle negotiates JSON and SSE through the same conversation runtime', async () => {
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }) => ({ sku, count: 12 }),
  });
  const agent = createAgent({ model: aiSdk(localProvider), tools: { stock } });
  for (const accept of ['application/json', 'text/event-stream']) {
    const response = await agent.handle(post({ message: 'red' }, accept));
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(accept));
    assert.match(await response.text(), /12 bottles/);
  }
});

test('class-based admission keeps its receiver and stops denied requests before prepare', async () => {
  class Screen {
    schema = z.object({});
    get denied() {
      return true;
    }
    async allow() {
      return !this.denied;
    }
    prepare() {
      return immediateReply({ message: 'unexpected' });
    }
  }
  const model = { models, jev: assert.fail, transport: assert.fail };
  const agent = createAgent({ model, tools: {}, request: new Screen() });
  assert.equal((await agent.handle(post({}))).status, 429);
  class Invalid extends Screen {
    get limits() {
      return { maxTokens: 0 };
    }
  }
  assert.throws(() => createAgent({ model, tools: {}, request: new Invalid() }), TypeError);
});
