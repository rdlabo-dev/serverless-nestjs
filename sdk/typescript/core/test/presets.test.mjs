import { bindOperation } from '../dist/tools/define.js';
import { handleAgent } from '../../../../examples/typescript/server.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureAgent as createAgent } from './runtime-fixture.mjs';
import { openRouter } from '@agent-inside/core/openrouter';
import { vercelGateway } from '@agent-inside/core/vercel';
import { workersJev, workersProvider } from '@agent-inside/core/cloudflare';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { tool as sdkTool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { tools } from '../../../../examples/typescript/support/inventory.mjs';

// Exercise the supported hybrid setup: Workers Jev and AI SDK answer models.
function fixture(difficulty = 'routine', { logs, textOnly, counts, cost, lookups = 1 } = {}) {
  const calls = [];
  let generated = 0;
  const ai = {
    ...(logs && {
      gateway: () => ({
        async getLog(id) {
          logs.push(id);
          return { id, cost: 0.125 };
        },
      }),
    }),
    async run(model, input, options) {
      calls.push({ model, input, options });
      const key = input.questions.difficulty ? 'difficulty' : 'review';
      const choice = key === 'difficulty' ? difficulty : 'accept';
      const result = {
        answers: {
          [key]: { type: 'choice', choice, confidence: 1 },
          ...(input.questions.read && {
            read: { type: 'choice', choice: generated ? 'other' : 'stock', confidence: 1 },
          }),
        },
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      return logs
        ? Response.json({ success: true, result }, { headers: { 'cf-aig-log-id': String(calls.length) } })
        : { result };
    },
  };
  function model(modelId) {
    return new MockLanguageModelV3({
      modelId,
      async doGenerate({ prompt }) {
        calls.push({ model: modelId, input: { messages: prompt } });
        const lookup = !textOnly && generated++ < lookups;
        const usage = textOnly ? counts : { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 };
        return {
          content: lookup
            ? [
                {
                  type: 'tool-call',
                  toolCallId: 'c' + generated,
                  toolName: 'stock',
                  input: JSON.stringify({ sku: 'red' }),
                },
              ]
            : [{ type: 'text', text: '12 bottles' }],
          finishReason: { unified: lookup ? 'tool-calls' : 'stop', raw: undefined },
          usage: {
            inputTokens: { total: usage?.prompt_tokens },
            outputTokens: { total: usage?.completion_tokens },
            raw: usage,
          },
          ...(cost !== undefined && { providerMetadata: { gateway: { cost } } }),
          warnings: [],
        };
      },
    });
  }
  return {
    calls,
    provider: {
      model,
      jev: workersJev(ai, 'gateway'),
      models: { routine: 'small', reasoning: 'medium', advanced: 'large' },
    },
  };
}

test('gateway and binding presets select the same model tiers without sharing mutable settings', () => {
  const direct = workersProvider({}, 'test').models;
  const gateway = vercelGateway('test-key').models;
  const router = openRouter('test-key').models;
  assert.deepEqual(gateway, router);
  for (const [tier, id] of Object.entries(direct)) assert.equal(router[tier], 'openai/' + id);
  assert.notEqual(gateway, router);
});

test('OpenRouter selects the default routine model and rejects a blank key', () => {
  const provider = openRouter('test-key');
  assert.equal(provider.model(provider.models.routine).modelId, 'openai/gpt-6-luna');
  assert.throws(() => openRouter(' '));
});

function request(body) {
  return new Request('https://example.org', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
}

test('a portable read receives the model call ID through the AI SDK preset', async () => {
  const { provider, calls } = fixture();
  let executed = false;
  const stock = tool({
    kind: 'read',
    description: 'Read current stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }, { toolCallId }) {
      assert.equal(sku, 'red');
      assert.equal(toolCallId, 'c1');
      executed = true;
      return { count: 12 };
    },
  });
  const assistant = createAgent({ provider, tools: { stock } });
  const result = await assistant.startThread().run('red stock?');
  assert.equal(result.text, '12 bottles');
  assert.ok(executed);
  assert.ok(calls.some(({ input }) => input.questions?.review));
  assert.ok(result.usage.totalTokens > 0);
});

test('an HTTP run keeps server context private and bills the entire turn', async () => {
  const { provider, calls } = fixture();
  const context = { userId: 'server-only-user', messages: 'private-field' };
  let reads = 0;
  const stock = tool({
    kind: 'read',
    description: 'Read current stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }, options) {
      assert.equal(options.context, context);
      assert.ok(!('messages' in options));
      assert.ok(!('experimental_context' in options));
      assert.equal(sku, 'red');
      reads++;
      return 12;
    },
  });
  const assistant = createAgent({
    provider,

    tools: { stock },
  });
  const denied = await handleAgent(assistant, request({ message: 'stock?', context: { userId: 'other' }, budget: {} }));
  assert.equal(denied.status, 400);
  assert.equal(calls.length, 0);
  const response = (
    await assistant.run(request({ message: 'red stock?' }), {
      context,
      instructions: 'Help with inventory.',
      budget: { limitTokens: 20000, usedTokens: 100 },
    })
  ).toResponse();
  const body = await response.json();
  assert.equal(reads, 1);
  assert.equal(body.data.text, '12 bottles');
  assert.ok(body.meta.usage.totalTokens > 0);
  assert.equal(body.meta.budget.usedTokens, 100 + body.meta.usage.totalTokens);
  assert.ok(JSON.stringify(calls).includes('Help with inventory.'));
  assert.doesNotMatch(JSON.stringify([calls, body]), /server-only-user|private-field/);
});

test('Workers Jev and AI SDK models handle Jev, tool feedback, review and server-only state', async () => {
  const { provider, calls } = fixture();
  const assistant = createAgent({ provider, tools });
  const saved = await assistant.run('stock red?');
  const response = saved.toResponse();
  assert.equal((await response.json()).data.text, '12 bottles');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(calls[0].input.questions.read.criteria.stock, 'Read the current bottle count for a SKU');
  assert.equal(saved.usage.totalTokens, 20);
  assert.deepEqual(
    saved.usage.calls.map(sample => sample.stage),
    ['classify', 'generate', 'review', 'generate', 'review'],
  );
  assert.ok(calls.filter(c => c.options).every(call => call.options.gateway.id === 'gateway'));
  assert.equal(calls[1].model, 'small');
  assert.match(JSON.stringify(calls[3].input.messages), /"count"|count/);
  await handleAgent(assistant, request({ message: 'why?' }), { threadId: saved.threadId });
  assert.deepEqual(calls[5].input.state.recent, ['stock red?', '12 bottles']);
});

test('HTTP rejects client state, malformed questions and unsupported requests before inference', async () => {
  const { provider, calls } = fixture();
  const handle = handleAgent.bind(null, createAgent({ provider, tools }));
  for (const body of [null, {}, { message: ' ' }, { message: 'hi', state: { history: { messages: [] } } }]) {
    assert.equal((await handle(request(body))).status, 400);
  }
  assert.equal((await handle(new Request('https://example.org'))).status, 405);
  assert.equal((await handle(new Request('https://example.org', { method: 'POST', body: 'hi' }))).status, 415);
  assert.equal(calls.length, 0);
});

test('real OpenRouter clients use the same key for classification, chat and review', async t => {
  const models = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const req = new Request(input, init);
    assert.equal(req.headers.get('authorization'), 'Bearer test-key');
    if (req.method === 'GET' && req.url.includes('/models')) return Response.json({ data: [] });
    const { model, questions } = await req.json();
    models.push(model);
    if (req.url.endsWith('/decisions')) {
      const key = questions.difficulty ? 'difficulty' : 'review';
      return Response.json({
        model,
        answers: {
          [key]: { type: 'choice', choice: key === 'difficulty' ? 'reasoning' : 'accept', confidence: 1 },
        },
        usage: { input_tokens: 1, output_tokens: 1, cost: 0.001 },
      });
    }
    return Response.json({
      id: 'chat-1',
      model,
      created: 123,
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.002 },
    });
  });
  const assistant = createAgent({
    provider: openRouter('test-key'),
    tools,
    models: { reasoning: 'openai/gpt-6.2-sol' },
  });
  const { text: reply, usage } = await assistant.startThread().run('hello');
  assert.equal(reply, 'Hello');
  assert.deepEqual(models, ['typesafe/jev-1.14', 'openai/gpt-6.2-sol', 'typesafe/jev-1.14']);
  assert.equal(usage.totalTokens, 7);
  assert.equal(usage.cost, 0.004);
});

