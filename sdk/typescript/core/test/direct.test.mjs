import { handleAgent } from '../../../../examples/typescript/server.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { z } from 'zod';

const stock = { description: 'Check stock', inputSchema: z.strictObject({ sku: z.string() }) };
function workers(steps, verdict = 'accept') {
  const requests = [];
  const provider = workersProvider(
    {
      async run(model, body) {
        requests.push({ model, body });
        if (body.questions) {
          const choice = value => ({ type: 'choice', choice: value, confidence: 1 });
          const answers = body.questions.difficulty
            ? { difficulty: choice('routine'), read: choice('other') }
            : { review: choice(Array.isArray(verdict) ? verdict.shift() : verdict) };
          return { result: { answers, usage: { input_tokens: 1, output_tokens: 1 } } };
        }
        const [name, args] = steps.shift();
        return {
          status: 'completed',
          output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }],
          usage: { total_tokens: 3 },
        };
      },
    },
    'gateway',
  );
  return { provider, requests };
}
const answer = ['answer_question', { message: '12 bottles' }];
test('direct preset runs a declared read and resumes with its own history and accounting', async () => {
  const { provider, requests } = workers([['stock', { sku: 'red' }], answer, answer]);
  const reads = [];
  const tools = {
    stock: tool({
      ...stock,
      kind: ToolKind.Read,
      execute({ sku }) {
        reads.push(sku);
        return { count: 12 };
      },
    }),
  };
  const assistant = createAgent({
    model: Object.assign(provider, { models: { ...provider.models, routine: 'small' } }),
    tools,
  });
  const thread = assistant.startThread();
  const first = await thread.run('How many red bottles?', { budget: { limitTokens: 50000 } });
  assert.equal(first.text, '12 bottles');
  assert.deepEqual(reads, ['red']);
  assert.equal(requests[1].model, 'openai/small');
  assert.match(JSON.stringify(requests[3].body.input), /count/);
  assert.equal(first.usage.totalTokens, 12);
  await assistant.resumeThread(thread.id).run('Again?');
  assert.match(JSON.stringify(requests.at(-2).body.input), /How many red bottles/);
});
for (const maxSteps of [2, 3]) {
  test('a rejected answer reuses the read and settles once with ' + maxSteps + ' steps', async () => {
    const { provider, requests } = workers(
      [['stock', { sku: 'red' }], ['answer_question', { message: '8 bottles' }], answer],
      ['accept', 'retry', 'accept'],
    );
    let reads = 0;
    const lookup = tool({
      ...stock,
      kind: ToolKind.Read,
      execute() {
        reads++;
        return { count: 12 };
      },
    });
    const charges = [];
    const turn = await createAgent({ model: provider, tools: { stock: lookup } }).run('How many red bottles?', {
      limits: { maxSteps },
      budget: {
        maxOutputTokens: 100,
        async reserve() {
          return {
            async settle(usage) {
              charges.push(usage.totalTokens);
            },
          };
        },
      },
    });
    assert.equal(turn.finishReason, maxSteps === 2 ? 'max_steps' : 'completed');
    if (maxSteps === 3) assert.equal(turn.text, '12 bottles');
    assert.equal(reads, 1);
    assert.deepEqual(charges, [2 + maxSteps * 5]);
    const generations = requests.filter(({ body }) => !body.questions);
    assert.equal(generations.length, maxSteps);
    for (const { body } of generations.slice(1)) assert.match(JSON.stringify(body.input), /count/);
  });
}
test('direct review receives the current question once and retains identical history and evidence', async () => {
  const question = 'How many red bottles?';
  const { provider, requests } = workers([answer, ['stock', { sku: 'red' }], answer]);
  const tools = {
    stock: tool({ ...stock, kind: ToolKind.Read, execute: () => ({ count: 12 }) }),
  };
  const thread = createAgent({ model: provider, tools }).startThread();
  await thread.run(question);
  await thread.run(question);
  const reviews = requests.filter(({ body }) => body.questions?.review).map(({ body }) => body.state);
  assert.deepEqual(
    reviews.map(state => state.question),
    [question, question, question],
  );
  assert.deepEqual(
    reviews.map(state => state.messages.filter(m => m.content === question).length),
    [0, 1, 1],
  );
  assert.match(JSON.stringify(reviews.at(-1).observations), /count/);
});
test('empty tools still allow built-in answers and zero budget prevents all calls', async () => {
  const { provider, requests } = workers([answer]);
  assert.equal(
    (await createAgent({ model: provider }).run('hi', { budget: { limitTokens: 0 } })).toResponse().status,
    429,
  );
  assert.equal(requests.length, 0);
  assert.equal((await createAgent({ model: provider, tools: {} }).startThread().run('hi')).text, '12 bottles');
});
test('confirmation is separate from review, and action results stay private', async () => {
  for (const [verdict, allowed] of [
    ['accept', true],
    ['accept', false],
    ['refusal', true],
  ]) {
    const { provider } = workers([['reserve', { sku: 'red' }]], verdict);
    let approvals = 0,
      writes = 0;
    const reserve = tool({
      ...stock,
      kind: ToolKind.Action,
      approval: allowed ? 'not_required' : 'required',
      preview() {
        approvals++;
        return { revision: '1', summary: 'Reserve', changes: {} };
      },
      execute() {
        writes++;
        return 'private-id';
      },
    });
    const thread = createAgent({ model: provider, tools: { reserve } }).startThread();
    if (verdict === 'accept') {
      const result = await thread.run('Reserve red');
      assert.equal(result.text, allowed ? 'Action completed.' : 'Confirmation required. No action taken.');
      assert.doesNotMatch(JSON.stringify(result), /private-id/);
    } else assert.notEqual((await thread.run('Reserve red')).finishReason, 'completed');
    assert.equal(approvals, Number(verdict === 'accept'));
    assert.equal(writes, Number(verdict === 'accept' && allowed));
  }
});
test('direct providers reject unmarked SDK tools and unsupported policies before inference', () => {
  const { provider, requests } = workers([]);
  const sdk = { ...stock, execute: () => 1 };
  for (const options of [
    { tools: { stock: sdk } },
    { context: {} },
    { allow: async () => false },
    { jev() {} },
    { guard: {} },
    { memory: {} },
    {
      tools: {
        stock: {
          name: 'stock',
          description: stock.description,
          parameters: z.toJSONSchema(stock.inputSchema),
          strict: true,
          validate: () => true,
          read: async () => 1,
        },
      },
    },
  ])
    assert.throws(() => createAgent({ model: provider, ...options }), TypeError);
  assert.equal(requests.length, 0);
});

