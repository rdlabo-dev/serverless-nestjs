import { bindOperation } from '../dist/tools/define.js';
import { createAgent as createScreen } from '@agent-inside/core';
import { immediateReply } from '@agent-inside/core';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolKind, memoryBudgetStore } from '@agent-inside/core';
import { createAgent } from './runtime-fixture.mjs';
import { tool } from '@agent-inside/core';
import { modelHistory } from '@agent-inside/core/structured';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { createAgentClient } from '@agent-inside/core/client';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';
import { tools } from '../../../../examples/typescript/support/inventory.mjs';
import { z } from 'zod';

function choice(choice) {
  return { type: 'choice', choice, confidence: 1 };
}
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
        const read = body.tools.some(t => t.name === 'stock') && first;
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
      const runner = mode.startsWith('thread') ? agent.startThread({ scope: ['local'] }) : agent;
      if (runner === agent) options = Object.assign(Object.create(options), { scope: ['local'] });
      if (!mode.endsWith('stream')) return runner.run('red', options);
      const { events, result } = runner.runStreamed('red', options);
      let last;
      for await (const event of events) last = event;
      assert.equal(last.type, 'run.completed');
      assert.equal(last.result, await result);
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
      await assert.rejects(async () => run(agent, new Restricted()), /allowedTools/);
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
            db.update(key, row => {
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
          execute({ sku }) {
            reads++;
            if (scenario === 'tool') throw new TypeError('private tool error');
            if (scenario === 'abort') controller.abort();
            return { sku, count: 7 };
          },
        });
        const agent = createAgent({
          provider: connect(),
          tools: { stock },
          storage: { usage, conversations },
        });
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
  const chat = createAgentClient({
    endpoint: 'https://local.test',
    fetch: async () => (await agent.run('red', { budget: { limitTokens: 50000 } })).toResponse(),
  });
  const turn = await chat.send('red');
  assert.equal(turn.data.text, 'red: 12 bottles');
  assert.ok(turn.meta.usage.totalTokens > 0);
  assert.equal(turn.meta.budget.remainingTokens, 50000 - turn.meta.usage.totalTokens);
});

import { actionSdk, lockedStore } from './action-fixture.mjs';
import { createToolCatalog, tool as portable } from '@agent-inside/core';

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
          : {
              name: 'answer_question',
              arguments: JSON.stringify({
                message: JSON.stringify(body).includes('matching this schema') ? '{"ok":true}' : 'Handled.',
              }),
            };
        first = false;
        return {
          status: 'completed',
          output: [{ type: 'function_call', ...call }],
          usage: { total_tokens: 3 },
        };
      },
    },
    'gw',
  );
}