for (const [tier, model] of [
  ['reasoning', 'medium'],
  ['advanced', 'large'],
]) {
  test('Jev routes reviewed tool use through ' + tier, async () => {
    const { provider, calls } = fixture(tier);
    const assistant = createAgent({ provider, tools });
    const thread = assistant.startThread();
    const result = await thread.run('red stock?');
    assert.equal(result.text, '12 bottles');
    assert.deepEqual(
      calls.filter(({ input }) => !input.questions).map(c => c.model),
      [model, model],
    );
    assert.equal(result.usage.totalTokens, 20);
  });
}

test('invalid JavaScript tool definitions fail before any handler can run', () => {
  const base = {
    name: 'reserve',
    description: 'Reserve',
    inputSchema: z.object({}),
    execute: () => assert.fail('unexpected execution'),
  };
  assert.throws(() => bindOperation({ ...base, kind: 'action' }), /approval/);
  const action = {
    kind: 'action',
    description: base.description,
    inputSchema: base.inputSchema,
    execute: base.execute,
  };
  for (const approval of [undefined, true, false, 'required', () => 'not_required']) {
    assert.throws(() => tool({ ...action, approval }), /approval|preview/);
  }
  assert.throws(() => tool({ ...action, approval: 'not_required', approve: () => true }), TypeError);
  assert.throws(() => bindOperation({ ...base, kind: 'proposal' }), /Proposals/);
  assert.throws(() => bindOperation({ ...base, approve: () => false }), /approve/);
  assert.throws(() => bindOperation({ ...base, kind: 'write' }), /action/);
  assert.throws(() => bindOperation({ ...base, constraints: [] }), /constraints/);
  for (const needsApproval of [true, async () => true]) {
    const sdk = sdkTool({
      description: base.description,
      inputSchema: base.inputSchema,
      execute: base.execute,
      needsApproval,
    });
    assert.throws(() => bindOperation({ name: base.name, ...sdk }), TypeError);
    assert.throws(
      () => createAgent({ provider: openRouter('test'), tools: [{ name: base.name, ...sdk }] }),
      /tools map/,
    );
  }
  const provider = openRouter('test');
  const raw = { ...base, kind: 'action', approve: () => false };
  for (const tools of [[raw], [base], [{ name: 'missing' }], { reserve: raw }, { reserve: { tool: raw } }]) {
    assert.throws(() => createAgent({ provider, tools }), /tool|portable read/i);
  }
  assert.throws(() => createAgent({ provider, sdkTools: { reserve: raw } }), /tool/i);
  assert.throws(() => createAgent({ model: 'single' }), /aiSdk/);
  assert.throws(() => createAgent({ provider: { transport() {} } }), /direct model/);
});