function post(message = 'red stock?') {
  return new Request('https://example.test/assistant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });
}

test('the shared server checks tenant and user before inference and rebinds authorized services', async () => {
  const { inventoryAgent, handleInventory } = await import('../../../../examples/typescript/server.mjs');
  const rows = new Map();
  const conversations = {
    async load(key) {
      return rows.get(key);
    },
    async save(key, state) {
      rows.set(key, state);
    },
  };
  const { provider, requests } = workers([['stock', { sku: 'red' }], answer, ['stock', { sku: 'red' }], answer]);
  const assistant = inventoryAgent(provider, { conversations });
  const reads = [];
  const alice = {
    tenantId: 'venue-1',
    canReadStock: true,
    userId: 'alice',
    inventory: {
      count() {
        reads.push('first');
        return 12;
      },
    },
  };
  const session = {};
  for (const missing of [{ userId: undefined }, { tenantId: ' ' }])
    await assert.rejects(handleInventory(assistant, post(), { ...alice, ...missing }, session), /scope/);
  const first = await handleInventory(assistant, post(), alice, session);
  assert.equal(first.status, 200);
  assert.ok(session.threadId);
  const before = requests.length;
  for (const foreign of [
    { ...alice, userId: 'bob' },
    { ...alice, tenantId: 'venue-2' },
  ]) {
    // The foreign session presents the original ID. Clear only its own stale reference.
    const foreignSession = { threadId: session.threadId };
    const denied = await handleInventory(assistant, post(), foreign, foreignSession);
    assert.equal(foreignSession.threadId, undefined);
    assert.equal(session.threadId, first.headers.get('X-Thread-Id'));
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('X-Thread-Id'), null);
  }
  assert.equal(requests.length, before);
  const next = await handleInventory(
    assistant,
    post('again?'),
    {
      ...alice,
      inventory: {
        count() {
          reads.push('new');
          return 12;
        },
      },
    },
    session,
  );
  assert.equal(next.headers.get('X-Thread-Id'), first.headers.get('X-Thread-Id'));
  assert.equal(rows.size, 1);
  assert.deepEqual(reads, ['first', 'new']);
  assert.doesNotMatch(JSON.stringify(requests), /venue-1|alice/);
});