function testAgentContract(name, connect) {
  for (const resume of [false, true])
    for (const phase of ['approve', 'execute']) {
      test(name + ' reports action failure at ' + phase + ', resume=' + resume, async () => {
        let approvals = 0,
          writes = 0;
        const reserve = portable({
          kind: ToolKind.Action,
          description: 'Reserve',
          inputSchema: z.strictObject({ sku: z.string() }),
          approval: resume ? 'required' : 'not_required',
          preview() {
            if ((!resume || ++approvals > 1) && phase === 'approve') throw Error('private approval error');
            return { summary: 'Reserve red', revision: '1', changes: {} };
          },
          execute() {
            writes++;
            throw Error('private write error');
          },
        });
        const agent = createAgent({
          provider: connect([]),
          tools: { reserve },
          storage: { conversations: lockedStore() },
          execution: { interrupts: true, checkpoints: true, version: '1' },
        });
        const thread = agent.startThread({ scope: ['owner'] });
        const first = await thread.run('Reserve red');
        const turn = resume ? await thread.resume({ interruptId: first.interrupt.interruptId, approved: true }) : first;
        assert.equal(writes, Number(phase === 'execute'));
        assert.equal(turn.errorCode, 'internal_error');
        assert.equal(
          turn.text,
          phase === 'approve' ? 'Action was not executed.' : 'Action outcome unknown. Check before retrying.',
        );
        assert.equal((await turn.toResponse().json()).message, turn.text);
        assert.equal(turn.trace.find(row => row.stage === 'tool').status, 'failed');
        assert.doesNotMatch(JSON.stringify(turn), /private (approval|write) error/);
      });
    }

  for (const phase of ['reauthorization', 'execution']) {
    test(name + ' catalog failure during ' + phase, async () => {
      let consumed = false,
        writes = 0;
      const checks = [],
        approvals = [];
      const reserve = portable({
        enabled: true,
        kind: 'action',
        description: 'Reserve',
        inputSchema: z.strictObject({ sku: z.string() }),
        approval(_, request) {
          approvals.push(request);
          return 'not_required';
        },
        preview: () => ({ summary: 'Reserve red', revision: '1', changes: {} }),
        execute() {
          writes++;
          throw Error('response lost');
        },
      });
      const catalog = createToolCatalog(
        { reserve: { tool: reserve } },
        {
          authorize() {
            checks.push(consumed);
            if (consumed && phase === 'reauthorization') throw Error('permission revoked');
          },
        },
      );
      const conversations = lockedStore();
      const agent = createAgent({
        provider: connect([]),
        tools: catalog.tools,
        storage: { conversations },
        execution: { checkpoints: true, version: '1' },
      });
      const turn = await agent.run('Reserve red', {
        scope: ['owner'],
        ...catalog.access({}, async () => {
          consumed = true;
          return 'key';
        }),
      });
      assert.deepEqual(checks, phase === 'execution' ? [false, false, true, true] : [false, false, true]);
      assert.equal(approvals.length, phase === 'execution' ? 2 : 1);
      for (const request of approvals) {
        assert.ok(request.toolCallId);
        assert.ok(!('idempotencyKey' in request));
      }
      const { execution } = conversations.rows.values().next().value;
      if (phase === 'reauthorization') {
        assert.equal(writes, 0);
        assert.equal(turn.text, 'Action was not executed.');
        assert.equal(execution, undefined);
      } else {
        assert.equal(writes, 1);
        assert.equal(turn.text, 'Action outcome unknown. Check before retrying.');
        assert.deepEqual(execution.write, { name: 'reserve', key: 'key', state: 'claimed' });
      }
    });
  }

  for (const mode of ['projected', 'denied']) {
    test(name + ' action output ' + mode, async () => {
      const log = [],
        saved = new Map();
      let writes = 0,
        projects = 0;
      const reserve = portable({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema: z.strictObject({ sku: z.string() }),
        approval: mode === 'denied' ? 'required' : 'not_required',
        preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
        execute() {
          writes++;
          return { quantity: 7, privateId: 'never-publish' };
        },
        toModelOutput(result) {
          projects++;
          return { remainingStock: result.quantity };
        },
      });
      const observed = [];
      const agent = createAgent({
        provider: connect(log),
        onEvent(event) {
          observed.push(event);
        },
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
      const options = { scope: ['owner'], budget: { limitTokens: 1000 } };
      const turn = await agent.run('Reserve one', options);
      assert.equal(turn.finishReason, 'completed');
      assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
      assert.deepEqual(
        observed.filter(e => e.type === 'tool.completed' && e.name === 'reserve').map(e => e.status),
        [mode === 'denied' ? 'confirmation_required' : 'completed'],
      );
      assert.doesNotMatch(JSON.stringify(observed), /remainingStock|never-publish|public-operation|Reserve one/);
      assert.equal(observed.at(-1).totalTokens, turn.usage.totalTokens);
      assert.equal(turn.text, mode === 'denied' ? 'Confirmation required. No action taken.' : 'Action completed.');
      const next = await agent.runStreamed('Check again', { ...options, threadId: turn.threadId }).result;
      assert.equal(next.finishReason, 'completed');
      assert.equal(next.budget.usedTokens, turn.usage.totalTokens + next.usage.totalTokens);
      assert.equal(writes, mode === 'denied' ? 0 : 1);
      assert.equal(projects, 0);
      assert.deepEqual(JSON.parse([...saved.values()][0]).state.recent, [
        'Reserve one',
        turn.text,
        'Check again',
        next.text,
      ]);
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
    const inheritedCap = Object.assign(Object.create({ limits: { maxTokens: 0 } }), options);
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

  test(name + ' keeps reviewer decisions separate from configured prices', async () => {
    const history = modelHistory({
      '["routine","small"]': { attempts: 10, accepted: 0, tokens: 200, cost: null },
    });
    const provider = connect();
    const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
    const agent = createAgent({
      provider:
        name === 'sdk' ? { ...provider, model: modelId => ({ ...provider.models.routine, modelId }) } : provider,
      models,
      tools,
      modelHistory: history,
      rates: { small: { input: 1, output: 2 }, medium: { input: 2, output: 4 } },
    });
    const turn = await agent.run('red');
    assert.equal(turn.trace.find(row => row.stage === 'route').selected, 'routine');
  });

  test(name + ' preserves settled work and history when routing statistics fail', async () => {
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
        sku: z.string().transform(value => {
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
  class Policy {
    enabled = false;
    allow() {
      return this.enabled;
    }
  }
  for (const policy of [new Policy(), { allow: () => false }, { allow: null }]) {
    let prepared = 0;
    const screen = createScreen({
      model: workers(),
      tools: {},
      request: Object.assign(policy, {
        schema: z.object({}),
        reply: message => ({ message }),
        prepare() {
          prepared++;
          return immediateReply({ message: 'prepared' });
        },
      }),
    });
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
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const options = Object.assign(Object.create({ budget: { limitTokens: 0 } }), { provider: workers() });
  assert.equal((await createStructuredAgent(options).run('red')).reply.status, 429);
  assert.throws(() => createStructuredAgent(Object.create({ ...options, allow: () => false })), TypeError);
  const assistant = createStructuredAgent({ provider: workers() });
  const thread = assistant.startThread();
  assert.throws(() => assistant.thread({ scope: ['a'], context: {} }), TypeError);
  for (const option of [{ allowedTools: [] }, { budget: { limitTokens: 0 } }, { permissions: [] }]) {
    assert.throws(() => assistant.thread({ scope: ['a'], ...option }), TypeError);
    assert.throws(() => thread.run('red', option), TypeError);
    assert.throws(() => thread.runStreamed('red', option), TypeError);
  }
});

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' forwards a reservation denial verbatim and never commits a turn', async () => {
    const { agentError } = await import('@agent-inside/core');
    const denial = agentError('forbidden', 'account paused');
    denial.headers.set('x-reason', 'paused');
    let saves = 0;
    function create(reply) {
      return createAgent({
        provider: connect(),
        storage: {
          conversations: {
            load: async () => undefined,
            async save() {
              saves++;
            },
          },
        },
        budget: { maxTurnTokens: 100, maxOutputTokens: 100, reserve: async () => ({ reply }) },
      });
    }
    const turn = await create(denial).run('red', { scope: ['local'] });
    assert.equal(turn.errorCode, 'forbidden');
    assert.equal(turn.usage.totalTokens, 0);
    assert.equal(turn.toResponse().headers.get('x-reason'), 'paused');
    assert.equal(await turn.toResponse().text(), await denial.text());
    await assert.rejects(create({ message: 'not admitted' }).run('red', { scope: ['local'] }), /Response/);
    assert.equal(saves, 0);
  });
}

test('screen isolation survives a class-based turn and reads the gate only once', async () => {
  let reads = 0;
  const screen = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.object({}),
      reply: message => ({ message }),
      get allow() {
        reads++;
        return async () => true;
      },
      prepare: async () => Object.assign(Object.create({ isolated: true }), { message: 'stock', context: {} }),
    },
  });
  const plan = await screen.plan({ memory: { checkpoint: 'private' } });
  assert.equal(plan.memory, undefined);
  assert.equal(reads, 1);
});

test('HTTP configuration preserves non-enumerable budget and message before inference', async () => {
  const { handleAssistant } = await import('../dist/agent/response.js');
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
    let canRead = false;
    const { stock } = createToolCatalog({
      stock: {
        tool: portable({
          enabled: ctx => ctx.canRead,
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema: z.strictObject({ sku: z.string() }),
          execute({ sku }, { context }) {
            calls.push(context.scopeId);
            return { sku, count: 3 };
          },
        }),
      },
    });
    const auth = createAuth({
      authorize: async owner => ({ context: { ...owner, canRead }, accessVersion: '1' }),
    });
    const create = () => createAgent({ provider: connect(), tools: { stock }, auth });
    await create().run('red', { principal });
    assert.deepEqual(calls, []);
    canRead = true;
    const result = await create().runStreamed('red', { principal }).result;
    assert.equal(result.finishReason, 'completed');
    assert.deepEqual(calls, ['A']);
  });
}

test('screen plans filter portable reads on every request', async () => {
  const { stock } = createToolCatalog({
    stock: {
      tool: portable({
        enabled: ctx => ctx.allowed,
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema: z.object({}),
        execute: () => '12',
      }),
    },
  });
  let permissions;
  const screen = createScreen({
    model: workers(),
    tools: { stock },
    request: {
      schema: z.object({}),
      reply: message => ({ message }),
      prepare: () => ({ context: { allowed: !!permissions?.length }, message: 'stock' }),
    },
  });
  for (const grants of [undefined, ['stock.read'], []]) {
    permissions = grants;
    const plan = await screen.plan({});
    assert.deepEqual(
      plan.directReads.tools.map(t => t.name),
      grants?.length ? ['stock'] : [],
    );
    assert.equal(
      plan.tools.some(entry => entry.name === 'stock'),
      !!grants?.length,
    );
  }
});

for (const [transport, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  for (const route of ['run', 'runStreamed', 'startThread', 'resumeThread']) {
    test(transport + ' ' + route + ' checks live access before history, tools or billing', async () => {
      const { createAuth } = await import('@agent-inside/auth');
      const principal = { userId: 'alice', tenantId: 'shop', scopeId: 'A' };
      const effects = [];
      const auth = createAuth({
        async authorize() {
          effects.push('authorize');
          return null;
        },
      });
      const { stock } = createToolCatalog({
        stock: {
          tool: portable({
            enabled: true,
            description: 'Stock',
            kind: ToolKind.Read,
            inputSchema: z.object({}),
            execute: () => effects.push('tool'),
          }),
        },
      });
      const storage = {
        conversations: {
          load: async () => effects.push('load'),
          save: async () => effects.push('save'),
        },
        usage: { update: () => effects.push('reserve') },
      };
      const observed = [];
      const agent = createAgent({
        provider: connect(),
        tools: { stock },
        auth,
        storage,
        onEvent: e => observed.push(e),
      });
      const budget = { limitTokens: 50000 };
      const invoke = {
        run: () => agent.run('red', { principal, budget }),
        runStreamed: () => agent.runStreamed('red', { principal, budget }).result,
        startThread: () => agent.startThread({ principal }).run('red', { budget }),
        resumeThread: () =>
          agent.resumeThread(crypto.randomUUID(), { principal }).runStreamed('red', { budget }).result,
      };
      const turn = await invoke[route]();
      assert.deepEqual(
        observed.map(e => e.type),
        ['run.started', 'run.completed'],
      );
      assert.equal(observed.at(-1).errorCode, 'forbidden');
      assert.equal(observed.at(-1).totalTokens, 0);
      assert.deepEqual(effects, ['authorize']);
      assert.equal(turn.errorCode, 'forbidden');
      assert.deepEqual(turn.usage.calls, []);
      assert.equal(turn.usage.totalTokens, 0);
      assert.equal(turn.toResponse().status, 403);
    });
  }
}

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' observation cannot alter dispatch, billing, persistence or the result', async () => {
    async function execute(observe) {
      const events = [],
        effects = [];
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema: z.object({ sku: z.string() }),
        execute({ sku }) {
          effects.push(sku);
          return { count: 9, private: 'sensitive-data' };
        },
      });
      const agent = createAgent({
        provider: connect(),
        tools: { stock },
        storage: {
          conversations: {
            async load() {
              effects.push('load');
            },
            async save() {
              effects.push('save');
            },
          },
        },
        onEvent: observe
          ? e => {
              events.push(e);
              if (e.type === 'run.completed') effects.push('end');
              if (e.type === 'tool.started') return Promise.reject(new Error('logger'));
              throw new Error('logger');
            }
          : undefined,
      });
      const stream = agent.runStreamed('red', { scope: ['sensitive-scope'], budget: { limitTokens: 1000 } });
      const turn = await stream.result;
      const received = await Array.fromAsync(stream.events);
      if (observe) {
        assert.equal(turn.finishReason, 'completed');
        assert.deepEqual(effects, ['load', 'red', 'save', 'end']);
        assert.equal(new Set(events.map(e => e.runId)).size, 1);
        assert.ok(events.every(e => Object.isFrozen(e) && e.runId === received[0].runId));
        assert.deepEqual(
          events.map(e => e.sequence),
          events.map((_, i) => i + 1),
        );
        assert.ok(events.every(e => e.rootRunId === e.runId && Number.isSafeInteger(e.timestamp)));
        assert.deepEqual(
          events.filter(e => e.type === 'usage.recorded').map(e => e.entry),
          turn.usage.entries,
        );
        assert.deepEqual(events.filter(e => e.type !== 'usage.recorded').slice(1, -1), received.slice(1, -1));
        assert.deepEqual(
          received.map(e => e.sequence),
          events.filter(e => e.type !== 'usage.recorded').map(e => e.sequence),
        );
        assert.equal(events.at(-1).status, turn.finishReason);
        assert.equal(events.at(-1).totalTokens, turn.usage.totalTokens);
        assert.doesNotMatch(JSON.stringify(events), /sensitive|"red"|threadId|"args"|"turn"|"text"/);
        assert.ok(turn.trace.every(e => e.runId === events[0].runId && e.durationMs >= 0));
        assert.equal(new Set(turn.trace.map(e => e.stepId)).size, turn.trace.length);
        const reviews = events.filter(e => e.type === 'review.completed');
        assert.ok(reviews.length);
        for (const e of reviews) {
          const target = turn.trace.find(row => row.stepId === e.targetStepId);
          assert.equal(target.stage, 'generate');
          assert.equal(target.verdict, e.verdict);
          assert.equal(turn.trace.find(row => row.stepId === e.stepId).targetStepId, e.targetStepId);
        }
        for (const e of events.filter(e => e.type === 'tool.started' || e.type === 'stage.started')) {
          const ends = events.filter(
            other => other.stepId === e.stepId && other.type === e.type.replace('started', 'completed'),
          );
          assert.equal(ends.length, 1);
          assert.ok(ends[0].durationMs >= 0);
        }
      }
      const entries = turn.usage.entries.map(({ id, runId, ...record }, index) => {
        assert.equal(runId, turn.runId);
        assert.equal(id, runId + '/' + (index + 1));
        return record;
      });
      return {
        text: turn.text,
        usage: { ...turn.usage, entries },
        budget: turn.budget,
        effects: effects.filter(x => x !== 'end'),
      };
    }
    assert.deepEqual(await execute(true), await execute(false));
  });
  test(name + ' failed persistence, budget denial and cancellation close distinct runs once', async () => {
    const events = [];
    const agent = createAgent({
      provider: connect(),
      tools,
      onEvent: e => events.push(e),
      storage: {
        conversations: {
          async load() {},
          async save() {
            throw new Error('private');
          },
        },
      },
    });
    const turns = [
      await agent.run('red', { scope: ['local'] }),
      await agent.run('red', { scope: ['local'], budget: { limitTokens: 0 } }),
      await agent.run('red', { scope: ['local'], signal: AbortSignal.abort() }),
    ];
    const ends = events.filter(e => e.type === 'run.completed');
    assert.deepEqual(
      ends.map(e => e.status),
      ['error', 'budget_exceeded', 'cancelled'],
    );
    assert.equal(new Set(ends.map(e => e.runId)).size, 3);
    assert.deepEqual(
      ends.map(e => e.totalTokens),
      turns.map(t => t.usage.totalTokens),
    );
    assert.ok(ends[0].totalTokens > 0);
    assert.doesNotMatch(JSON.stringify(events), /private/);
  });
}
test('screen observes execution only after HTTP admission', async () => {
  const events = [];
  const screen = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.object({}),
      reply: message => ({ message }),
      prepare: () => ({ message: 'private', context: {} }),
      onEvent: e => events.push(e),
    },
  });
  assert.throws(() => screen.handle(new Request('https://app.test/'), { onEvent() {} }), /onEvent/);
  await screen.handle(new Request('https://app.test/'));
  assert.equal(events.length, 0);
  const response = await screen.handle(new Request('https://app.test/', { method: 'POST', body: '{}' }));
  assert.equal(response.status, 200);
  assert.equal(events[0].type, 'run.started');
  assert.equal(events.at(-1).type, 'run.completed');
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

