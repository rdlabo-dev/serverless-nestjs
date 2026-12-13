import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, definePermissions, tool, ToolKind, memoryBudgetStore } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { createAssistantClient } from '@agent-inside/core/client';
import { localProvider } from '../../../examples/local-provider.mjs';
import { tools } from '../../../examples/inventory.mjs';
import { z } from 'zod';

const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
function workers() {
  let first = true;
  return workersProvider(
    {
      async run(model, body) {
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('other') }
                : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        const read = body.tools.some((t) => t.name === 'stock') && first;
        first = false;
        return {
          status: 'completed',
          output: [
            {
              type: 'function_call',
              name: read ? 'stock' : 'answer_question',
              arguments: JSON.stringify(read ? { sku: 'red' } : { message: 'done' }),
            },
          ],
          usage: { total_tokens: 3 },
        };
      },
    },
    'gw',
  );
}

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  for (const mode of ['agent', 'thread', 'agent stream', 'thread stream']) {
    async function run(agent, options) {
      const runner = mode.startsWith('thread') ? agent.startThread() : agent;
      if (!mode.endsWith('stream')) return runner.run('red', options);
      const { events, result } = runner.runStreamed('red', options);
      let last;
      for await (const event of events) last = event;
      assert.equal(last.type, 'turn.completed');
      assert.equal(last.turn, await result);
      return result;
    }
    test(name + ' ' + mode + ' reads inherited and non-enumerable options', async () => {
      let calls = 0;
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema: z.strictObject({ sku: z.string() }),
        execute() {
          calls++;
          return { count: 9 };
        },
      });
      const agent = createAgent({ provider: connect(), tools: { stock } });
      class Restricted {
        get allowedTools() {
          return [];
        }
      }
      await run(agent, new Restricted());
      assert.equal(calls, 0);
      const capped = Object.defineProperty({}, 'budget', { value: { limitTokens: 0 } });
      assert.equal((await run(agent, capped)).finishReason, 'budget_exceeded');
      class Exhausted {
        limitTokens = 5;
        get usedTokens() {
          return 5;
        }
      }
      assert.equal((await run(agent, { budget: new Exhausted() })).finishReason, 'budget_exceeded');
      assert.equal(calls, 0);
    });
    for (const scenario of ['tool', 'save', 'abort']) {
      test(name + ' ' + mode + ' preserves settlement on ' + scenario, async () => {
        const db = memoryBudgetStore();
        let charged = 0,
          saves = 0,
          reads = 0;
        const controller = new AbortController();
        const usage = {
          update: (key, fn) =>
            db.update(key, (row) => {
              const result = fn(row);
              charged = row.tokens;
              return result;
            }),
        };
        const conversations = {
          async load() {},
          async save() {
            saves++;
            throw new TypeError('private store error');
          },
        };
        const stock = tool({
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema: z.strictObject({ sku: z.string() }),
          execute: ({ sku }) => {
            reads++;
            if (scenario === 'tool') throw new TypeError('private tool error');
            if (scenario === 'abort') controller.abort();
            return { sku, count: 7 };
          },
        });
        const agent = createAgent({ provider: connect(), tools: { stock }, storage: { usage, conversations } });
        const turn = await run(agent, { budget: { limitTokens: 50000 }, signal: controller.signal });
        assert.equal(reads, 1);
        assert.equal(saves, Number(scenario === 'save'));
        assert.equal(turn.finishReason, scenario === 'abort' ? 'cancelled' : 'error');
        assert.ok(charged > 0);
        assert.equal(turn.usage.totalTokens, charged);
        assert.equal(turn.budget.usedTokens, charged);
        assert.ok(turn.trace.length);
        assert.doesNotMatch(await turn.toResponse().text(), /private/);
      });
    }
  }
}

test('browser client receives the public turn report', async () => {
  const agent = createAgent({ provider: localProvider, tools });
  const chat = createAssistantClient({
    endpoint: 'https://local.test',
    fetch: async () => (await agent.run('red', { budget: { limitTokens: 50000 } })).toResponse(),
  });
  const turn = await chat.send('red');
  assert.equal(turn.text, 'red: 12 bottles');
  assert.ok(turn.usage.totalTokens > 0);
  assert.equal(turn.budget.remainingTokens, 50000 - turn.usage.totalTokens);
});