test('Workers binds approval, execution and token settlement to one scoped request', async () => {
  const { provider, requests } = workers([['reserve', { sku: 'red' }], answer]);
  const seen = [];
  const reserve = tool({
    ...stock,
    kind: ToolKind.Action,
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    approval(_, options) {
      seen.push(options.context);
      return options.context.allowed ? 'not_required' : 'required';
    },
    execute: (_, options) => seen.push(options.context),
  });
  const assistant = createAgent({ model: provider, tools: { reserve } });
  const session = {
    scope: ['venue', 'alice'],
    context: { allowed: true, secret: 'never-send' },
    budget: { limitTokens: 1000, usedTokens: 8 },
  };
  const response = await handleAgent(assistant, post(), session);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).meta.budget.usedTokens, 15);
  assert.deepEqual(seen, [session.context, session.context]);
  assert.doesNotMatch(JSON.stringify(requests), /never-send/);
  const before = requests.length;
  const denied = await handleAgent(assistant, post(), { ...session, budget: { limitTokens: 15 } });
  assert.equal(denied.status, 429);
  assert.equal(requests.length, before);
});

test('a proposal yields only a safe public status and cancelled approval never writes', async () => {
  const { provider } = workers([
    ['draft', { sku: 'red' }],
    ['reserve', { sku: 'red' }],
  ]);
  const draft = tool({ ...stock, kind: ToolKind.Proposal });
  const controller = new AbortController();
  let writes = 0;
  const reserve = tool({
    ...stock,
    kind: ToolKind.Action,
    approval: 'required',
    preview() {
      controller.abort();
      return { revision: '1', summary: 'Reserve', changes: {} };
    },
    execute: () => ++writes,
  });
  const assistant = createAgent({ model: provider, tools: { draft, reserve } });
  const result = await assistant.startThread().run('draft');
  assert.equal(result.text, 'Proposal prepared. No action taken.');
  assert.doesNotMatch(JSON.stringify(result.text), /sku/);
  assert.equal((await assistant.startThread().run('reserve', { signal: controller.signal })).finishReason, 'cancelled');
  assert.ok(controller.signal.aborted);
  assert.equal(writes, 0);
});

test('root direct preset uses text replies in run, HTTP, and streamed turns', async () => {
  const { provider, requests } = workers([answer, answer, answer, answer]);
  const assistant = createAgent({ model: provider });
  const first = await assistant.run('First question');
  assert.equal(first.text, '12 bottles');
  assert.equal('output' in first, false);
  const next = await assistant.run('Again?', { threadId: first.threadId });
  assert.equal(next.text, '12 bottles');
  assert.match(JSON.stringify(requests.at(-2).body.input), /First question/);
  const http = await handleAgent(
    assistant,
    new Request('https://test.invalid/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'stock?' }),
    }),
  );
  assert.equal((await http.json()).data.text, '12 bottles');
  assert.equal((await assistant.startThread().runStreamed('stock?').result).text, '12 bottles');
});

test('a direct mid-turn budget stop preserves billed usage and skips persistence', async () => {
  const { provider } = workers([answer]);
  const assistant = createAgent({ model: provider });
  const result = await assistant.run('How many?', { limits: { maxTokens: 1 } });
  assert.equal(result.errorCode, 'budget_exceeded');
  assert.equal(result.usage.totalTokens, 2);
  const thread = assistant.startThread();
  const stopped = await thread.run('How many?', { limits: { maxTokens: 1 } });
  assert.equal(stopped.toResponse().status, 429);
  assert.equal(stopped.usage.totalTokens, 2);
  assert.equal((await assistant.resumeThread(thread.id).run('Again?')).toResponse().status, 404);
});