for (const failure of ['classify', 'review', 'abort', 'invalid usage']) {
  test('a ' + failure + ' interruption leaves matching stage events and trace rows', async () => {
    const events = [];
    const controller = new AbortController();
    const agent = createAgent({
      provider: {
        ...localProvider,
        async jev(input) {
          if ((input.questions.difficulty ? 'classify' : 'review') === failure) throw Error('sensitive');
          if (input.questions.review && failure === 'invalid usage') return { tokens: -1, answers: {} };
          return localProvider.jev(input);
        },
      },
      tools,
      onEvent(e) {
        events.push(e);
        if (e.type === 'stage.started' && failure === 'abort') controller.abort();
      },
    });
    const turn = await agent.run('red', { signal: controller.signal });
    const end = events.findLast(e => e.type === 'stage.completed');
    assert.equal(end.status, failure === 'abort' ? 'cancelled' : 'failed');
    assert.equal(turn.trace.find(e => e.stepId === end.stepId).status, end.status);
    assert.equal(events.at(-1).status, turn.finishReason);
    assert.doesNotMatch(JSON.stringify(events), /sensitive/);
    if (failure === 'review' || failure === 'invalid usage') {
      const review = events.find(e => e.type === 'review.completed');
      assert.equal(review.verdict, 'unavailable');
      assert.equal(review.targetStepId, turn.trace.find(e => e.stage === 'generate').stepId);
      assert.equal(review.stepId, end.stepId);
      assert.equal(turn.trace.find(e => e.stepId === end.stepId).targetStepId, review.targetStepId);
    }
  });
}