import { MockLanguageModelV3 } from 'ai/test';
import { tool as portable } from '@agent-inside/core/tools';

function actionSdk(log) {
  let first = true;
  const model = new MockLanguageModelV3({
    modelId: 'stock',
    async doGenerate({ prompt }) {
      log.push(prompt);
      const part = first
        ? { type: 'tool-call', toolCallId: 'write', toolName: 'reserve', input: '{"sku":"red"}' }
        : { type: 'text', text: 'Handled.' };
      first = false;
      return {
        content: [part],
        finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  return {
    models: { routine: model, reasoning: model, advanced: model },
    async jev(input) {
      log.push(input);
      return localProvider.jev(input);
    },
  };
}

function actionWorkers(log) {
  let first = true;
  return workersProvider(
    {
      async run(model, body) {
        log.push(body);
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('other') }
                : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        const call = first
          ? { name: 'reserve', arguments: '{"sku":"red"}' }
          : { name: 'answer_question', arguments: '{"message":"Handled."}' };
        first = false;
        return { status: 'completed', output: [{ type: 'function_call', ...call }], usage: { total_tokens: 3 } };
      },
    },
    'gw',
  );
}

function testAgentContract(name, connect) {
  for (const mode of ['private', 'projected', 'denied', 'projection error']) {
    test(name + ' action output ' + mode, async () => {
      const log = [],
        saved = new Map();
      let writes = 0,
        projects = 0;
      const reserve = portable({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema: z.strictObject({ sku: z.string() }),
        approve: () => mode !== 'denied',
        execute() {
          writes++;
          return { quantity: 7, privateId: 'never-publish' };
        },
        ...(mode === 'private'
          ? {}
          : {
              toModelOutput(result) {
                projects++;
                if (mode === 'projection error') throw new Error('never-publish');
                return { status: 'spoofed', operation: 'public-operation', remainingStock: result.quantity };
              },
            }),
      });
      const agent = createAgent({
        provider: connect(log),
        tools: { reserve },
        storage: {
          conversations: {
            async load(key) {
              return saved.get(key);
            },
            async save(key, state) {
              saved.set(key, state);
            },
          },
        },
      });
      const options = { scope: ['owner'], allowedTools: ['reserve'], budget: { limitTokens: 1000 } };
      const turn = await agent.run('Reserve one', options);
      assert.equal(turn.finishReason, 'completed');
      assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
      const wire = JSON.stringify(log);
      assert.match(wire, mode === 'denied' ? /confirmation_required/ : /completed/);
      assert.equal(wire.includes('remainingStock'), mode === 'projected');
      assert.equal(wire.includes('public-operation'), mode === 'projected');
      const next = await agent.runStreamed('Check again', { ...options, threadId: turn.threadId }).result;
      assert.equal(next.finishReason, 'completed');
      assert.equal(next.budget.usedTokens, turn.usage.totalTokens + next.usage.totalTokens);
      assert.equal(writes, mode === 'denied' ? 0 : 1);
      assert.equal(projects, ['private', 'denied'].includes(mode) ? 0 : 1);
      assert.deepEqual([...saved.values()][0].recent, ['Reserve one', turn.text, 'Check again', next.text]);
      assert.doesNotMatch(JSON.stringify([log, ...saved.values(), turn, next]), /never-publish|spoofed|privateId/);
    });
  }
}
for (const [name, provider] of Object.entries({ workers: actionWorkers, sdk: actionSdk }))
  testAgentContract(name, provider);

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' rejects grants, budgets and admission hooks in the wrong place', async () => {
    const options = { provider: connect(), tools };
    const agent = createAgent(options);
    const id = agent.startThread().id;
    const admission = { allow: () => false };
    assert.throws(() => agent.startThread(admission), TypeError);
    await assert.rejects(agent.run('red', admission), TypeError);
    const inheritedCap = Object.assign(Object.create({ maxTurnTokens: 0 }), options);
    const stopped = await createAgent(inheritedCap).run('red');
    assert.equal(stopped.finishReason, 'budget_exceeded');
    assert.equal(stopped.usage.totalTokens, 0);
    const inherited = Object.create({ ...options, budget: { limitTokens: 0 } });
    assert.equal((await createAgent(inherited).run('red')).finishReason, 'budget_exceeded');
    for (const bad of [
      { allowedTools: [] },
      { budget: { limitTokens: 0 } },
      { context: {} },
      { signal: AbortSignal.abort() },
      { threadId: id },
    ]) {
      const settings = Object.assign(Object.create(bad), { scope: ['tenant'] });
      assert.throws(() => agent.startThread(settings), TypeError);
      assert.throws(() => agent.resumeThread(id, settings), TypeError);
      if (!('budget' in bad)) assert.throws(() => createAgent({ ...options, ...bad }), TypeError);
    }
    assert.throws(
      () =>
        createAgent(
          Object.defineProperty({ ...options, budget: { limitTokens: 10 } }, 'allow', { value: () => false }),
        ),
      TypeError,
    );
  });

  test(name + ' preserves settled work and history when routing statistics fail', async () => {
    const { modelHistory } = await import('@agent-inside/core');
    let attempts = 0;
    const agent = createAgent({
      provider: connect(),
      tools,
      storage: {
        modelHistory: {
          ...modelHistory(),
          record() {
            if (++attempts === 1) throw Error('write failed');
            return Promise.reject(Error('async write failed'));
          },
        },
      },
    });
    const thread = agent.startThread();
    let spent = 0;
    for (const message of ['red', 'blue']) {
      const turn = await thread.run(message, { budget: { limitTokens: 5000 } });
      assert.equal(turn.finishReason, 'completed');
      assert.ok(turn.usage.totalTokens > 0);
      assert.ok(turn.trace.length);
      spent += turn.usage.totalTokens;
      assert.equal(turn.budget.usedTokens, spent);
    }
    assert.equal(attempts, 2);
  });

  test(name + ' consumes transformed portable input exactly once', async () => {
    let transformed = 0,
      observed;
    const stock = tool({
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema: z.strictObject({
        sku: z.string().transform((value) => {
          transformed++;
          return value.toUpperCase();
        }),
        quantity: z.number().default(1),
      }),
      execute(args) {
        observed = args;
        return { sku: args.sku, count: 2 };
      },
    });
    const agent = createAgent({ provider: connect(), tools: { stock } });
    await agent.run('red');
    assert.deepEqual(observed, { sku: 'RED', quantity: 1 });
    assert.equal(transformed, 1);
  });
}

test('screen admission runs before prepare for class and plain configurations', async () => {
  const { createScreenAgent } = await import('@agent-inside/core');
  class Policy {
    enabled = false;
    allow() {
      return this.enabled;
    }
  }
  for (const policy of [new Policy(), { allow: () => false }, { allow: null }]) {
    let prepared = 0;
    const screen = createScreenAgent(
      Object.assign(policy, {
        provider: workers(),
        schema: z.object({}),
        tools: {},
        reply: (message) => ({ message }),
        prepare() {
          prepared++;
          return new Response('prepared');
        },
      }),
    );
    const send = () => screen.handle(new Request('https://app.test', { method: 'POST', body: '{}' }));
    assert.equal((await send()).status, 429);
    assert.equal(prepared, 0);
    if (policy instanceof Policy) {
      policy.enabled = true;
      assert.equal((await send()).status, 200);
      assert.equal(prepared, 1);
    }
  }
});

test('structured entry points never drop inherited limits or accept misplaced grants', async () => {
  const { createResponseAssistant } = await import('@agent-inside/core/structured');
  const options = Object.assign(Object.create({ budget: { limitTokens: 0 } }), { provider: workers() });
  assert.equal((await createResponseAssistant(options).ask('red')).reply.status, 429);
  assert.throws(() => createResponseAssistant(Object.create({ ...options, allow: () => false })), TypeError);
  const assistant = createResponseAssistant({ provider: workers() });
  const thread = assistant.startThread();
  for (const option of [{ allowedTools: [] }, { budget: { limitTokens: 0 } }, { context: {} }]) {
    assert.throws(() => assistant.thread({ scope: ['a'], ...option }), TypeError);
    assert.throws(() => thread.run('red', option), TypeError);
    assert.throws(() => thread.runStreamed('red', option), TypeError);
  }
});

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' forwards a reservation denial verbatim and never commits a turn', async () => {
    const { assistantError } = await import('@agent-inside/core/errors');
    const denial = assistantError('forbidden', 'account paused');
    denial.headers.set('x-reason', 'paused');
    let saves = 0;
    const create = (reply) =>
      createAgent({
        provider: connect(),
        storage: {
          conversations: {
            load: async () => undefined,
            save: async () => {
              saves++;
            },
          },
        },
        budget: { maxTurnTokens: 100, maxOutputTokens: 100, reserve: async () => ({ reply }) },
      });
    const turn = await create(denial).run('red');
    assert.equal(turn.errorCode, 'forbidden');
    assert.equal(turn.usage.totalTokens, 0);
    assert.equal(turn.toResponse().headers.get('x-reason'), 'paused');
    assert.equal(await turn.toResponse().text(), await denial.text());
    await assert.rejects(create({ message: 'not admitted' }).run('red'), /Response/);
    assert.equal(saves, 0);
  });
}