test('Workers filters reads and actions before routing and preserves only reply tools with an empty list', async () => {
  let executions = 0;
  const hidden = { ...stock, enabled: false, description: 'Private tool', execute: () => ++executions };
  const tools = {
    secretRead: tool({ ...hidden, kind: ToolKind.Read }),
    reserve: tool({
      ...hidden,
      kind: ToolKind.Action,
      approval: 'not_required',
      preview() {
        executions++;
        return { revision: '1', summary: 'Reserve', changes: {} };
      },
    }),
  };
  const { provider, requests } = workers([['reserve', { sku: 'red' }], answer, answer]);
  const agent = createAgent({ model: provider, tools });
  const session = { scope: ['venue', 'alice'], context: {} };
  await handleAgent(agent, post(), session);
  const next = await handleAgent(agent, post(), session);
  assert.equal(next.status, 200);
  assert.equal(executions, 0);
  for (const { body } of requests) {
    if (body.questions?.difficulty) assert.equal(body.questions.read, undefined);
    if (body.tools) assert.doesNotMatch(JSON.stringify(body.tools), /secretRead|reserve|Private tool/);
  }
});

test('Workers narrows Jev and execution per request without rebuilding the registered tools', async () => {
  const { provider, requests } = workers([['stock', { sku: 'red' }], answer, answer, answer]);
  const seen = [];
  let registrations = 0;
  const tools = {
    get stock() {
      registrations++;
      return tool({
        ...stock,
        kind: ToolKind.Read,
        enabled: ctx => !ctx.restricted,
        execute() {
          seen.push('stock');
          return 12;
        },
      });
    },
    hidden: tool({
      ...stock,
      kind: ToolKind.Read,
      description: 'Do not expose',
      enabled: false,
      execute() {
        seen.push('hidden');
        return 0;
      },
    }),
    draft: tool({ ...stock, kind: ToolKind.Proposal }),
  };
  const agent = createAgent({ model: provider, tools });
  const session = { scope: ['venue', 'bob'], context: {} };
  const first = await handleAgent(agent, post(), { ...session });
  assert.equal(first.status, 200);
  assert.match(JSON.stringify(requests[0].body.questions.read), /stock/);
  const threadId = first.headers.get('X-Thread-Id');
  const next = await handleAgent(agent, post(), { ...session, threadId });
  assert.equal(next.status, 200);
  assert.deepEqual(seen, ['stock']);
  assert.doesNotMatch(JSON.stringify(requests), /Do not expose/);
  const before = requests.length;
  assert.equal((await handleAgent(agent, post(), { ...session, threadId, context: { restricted: true } })).status, 404);
  assert.equal(requests.length, before);
  assert.equal(registrations, 1);
});

test('direct agents report a step limit on an unfinished read', async () => {
  const { provider } = workers([['stock', { sku: 'red' }]]);
  const tools = { stock: tool({ ...stock, kind: ToolKind.Read, execute: () => ({ count: 12 }) }) };
  const turn = await createAgent({ model: provider, tools }).run('red', { limits: { maxSteps: 1 } });
  assert.equal(turn.finishReason, 'max_steps');
  assert.equal('output' in turn, false);
  assert.ok(turn.usage.totalTokens > 0);
});

test('the default five read steps can be overridden and narrowed per request', async () => {
  for (const [request, expected] of [
    [undefined, 5],
    [6, 6],
    [4, 4],
  ]) {
    const { provider, requests } = workers([
      ...Array.from({ length: 5 }, (_, i) => ['stock', { sku: 'red' + i }]),
      answer,
    ]);
    const agent = createAgent({
      model: provider,
      tools: { stock: tool({ ...stock, kind: ToolKind.Read, execute: () => ({ count: 12 }) }) },
    });
    const result = await agent.run('stock', { limits: { maxSteps: request } });
    assert.equal(requests.filter(({ body }) => !body.questions).length, expected);
    if (expected === 6) assert.equal(result.text, '12 bottles');
  }
});