for (const [name, connect] of Object.entries({ direct: actionWorkers, sdk: actionSdk })) {
  test(name + ' binds the action schema once even with resume enabled', () => {
    let defaults = 0;
    const reserve = portable({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema: z.object({ sku: z.string().default(() => String(++defaults)) }),
      approval: 'required',
      preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
      execute() {},
    });
    createAgent({
      provider: connect([]),
      tools: { reserve },
      execution: { interrupts: true, version: '1' },
      storage: { conversations: lockedStore() },
    });
    assert.equal(defaults, 1);
  });

  function interruptFixture(checkpoints = false) {
    const log = [],
      writes = [],
      events = [],
      conversations = lockedStore();
    let current = 'v1';
    const reserve = portable({
      kind: ToolKind.Action,
      description: 'reserve',
      inputSchema: z.object({ sku: z.string() }),
      approval: 'required',
      preview: ({ sku }) => ({ summary: 'Reserve ' + sku, revision: current, changes: {} }),
      execute(args, ctx) {
        writes.push({ args, key: ctx.idempotencyKey, version: ctx.expectedVersion });
        return { secret: 1 };
      },
    });
    function create() {
      return createAgent({
        provider: connect(log),
        tools: { reserve },
        onEvent: e => events.push(e),
        storage: { conversations },
        execution: { interrupts: true, checkpoints, version: '1' },
      });
    }
    const scope = ['tenant', 'owner'];
    const thread = create().startThread({ scope });
    return {
      thread,
      log,
      writes,
      events,
      conversations,
      change() {
        current = 'v2';
      },
      reopen: (owner = scope) => create().resumeThread(thread.id, { scope: owner }),
    };
  }
  test(name + ' finishes a checkpointed approval without spending an answer budget', async () => {
    const { thread, writes, log } = interruptFixture(true);
    const budget = { accountId: 'shop', limitTokens: 50000 };
    const first = await thread.run('reserve red', { budget });
    assert.equal(first.finishReason, 'interrupted');
    const calls = log.length;
    const decision = { interruptId: first.interrupt.interruptId, approved: true };
    const result = await thread.resume(decision, { budget: { ...budget, limitTokens: 0 } });
    assert.equal(result.finishReason, 'completed');
    assert.equal(result.text, 'Action completed.');
    assert.equal(result.usage.totalTokens, 0);
    assert.equal(log.length, calls);
    assert.equal(writes.length, 1);
    assert.deepEqual(
      result.usage.entries.map(e => e.metric),
      ['tool.dispatch'],
    );
    assert.deepEqual(
      result.trace.map(e => [e.stage, e.name, e.status]),
      [['tool', 'reserve', 'completed']],
    );
    assert.equal((await thread.recover(first.runId, { budget })).errorCode, 'thread_conflict');
    assert.equal(writes.length, 1);
  });

  test(name + ' pauses a reviewed action and resumes once without model reselection', async () => {
    const { thread, log, writes, events, reopen } = interruptFixture();
    const result = await thread.runStreamed('reserve red').result;
    assert.equal(result.finishReason, 'interrupted');
    assert.equal(result.interrupt.summary, 'Reserve red');
    assert.equal(events.at(-1).status, 'interrupted');
    assert.equal(events.at(-1).totalTokens, result.usage.totalTokens);
    assert.ok(result.usage.totalTokens > 0);
    assert.equal(writes.length, 0);
    const wire = await result.toResponse().json();
    assert.deepEqual(wire.meta.interrupt, result.interrupt);
    const structured = createAgentClient({
      endpoint: '/reserve',
      replySchema: z.object({ text: z.string() }),
      fetch: async () => result.toResponse(),
      history: { prepare: () => ({ body: {}, transcript: { advance: assert.fail } }) },
    });
    const confirmation = await structured.send('reserve');
    assert.equal(confirmation.finishReason, 'interrupted');
    assert.deepEqual(confirmation.interrupt, result.interrupt);
    assert.equal(confirmation.meta.threadId, result.threadId);
    assert.ok(!('data' in confirmation));
    assert.doesNotMatch(JSON.stringify(events), /Reserve red|interruptId/);
    for (const sse of [false, true]) {
      const client = createAgentClient({
        endpoint: 'https://app.test',
        fetch: async () =>
          sse
            ? new Response('event: reply\ndata: ' + JSON.stringify(wire) + '\n\n', {
                headers: { 'content-type': 'text/event-stream' },
              })
            : result.toResponse(),
      });
      assert.deepEqual((await client.send('reserve')).interrupt, result.interrupt);
    }
    const before = log.length;
    assert.equal((await thread.run('reserve')).errorCode, 'thread_conflict');
    const decision = { interruptId: result.interrupt.interruptId, approved: true };
    assert.throws(() => thread.resume({ ...decision, args: { sku: 'blue' } }));
    assert.equal((await reopen(['other']).resume(decision)).errorCode, 'thread_not_found');
    const confirmed = await Promise.all([reopen().resume(decision), thread.resume(decision)]);
    for (const turn of confirmed) {
      assert.equal(turn.finishReason, 'completed');
      assert.equal(turn.usage.totalTokens, 0);
      assert.doesNotMatch(JSON.stringify(turn), /secret/);
    }
    assert.equal(log.length, before);
    assert.deepEqual(writes, [{ args: { sku: 'red' }, key: decision.interruptId, version: 'v1' }]);
  });
  for (const phase of ['pending', 'claimed']) {
    test(name + ' protects ' + phase + ' commands from another API sharing the same store', async () => {
      const { createStructuredAgent } = await import('../dist/agent/response.js');
      const { thread, conversations } = interruptFixture();
      await thread.run('reserve');
      const command = conversations.rows.values().next().value.interrupt;
      if (phase === 'claimed') {
        const { name, version, interruptId } = command;
        conversations.rows.values().next().value.interrupt = { name, version, interruptId, state: phase };
      }
      const expected = structuredClone(conversations.rows.values().next().value.interrupt);
      const other = createStructuredAgent({ provider: workers(), threads: conversations }).thread({
        scope: ['tenant', 'owner'],
        id: thread.id,
      });
      await assert.rejects(other.run('overwrite'), asyncError => asyncError.response.status === 404);
      const same = createStructuredAgent({
        provider: workers(),
        threads: conversations,
        tools: {
          reserve: tool({
            kind: ToolKind.Read,
            description: 'Reserve',
            inputSchema: z.object({}),
            execute: assert.fail,
          }),
        },
      }).thread({ scope: ['tenant', 'owner'], id: thread.id });
      await assert.rejects(same.run('overwrite'), asyncError => asyncError.response.status === 409);
      assert.deepEqual(conversations.rows.values().next().value.interrupt, expected);
    });
  }
  test(name + ' retains charges if interrupt persistence fails', async () => {
    const { thread, events, conversations, writes } = interruptFixture();
    conversations.save = async () => {
      throw Error('offline');
    };
    const turn = await thread.run('reserve', { budget: { limitTokens: 10000 } });
    assert.equal(turn.finishReason, 'error');
    assert.ok(turn.usage.totalTokens > 0);
    assert.equal(events.at(-1).totalTokens, turn.usage.totalTokens);
    assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
    assert.ok(turn.trace.length);
    assert.equal(writes.length, 0);
  });
  test(name + ' cancels safely before entering the claimed action', async () => {
    const { thread, writes, conversations } = interruptFixture();
    const { interrupt } = await thread.run('reserve');
    const controller = new AbortController();
    const save = conversations.save;
    conversations.save = async (key, value) => {
      await save(key, value);
      if (JSON.parse(value).state.interrupt.state === 'claimed') controller.abort();
    };
    const turn = await thread.resume(
      { interruptId: interrupt.interruptId, approved: true },
      { signal: controller.signal },
    );
    assert.equal(turn.finishReason, 'cancelled');
    assert.equal(turn.trace.find(e => e.stage === 'tool')?.status, 'cancelled');
    assert.equal(turn.text, 'Action was not executed.');
    assert.equal(conversations.rows.values().next().value.interrupt.state, 'invalidated');
    assert.equal(writes.length, 0);
  });
  test(name + ' validates a host receipt without generating a draft', async () => {
    const log = [];
    let writes = 0;
    const reserve = portable({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema: z.object({ sku: z.string() }),
      approval: 'not_required',
      execute: () => ++writes,
      reply: count => JSON.stringify({ count }),
    });
    const agent = createAgent({ provider: connect(log), tools: { reserve } });
    const turn = await agent.run('reserve', { output: z.object({ count: z.number() }) });
    assert.equal(writes, 1);
    assert.deepEqual(turn.output, { count: 1 });
    const controller = new AbortController();
    const aborted = await createAgent({ provider: connect([]), tools: { reserve } }).run('reserve', {
      signal: controller.signal,
      output: z.object({ count: z.number() }).refine(async () => {
        controller.abort();
        return true;
      }),
    });
    assert.equal(aborted.finishReason, 'cancelled');
    assert.equal(aborted.text, 'Action completed.');
  });
  for (const mode of ['decline', 'stale', 'expired', 'lost receipt']) {
    test(name + ' stops replay after ' + mode, async () => {
      const { thread, writes, conversations, change } = interruptFixture();
      const { interrupt } = await thread.run('reserve');
      const decision = { interruptId: interrupt.interruptId, approved: mode !== 'decline' };
      if (mode === 'stale') change();
      if (mode === 'expired') conversations.rows.values().next().value.interrupt.expiresAt = 0;
      if (mode === 'lost receipt') {
        const save = conversations.save;
        conversations.save = async (key, value) => {
          if (JSON.parse(value).state.interrupt.state === 'completed') throw Error('offline');
          await save(key, value);
        };
      }
      const first = await thread.resume(decision);
      assert.equal(first.finishReason, mode === 'decline' ? 'completed' : mode === 'stale' ? 'interrupted' : 'error');
      assert.equal((await thread.resume({ ...decision, approved: true })).finishReason, 'error');
      if (mode === 'lost receipt') assert.equal((await thread.run('reserve')).errorCode, 'thread_conflict');
      assert.equal(writes.length, mode === 'lost receipt' ? 1 : 0);
    });
  }
}