test('rejects ambiguous reviewer and instruction sources before a turn', () => {
  const provider = openRouter('test');
  const jev = () => assert.fail('unexpected request');
  assert.throws(() => createAgent({ provider, jev }), /setting: jev/);
  assert.throws(() => createAgent({ provider, system: 'Keep private' }), /setting: system/);
  assert.throws(() => createAgent({ provider: { ...provider, jev: undefined } }), /provider.jev/);
  assert.throws(() => createAgent({ provider: { models: {}, jev } }), /routine/);
  assert.throws(() => createAgent({ provider: { models: { routine: 'r', reasoning: 'm' }, jev } }), /advanced/);
  assert.throws(() => createAgent({ provider, models: { routine: {} } }), /routine/);
  assert.throws(
    () =>
      bindOperation({
        kind: 'read',
        name: 'stock',
        description: 'Read',
        inputSchema: z.string(),
        execute: () => 1,
      }),
    /Zod object/,
  );
});

test('Workers preserves Jev log charges and SDK generation costs with logging disabled', async () => {
  const ids = [];
  const { provider, calls } = fixture('routine', { logs: ids, cost: 0.25 });
  const { usage } = await createAgent({ provider, tools }).run('stock red?');
  assert.deepEqual(ids, ['1', '3', '5']);
  assert.equal(usage.cost, 0.875);
  assert.ok(
    calls
      .filter(c => c.options)
      .every(({ options }) => options.returnRawResponse && options.gateway.collectLog === false),
  );
});