test('direct connection and limits are resolved once at registration', async () => {
  const { provider } = workers([answer, answer]);
  let calls = 0;
  const factory = Object.assign(
    models => {
      calls++;
      return provider(models);
    },
    { models: provider.models },
  );
  assert.throws(
    () =>
      createAgent({
        model: Object.assign(models => factory(models), { models: factory.models, modelInputBytes: { small: 0 } }),
      }),
    /input byte limit/,
  );
  assert.throws(() => createAgent({ model: factory, maxToolOutputBytes: 0 }), /maxToolOutputBytes/);
  assert.equal(calls, 0);
  const agent = createAgent({ model: factory });
  assert.equal(calls, 1);
  const turns = await Promise.all(['a', 'b'].map(user => agent.run('red', { scope: [user] })));
  assert.deepEqual(
    turns.map(turn => turn.text),
    ['12 bottles', '12 bottles'],
  );
  assert.equal(calls, 1);
});

test('direct async read validation is reused for execution and retains history', async () => {
  const { provider } = workers([['stock', { sku: 'red' }], answer]);
  let saved;
  const conversations = {
    async load() {
      return saved;
    },
    async save(_, state) {
      saved = state;
    },
  };
  let checks = 0,
    reads = 0;
  const agent = createAgent({
    model: provider,
    tools: {
      stock: tool({
        ...stock,
        kind: ToolKind.Read,
        inputSchema: z.object({
          sku: z.string().refine(async value => {
            checks++;
            return value === 'red';
          }),
        }),
        execute() {
          reads++;
          return { count: 12 };
        },
      }),
    },
  }).threads({ conversations });
  assert.equal((await agent.run('red stock?', { scope: ['local'] })).text, '12 bottles');
  assert.equal(checks, 1);
  assert.equal(reads, 1);
  assert.deepEqual(JSON.parse(saved).state.recent, ['red stock?', '12 bottles']);
  assert.equal(JSON.parse(saved).state.history.messages.length, 2);
});

test('one agent offers only enabled tools for each run', async () => {
  const { provider, requests } = workers([answer, answer, answer]);
  const tools = {
    stock: tool({
      ...stock,
      kind: 'read',
      enabled: ({ staff, restricted }) => staff && !restricted,
      execute: () => 12,
    }),
    hidden: tool({ ...stock, kind: 'read', enabled: false, execute: () => 0 }),
  };
  const agent = createAgent({ model: provider, tools });
  for (const [staff, restricted, expected] of [
    [false, undefined, false],
    [true, undefined, true],
    [true, true, false],
  ]) {
    requests.length = 0;
    await agent.run('hello', { context: { staff, restricted } });
    const offered = requests.find(({ body }) => body.tools)?.body.tools;
    assert.ok(offered);
    assert.equal(
      offered.some(t => t.name === 'stock'),
      expected,
    );
    assert.equal(
      offered.some(t => t.name === 'hidden'),
      false,
    );
  }
});

test('structured turns hide disabled reads and proposals before classification and generation', async () => {
  let open = false;
  const { provider, requests } = workers([['private_draft', { sku: 'red' }], answer, answer]);
  const agent = createAgent({
    model: provider,
    tools: {
      private_stock: tool({ ...stock, kind: 'read', enabled: () => open, execute: assert.fail }),
      private_draft: tool({ ...stock, kind: 'proposal', enabled: false }),
    },
  });
  const result = await agent.run('hello');
  assert.doesNotMatch(JSON.stringify(requests), /private_stock|private_draft|Check stock/);
  assert.equal(result.text, '12 bottles');
  requests.length = 0;
  open = true;
  await agent.run('again');
  assert.match(JSON.stringify(requests), /private_stock/);
  assert.doesNotMatch(JSON.stringify(requests), /private_draft/);
});

test('structured threads isolate prior replies when enabled changes', async () => {
  const { provider, requests } = workers([answer]);
  const agent = createAgent({
    model: provider,
    tools: { stock: tool({ ...stock, kind: 'read', enabled: ctx => ctx.member, execute: () => 12 }) },
  });
  const thread = agent.startThread();
  await thread.run('hello', { context: { member: true } });
  const before = requests.length;
  assert.equal((await thread.run('again', { context: { member: false } })).errorCode, 'thread_not_found');
  assert.equal(requests.length, before);
});