for (const [name, connect] of Object.entries({ sdk: actionSdk, direct: actionWorkers })) {
  test(
    name + ' confirmation requires live membership and binds the original owner and permission version',
    async () => {
      const { createAuth } = await import('@agent-inside/auth');
      const conversations = lockedStore();
      const principal = { tenantId: 'shop', userId: 'alice', scopeId: 'A' };
      let writes = 0,
        active = true,
        credentialVersion = 'v1',
        accessVersion = '1';
      const auth = createAuth({
        authorize: async owner => (active ? { context: { owner }, credentialVersion, accessVersion } : null),
      });
      const { reserve } = createToolCatalog({
        reserve: {
          tool: portable({
            enabled: true,
            kind: ToolKind.Action,
            description: 'Reserve',
            inputSchema: z.object({ sku: z.string().transform(value => value + '!') }),
            approval: 'required',
            preview: args => ({ summary: args.sku, revision: 'stock1', changes: {} }),
            execute(args, { context }) {
              assert.equal(args.sku, 'red!');
              assert.equal(context.owner.userId, 'alice');
              writes++;
            },
          }),
        },
      });
      const agent = createAgent({
        tools: { reserve },
        provider: connect([]),
        storage: { conversations },
        execution: { interrupts: true, version: 'v1' },
        auth,
      });
      const thread = agent.startThread({ principal });
      const first = await thread.run('reserve');
      assert.equal(first.finishReason, 'interrupted');
      const input = { interruptId: first.interrupt.interruptId, approved: true };
      active = false;
      assert.equal((await thread.resume(input)).errorCode, 'forbidden');
      active = true;
      credentialVersion = 'v2';
      assert.equal((await thread.resume(input)).errorCode, 'thread_not_found');
      credentialVersion = 'v1';
      accessVersion = '2';
      assert.equal((await thread.resume(input)).errorCode, 'thread_not_found');
      accessVersion = '1';
      assert.equal(
        (await agent.resumeThread(thread.id, { principal: { ...principal, userId: 'bob' } }).resume(input)).errorCode,
        'thread_not_found',
      );
      assert.equal(writes, 0);
      const result = await agent.resumeThread(thread.id, { principal }).resume(input);
      assert.equal(result.finishReason, 'completed');
      assert.equal(writes, 1);
    },
  );
}