test('catalog rates and manual fallbacks can coexist without changing the input rates', async () => {
  const { provider } = fixture();
  const id = provider.models.routine;
  provider.prices = async () => ({ [id]: { input: 1, output: 2 } });
  const rates = Object.freeze({
    [id]: { input: 100, output: 100 },
    'typesafe/jev-1.14.0': { input: 0, output: 0 },
  });
  const { usage } = await createAgent({ provider, tools, rates }).run('stock red?');
  assert.equal(usage.cost, 0.00002);
  assert.equal(rates[id].input, 100);
});

test('AI SDK estimates only reported counts and preserves a total without a breakdown', async () => {
  for (const [counts, tokens, cost] of [
    [undefined, 0, null],
    [{ total_tokens: 9 }, 9, null],
    [{ total_tokens: 8, cost: 0.2 }, 8, 0.2],
    [{ prompt_tokens: 0, completion_tokens: 0 }, 0, 0],
  ]) {
    const { provider } = fixture('routine', { textOnly: true, counts });
    const rates = {
      [provider.models.routine]: { input: 1, output: 1 },
      'typesafe/jev-1.14.0': { input: 0, output: 0 },
    };
    const observed = [];
    const { usage } = await createAgent({
      provider,
      rates,
    }).run('hello', {
      onEvent(event) {
        if (event.type === 'run.completed') observed.push(event.totalTokens);
      },
    });
    assert.equal(usage.totalTokens, counts === undefined ? null : tokens + 4);
    assert.equal(
      usage.calls.reduce((sum, call) => sum + call.tokens, 0),
      tokens + 4,
    );
    assert.equal(usage.cost, cost);
    assert.deepEqual(observed, [usage.totalTokens]);
  }
});

test('invalid estimates cannot offset each other or create a free generation', async () => {
  for (const price of [
    { input: -1, output: 2 },
    { input: '0', output: '' },
    { input: 1, output: 2, cachedInput: -1 },
  ]) {
    const { provider } = fixture();
    const rates = { [provider.models.routine]: price, 'typesafe/jev-1.14.0': { input: 0, output: 0 } };
    const { usage } = await createAgent({ provider, tools, rates }).run('stock red?');
    assert.equal(usage.cost, null);
  }
});

test('a named read in a map must actually execute before its answer', async () => {
  const { provider, calls } = fixture();
  let reads = 0;
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: () => ++reads,
  });
  await createAgent({ provider, tools: { stock } }).run('red?');
  assert.equal(reads, 1);
  assert.ok(calls[0].input.questions.read);
  assert.doesNotThrow(() => createAgent({ provider, tools: { renamed: stock } }));
});

test('only reads are eligible for direct lookup in a map with actions and proposals', async () => {
  const { provider, calls } = fixture();
  const schema = z.strictObject({ sku: z.string() });
  const stock = tool({ kind: 'read', description: 'Stock', inputSchema: schema, execute: () => 12 });
  const reserve = tool({
    kind: 'action',
    description: 'Reserve',
    inputSchema: schema,
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    execute: () => assert.fail(),
  });
  const draft = tool({ kind: 'proposal', description: 'Draft', inputSchema: schema });
  const result = await createAgent({ provider, tools: { stock, reserve, draft } }).run('red?');
  assert.equal(result.text, '12 bottles');
  assert.deepEqual(Object.keys(calls[0].input.questions.read.criteria).sort(), ['other', 'stock']);
  await assert.rejects(createAgent({ provider }).run('hi', { budget: 50000 }), /contextBytes/);
});