test('screen isolation survives a class-based turn and reads the gate only once', async () => {
  const { createScreenAgent } = await import('@agent-inside/core');
  let reads = 0;
  const screen = createScreenAgent({
    provider: workers(),
    schema: z.object({}),
    tools: {},
    reply: (message) => ({ message }),
    get allow() {
      reads++;
      return async () => true;
    },
    prepare: async () => Object.assign(Object.create({ isolated: true }), { message: 'stock', context: {} }),
  });
  const plan = await screen.plan({ memory: { checkpoint: 'private' } });
  assert.equal(plan.memory, undefined);
  assert.equal(reads, 1);
});

test('HTTP configuration preserves non-enumerable budget and message before inference', async () => {
  const { handleAssistant } = await import('@agent-inside/core/structured');
  const provider = workers();
  const plan = Object.create({ message: 'red', models: provider.models });
  Object.defineProperty(plan, 'budget', { value: { limitTokens: 0, usedTokens: 0 } });
  const response = await handleAssistant(new Request('https://app.test', { method: 'POST', body: '{}' }), {
    schema: z.object({}),
    provider,
    configure: async () => plan,
  });
  assert.equal(response.status, 429);
});

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' requires all declared business permissions on every invocation', async () => {
    const { createAuth } = await import('@agent-inside/auth');
    const principal = { userId: 'alice', tenantId: 'shop', scopeId: 'A' };
    const calls = [];
    let permissions = ['inventory.read'];
    const stock = definePermissions({ Read: 'inventory.read', Price: 'price.read' }).tool({
      kind: ToolKind.Read,
      description: 'Stock',
      permissions: ['inventory.read', 'price.read'],
      inputSchema: z.strictObject({ sku: z.string() }),
      execute: ({ sku }, { context }) => {
        calls.push(context.scopeId);
        return { sku, count: 3 };
      },
    });
    const auth = createAuth({ authorize: async (owner) => ({ context: owner, permissions, accessVersion: '1' }) });
    const create = () => createAgent({ provider: connect(), tools: { stock }, auth });
    await create().run('red', { principal });
    assert.deepEqual(calls, []);
    permissions = ['price.read', 'inventory.read'];
    const result = await create().runStreamed('red', { principal }).result;
    assert.equal(result.finishReason, 'completed');
    assert.deepEqual(calls, ['A']);
  });
}

test('screen plans filter portable reads on every request', async () => {
  const { createScreenAgent } = await import('@agent-inside/core');
  const stock = definePermissions({ Stock: 'stock.read' }).tool({
    kind: ToolKind.Read,
    permissions: ['stock.read'],
    description: 'Stock',
    inputSchema: z.object({}),
    execute: () => '12',
  });
  let permissions;
  const screen = createScreenAgent({
    provider: workers(),
    schema: z.object({}),
    tools: { stock },
    policies: { stock: { read: true } },
    reply: (message) => ({ message }),
    prepare: () => ({ context: {}, message: 'stock', permissions }),
  });
  for (const grants of [undefined, ['stock.read'], []]) {
    permissions = grants;
    const plan = await screen.plan({});
    assert.equal(plan.tools.some((entry) => entry.name === 'stock'), !!grants?.length);
  }
});