test('direct approval needs no model output capability', async () => {
  let writes = 0;
  const reserve = portable({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'required',
    preview: () => ({ summary: 'red', revision: '1', changes: {} }),
    execute: () => ++writes,
  });
  const agent = createAgent({
    provider: Object.assign(actionWorkers([]), { supportsMaxOutputTokens: false }),
    tools: { reserve },
    storage: { conversations: lockedStore() },
    execution: { interrupts: true, version: '1', checkpoints: true },
  });
  const thread = agent.startThread({ scope: ['tenant'] });
  const turn = await thread.run('Reserve red');
  const input = { interruptId: turn.interrupt.interruptId, approved: true };
  const confirmed = await thread.resume(input, { limits: { maxOutputTokens: 20 } });
  assert.equal(confirmed.finishReason, 'completed');
  assert.equal(confirmed.usage.totalTokens, 0);
  assert.equal(writes, 1);
});

test('direct applies steering before dispatch exactly once', async () => {
  const log = [];
  const reserve = portable({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'not_required',
    execute: () => 1,
  });
  const agent = createAgent({ provider: actionWorkers(log), tools: { reserve } });
  const execution = agent.runStreamed('reserve');
  assert.equal(execution.steer('Reply in French'), true);
  assert.equal((await execution.result).finishReason, 'completed');
  const requests = log.filter(body => body.input && body.tools);
  assert.equal(requests.length, 1);
  for (const body of requests) assert.equal(body.input.filter(row => row.content === 'Reply in French').length, 1);
});