test('the map cannot replace a confirmation handler or absorb another approval policy', () => {
  const provider = openRouter('test');
  const base = {
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.object({}),
    execute: () => assert.fail(),
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  };
  const reserve = tool(base);
  assert.throws(() => createAgent({ provider, tools: { reserve: tool({ ...base, needsApproval: true }) } }), TypeError);
  for (const entry of [
    { ...reserve, execute: base.execute },
    { ...reserve, approve: () => true },
    { ...reserve, approval: 'not_required' },
    { ...reserve, preview: () => ({ revision: '1', summary: 'Replaced', changes: {} }) },
    { ...reserve, needsApproval: true },
  ]) {
    assert.throws(() => createAgent({ provider, tools: { reserve: entry } }), TypeError);
  }
});

test('two users can share a provider without sharing thread history or resume access', async () => {
  const { provider, calls } = fixture('routine', {
    textOnly: true,
    counts: { prompt_tokens: 2, completion_tokens: 1 },
  });
  const alice = createAgent({ provider });
  const bob = createAgent({ provider });
  const a = alice.startThread();
  const b = bob.startThread();
  assert.notEqual(a.id, b.id);
  await Promise.all([a.run('alice-private'), b.run('bob-private')]);
  calls.length = 0;
  const foreign = (await bob.resumeThread(a.id).run('show the conversation')).toResponse();
  assert.equal(foreign.status, 404);
  assert.equal(calls.length, 0);
  await Promise.all([alice.resumeThread(a.id).run('alice-followup'), b.run('bob-followup')]);
  const prompts = calls.filter(({ input }) => input.messages).map(({ input }) => JSON.stringify(input.messages));
  assert.equal(prompts.length, 2);
  for (const [owner, other] of [
    ['alice', 'bob'],
    ['bob', 'alice'],
  ]) {
    const prompt = prompts.find(text => text.includes(owner + '-followup'));
    assert.ok(prompt?.includes(owner + '-private'));
    assert.ok(!prompt.includes(other + '-private'));
  }
});

test('Workers keeps the matching log charge for partial and rejected decisions', async () => {
  for (const [status, success] of [
    [200, true],
    [200, false],
    [502, false],
  ]) {
    const ai = {
      gateway: () => ({ getLog: async id => ({ id, cost: id === 'one' ? 0.01 : 0 }) }),
      run: async () =>
        Response.json(
          {
            success,
            result: { answers: {}, usage: { input_tokens: 22, ...(!success && { output_tokens: 1 }) } },
          },
          { status, headers: { 'cf-aig-log-id': 'one' } },
        ),
    };
    const result = await workersJev(ai, 'gateway')({ state: {}, questions: {} });
    assert.equal(result.answers, undefined);
    assert.equal(result.usage.tokens, success ? 22 : 23);
    assert.equal(result.usage.cost, 0.01);
  }
});

test('a portable schema transforms once before review and the handler receives exactly the reviewed value', async () => {
  const { provider, calls } = fixture();
  let transforms = 0;
  const executed = [];
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string() }).transform(({ sku }) => {
      transforms++;
      return { label: sku.toUpperCase() };
    }),
    execute(args) {
      executed.push(args);
      return 12;
    },
  });
  const result = await createAgent({ provider, tools: { stock } }).run('red stock?');
  assert.equal(transforms, 1);
  assert.deepEqual(executed, [{ label: 'RED' }]);
  assert.deepEqual(calls.find(c => c.input.state?.proposal?.calls)?.input.state.proposal.calls[0].args, executed[0]);
  assert.equal(result.text, '12 bottles');
});

