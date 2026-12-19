import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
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

test('one agent alternates between chat and a validated screen proposal', async () => {
  const { screenStep } = await import('@agent-inside/core/context/schema');
  const controls = [
    { id: 1, kind: 'open' },
    { id: 2, kind: 'input' },
    { id: 3, kind: 'input' },
  ];
  const output = screenStep(controls);
  const proposal = {
    message: 'Red or blue?',
    fields: [{ id: 2, value: 'x'.repeat(1300) }],
    action: null,
    replyOptions: ['Red', 'blue'],
  };
  const answers = ['Stock is available', JSON.stringify({ ...proposal, action: 99 }), JSON.stringify(proposal)];
  const agent = createAgent({
    model: {
      models,
      jev: localProvider.jev,
      async transport() {
        return { status: 'calls', tokens: 2, calls: [{ name: ReplyTool.Answer, args: { message: answers.shift() } }] };
      },
    },
    tools: {},
  });
  assert.equal((await agent.run('Stock?')).text, 'Stock is available');
  const turn = await agent.run(post({ message: 'Select one' }), { output, ephemeral: { controls } });
  assert.equal(turn.finishReason, 'completed');
  assert.deepEqual(turn.output, proposal);
  assert.equal(answers.length, 0);
  assert.deepEqual((await turn.toResponse({ serialize: value => value }).json()).data, proposal);
  assert.throws(() => screenStep([controls[0], controls[0]]));
  const field = { id: 2, value: '1' };
  for (const patch of [
    { action: 2 },
    { fields: [field, field] },
    { fields: [{ id: 1, value: 'x' }] },
    { fields: [field], action: 1 },
    { action: 7 },
    { replyOptions: ['Red', 'Red'] },
    { replyOptions: ['Red', 'green'] },
    { message: 'A B C', replyOptions: ['A', 'B', 'C'], clarification: 'yes_no' },
    { replyOptions: undefined, clarification: 'yes_no' },
    { extra: true },
  ])
    assert.equal(output.safeParse({ ...proposal, ...patch }).success, false);
  for (const patch of [{ action: 1, fields: [] }, { fields: [field] }])
    assert.ok(output.safeParse({ ...proposal, ...patch }).success);
});

test('validated screen input cannot supply authority or force a model call', async () => {
  const agent = createAgent({
    model: { jev: assert.fail, transport: assert.fail, models },
    tools: {},
  });
  for (const body of [{ message: 'x', context: {} }, { message: false }])
    assert.equal((await agent.handle(post(body))).status, 400);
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
  const agent = createAgent({ model, tools: { stock } });
  const staff = { context: { canRead: true, count: 123456 } };
  const guest = { context: { canRead: false } };
  await agent.run('Stock?', staff);
  await agent.handle(post({ message: 'Stock?' }), guest);
  const thread = agent.startThread({ scope: ['staff'] });
  lookup = true;
  await thread.runStreamed('Stock?', staff).result;
  assert.match(sent.join(''), /123456/);
  sent.length = 0;
  await agent.startThread({ scope: ['guest'] }).run('Stock?', guest);
  assert.doesNotMatch(sent.join(''), /123456/);
  assert.deepEqual(offered, [true, false, true, false]);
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
      assert.fail();
    }
  }
  const model = { models, jev: assert.fail, transport: assert.fail };
  assert.throws(() => createAgent({ model, tools: {}, request: new Screen() }), TypeError);
  class Invalid extends Screen {
    get limits() {
      return { maxTokens: 0 };
    }
  }
  assert.throws(() => createAgent({ model, tools: {}, request: new Invalid() }), TypeError);
});

test('no alternate agent registrations or hidden tuning options', () => {
  const model = { models, jev: assert.fail, transport: assert.fail };
  for (const [key, value] of Object.entries({
    request: z.object({ message: z.string() }),
    replies: {},
    prepare: assert.fail,
    models,
    reviewer: model,
    timeZone: 'UTC',
    contextBytes: 4096,
    recall: {},
  })) {
    for (const input of [
      { model, tools: {}, [key]: value },
      Object.assign(Object.create({ [key]: value }), { model, tools: {} }),
    ])
      assert.throws(() => createAgent(input), TypeError, key);
  }
  const agent = createAgent({ model, tools: {} });
  assert.equal('plan' in agent, false);
});

test('typed clarification and blocker replies retry invalid JSON and preserve long fields', async () => {
  const { screenStep } = await import('@agent-inside/core/context/schema');
  const controls = [{ id: 1, kind: 'input' }];
  for (const name of [ReplyTool.Ask, ReplyTool.Blocker]) {
    const proposal = {
      message: name === ReplyTool.Ask ? 'Red or blue?' : 'Missing selection.',
      fields: [{ id: 1, value: 'x'.repeat(1300) }],
      action: null,
      ...(name === ReplyTool.Ask && { replyOptions: ['Red', 'blue'] }),
    };
    const answers = ['invalid', JSON.stringify(proposal)];
    const agent = createAgent({
      model: {
        models,
        jev: localProvider.jev,
        async transport() {
          const args = {
            message: answers.shift(),
            ...(name === ReplyTool.Ask && { clarification: 'none', options: proposal.replyOptions }),
          };
          return { status: 'calls', tokens: 2, calls: [{ name, args }] };
        },
      },
      tools: {},
    });
    const turn = await agent.run('Which?', { output: screenStep(controls), ephemeral: { controls } });
    assert.equal(turn.finishReason, 'completed', name);
    assert.deepEqual(turn.output, proposal);
    assert.equal(answers.length, 0);
  }
});