for (const [name, connect] of Object.entries({ direct: workers, sdk: () => localProvider })) {
  test(name + ' rejects misplaced limits before any reservation or inference', async () => {
    let reservations = 0;
    const options = {
      provider: connect(),
      tools,
      budget: {
        limitTokens: 100,
        store: {
          update() {
            reservations++;
            throw Error();
          },
        },
      },
    };
    const agent = createAgent(options);
    for (const key of [
      'maxTurnTokens',
      'maxSteps',
      'maxTokens',
      'maxRetries',
      'maxParallelReads',
      'timeoutMs',
      'maxOutputTokens',
    ]) {
      const misplaced = { [key]: 0 };
      assert.throws(() => createAgent({ ...options, ...misplaced }), /limits/);
      assert.throws(() => agent.startThread(misplaced), /limits/);
      await assert.rejects(agent.run('red', misplaced), /limits/);
      await assert.rejects(agent.startThread().runStreamed('red', misplaced).result, /limits/);
    }
    const adapter = {
      maxTurnTokens: 100,
      maxOutputTokens: 20,
      async reserve() {
        reservations++;
        throw Error();
      },
    };
    for (const misplaced of [
      { maxTokens: 0 },
      { maxSteps: 1 },
      { maxParallelReads: 2 },
      { timeoutMs: 1 },
      { maxRetries: 0 },
      { limits: { maxTokens: 0 } },
    ]) {
      assert.throws(() => createAgent({ ...options, budget: { ...adapter, ...misplaced } }), /limits/);
    }
    assert.doesNotThrow(() => createAgent({ ...options, budget: adapter }));
    const standalone = createAgent({ provider: options.provider, tools });
    for (const misplaced of [
      { maxTokens: 0 },
      { maxSteps: 1 },
      { maxParallelReads: 2 },
      { timeoutMs: 1 },
      { maxRetries: 0 },
      { maxOutputTokens: 1 },
      { limits: { maxTokens: 0 } },
      Object.create({ maxTokens: 0 }),
    ]) {
      const budget = Object.assign(misplaced, options.budget);
      assert.throws(() => createAgent({ ...options, budget }), /limits/);
      await assert.rejects(standalone.run('red', { budget }), /limits/);
    }
    assert.equal(reservations, 0);
  });
}