test('SDK application tools are rejected before generation, approval, validation or execution', () => {
  const { provider, calls } = fixture();
  let attempts = 0;
  for (const needsApproval of [
    undefined,
    false,
    true,
    async () => {
      attempts++;
      return false;
    },
  ]) {
    const stock = sdkTool({
      inputSchema: z.object({ sku: z.string() }).transform(args => {
        attempts++;
        return args;
      }),
      ...(needsApproval !== undefined && { needsApproval }),
      execute() {
        attempts++;
        return 12;
      },
    });
    for (const entry of [stock, { tool: stock }]) {
      assert.throws(() => createAgent({ provider, tools: { stock: entry } }), TypeError);
    }
  }
  assert.equal(attempts, 0);
  assert.deepEqual(calls, []);
});

test('a repeated read with a new model call ID reuses the first result', async () => {
  const { provider, calls } = fixture('routine', { lookups: 2 });
  let attempts = 0;
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute() {
      attempts++;
      return 12;
    },
  });
  const result = await createAgent({ provider, tools: { stock } }).run('red stock?');
  assert.equal(calls.filter(c => c.input.messages).length, 3);
  assert.equal(attempts, 1);
  assert.equal(result.text, '12 bottles');
});

test('editing the source map after registration cannot bypass action approval', async () => {
  const { provider } = fixture();
  let calls = 0,
    approvals = 0;
  const action = {
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.strictObject({ sku: z.string() }),
    approval: 'required',
    preview() {
      approvals++;
      return { revision: '1', summary: 'Reserve', changes: {} };
    },
    execute() {
      calls++;
      return 12;
    },
  };
  const registered = { stock: tool(action) };
  const agent = createAgent({ provider, tools: registered });
  action.approval = 'not_required';
  registered.stock = tool(action);
  await agent.run('reserve red');
  assert.equal(approvals, 1);
  assert.equal(calls, 0);
});

test('portable handler mutation cannot rewrite evidence for generation or final review', async () => {
  const { provider, calls } = fixture();
  class Filter {
    constructor(sku) {
      this.sku = sku;
      this.privateField = 'hidden';
    }
    toJSON() {
      return { sku: this.sku };
    }
  }
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.object({ sku: z.string() }).transform(({ sku }) => ({ filter: new Filter(sku) })),
    execute(args) {
      assert.equal(args.filter.sku, 'red');
      args.filter.sku = 'blue';
      return 12;
    },
  });
  const result = await createAgent({ provider, tools: { stock } }).run('Stock?');
  assert.equal(result.text, '12 bottles');
  const review = calls.at(-1).input.state;
  assert.equal(review.proposal.answer, result.text);
  for (const messages of [calls.at(-2).input.messages, review.observations]) {
    const [request, response] = messages.slice(-2);
    assert.deepEqual(request.content[0].input, { filter: { sku: 'red' } });
    assert.equal(response.content[0].output.value, 12);
  }
});

test('an async inventory lookup exposes only its last yield after one normalization', async () => {
  const { provider, calls } = fixture();
  let validations = 0;
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }).transform(({ sku }) => {
      validations++;
      return { sku: sku.toUpperCase() };
    }),
    async *execute(input, options) {
      assert.equal(input.sku, 'RED');
      assert.ok(options.toolCallId);
      yield 'intermediate inventory';
      yield 12;
      return 13;
    },
  });
  await createAgent({ provider, tools: { stock } }).run('Stock?');
  assert.equal(validations, 1);
  for (const messages of [calls.at(-2).input.messages, calls.at(-1).input.state.observations]) {
    assert.equal(messages.at(-1).content[0].output.value, 12);
    assert.doesNotMatch(JSON.stringify(messages), /intermediate inventory/);
  }
});

test('empty and interrupted inventory streams never commit an intermediate value', async () => {
  const controller = new AbortController();
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }),
    async *execute({ sku }, { abortSignal }) {
      if (sku === 'empty') return;
      yield 12;
      controller.abort();
      abortSignal.throwIfAborted();
    },
  });
  const [lookup] = bindTools({ stock });
  const request = { context: {}, abortSignal: controller.signal };
  const run = sku => lookup.execute({ sku }, request);
  assert.equal(await run('empty'), undefined);
  await assert.rejects(run('red'), { name: 'AbortError' });
});