test('custom requests share validation, admission, execution and safe delivery', async () => {
  const events = [];
  let calls = 0;
  let allowed = false;
  const agent = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.strictObject({ message: z.string().trim().min(1) }),
      allow: async () => allowed,
      reply: message => ({ message }),
      prepare({ message }) {
        calls++;
        return { message, context: { secret: 'hidden' }, budget: { limitTokens: 1000, usedTokens: 2 } };
      },
      onEvent: event => events.push(event),
    },
  });
  const input = { message: 'hello' };
  const post = body =>
    agent.handle(new Request('https://example.test/', { method: 'POST', body: JSON.stringify(body) }));
  for (const send of [post, body => agent.run(body)]) {
    assert.equal((await send({ ...input, permissions: ['all'] })).status, 400);
    assert.equal((await send(input)).status, 429);
  }
  assert.equal(calls, 0);
  assert.equal(events.length, 0);
  allowed = true;
  const turn = await agent.run(input);
  assert.equal(turn.finishReason, 'completed');
  assert.equal(turn.runId, events[0].runId);
  assert.equal(turn.text, turn.output.message);
  const json = await turn.toResponse().json();
  assert.deepEqual(await (await post(input)).json(), json);
  assert.doesNotMatch(JSON.stringify(json), /hidden|runId|trace/);
  assert.equal(calls, 2);
});

test('run rejects misplaced authorization and limits before preparing a request', async () => {
  let prepared = 0;
  const agent = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.object({}),
      reply: message => ({ message }),
      prepare() {
        prepared++;
        return { message: '  ', context: {} };
      },
    },
  });
  for (const bad of [
    { allowedTools: [] },
    { permissions: [] },
    { limits: { maxTokens: 5 } },
    { context: [] },
    { budget: { limitTokens: 0 } },
  ]) {
    await assert.rejects(agent.run({}, bad), TypeError);
    await assert.rejects(agent.run({}, Object.create(bad)), TypeError);
  }
  assert.equal(prepared, 0);
  assert.equal((await agent.run({})).status, 400);
  assert.equal((await agent.handle(new Request('https://test', { method: 'POST', body: '{}' }))).status, 400);
});
test('built-in replies use the host formatter and preserve verified proposals', async () => {
  const agent = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.object({}),
      reply: message => ({ custom: message }),
      prepare: () => ({ message: 'hello', context: {} }),
    },
  });
  const turn = await agent.run({});
  assert.deepEqual(turn.output, { custom: 'done' });
  assert.deepEqual((await turn.toResponse().json()).data, turn.output);
  const plan = await agent.plan({ controls: [{ id: 1, kind: 'open' }] });
  const choose = plan.tools.find(t => t.name === 'choose_control');
  assert.deepEqual(await choose.execute({ name: choose.name, args: { action: 1, message: 'open' } }, {}), {
    custom: 'open',
  });
  assert.equal(await choose.execute({ name: choose.name, args: { action: 2, message: 'open' } }, {}), undefined);
});

test('host replies retain validated edits and clarification choices', async () => {
  const agent = createScreen({
    model: workers(),
    tools: {},
    request: {
      schema: z.object({}),
      reply: (message, details) => ({ message, ...details }),
      prepare: () => ({ message: 'hello', context: {} }),
    },
  });
  const plan = await agent.plan({ controls: [{ id: 1, kind: 'input' }] });
  const execute = (name, args) => plan.tools.find(t => t.name === name).execute({ name, args }, {});
  const fields = [{ id: 1, value: '12' }];
  assert.deepEqual(await execute('fill_form', { message: 'fill', fields }), {
    message: 'fill',
    fields,
    action: null,
  });
  const message = 'Red or blue?';
  const options = ['Red', 'blue'];
  const reply = await execute('ask_user', { message, options, clarification: 'none' });
  assert.deepEqual(reply.replyOptions, options);
});

test('standalone reads preserve native return values for synchronous and asynchronous handlers', async () => {
  for (const value of [{ date: new Date(0), missing: undefined }, { toJSON: () => ({ public: true }) }]) {
    for (const execute of [() => value, async () => value]) {
      const read = bindOperation({
        kind: 'read',
        name: 'stock',
        description: 'Read inventory',
        inputSchema: z.strictObject({}),
        execute,
      });
      assert.equal(await read.read({ name: 'stock', args: {} }), value);
    }
  }
});
