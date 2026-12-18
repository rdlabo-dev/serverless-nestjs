import { defineTerminalTool } from '../dist/tools/terminal.js';
import { bindOperation } from '../dist/tools/define.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeGrant, ToolKind } from '@agent-inside/core';
import { createAgent } from './runtime-fixture.mjs';
import { tool } from '@agent-inside/core';
import { createToolCatalog } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { defineAction } from '../dist/tools/terminal.js';
import { localProvider as provider, skuProvider } from '../../../../examples/typescript/support/local-provider.mjs';
import { z } from 'zod';

const principal = { userId: 'alice', tenantId: 'org', scopeId: 'A' };
const { stock } = createToolCatalog({
  stock: {
    tool: tool({
      enabled: ctx => ctx.canRead && ctx.canSeeCost,
      kind: ToolKind.Read,
      description: 'stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }, { context }) => ({ sku, count: context.count }),
    }),
  },
});
const tools = { stock };
const policy = {
  context: { count: 92, canRead: true, canSeeCost: true },
};

test('enabled requires all business conditions before an operation runs', async () => {
  const [operation] = bindTools(tools);
  const args = { sku: 'red' };
  await assert.rejects(operation.execute(args, { context: { canRead: false, canSeeCost: true } }), /disabled/);
  await assert.rejects(operation.execute(args, { context: { canRead: true, canSeeCost: false } }), /disabled/);
  assert.equal((await operation.execute(args, policy)).count, 92);
});

test('trusted scope, membership version and enabled tools partition history', async () => {
  const agent = createAgent({ provider, tools });
  const scope = ['org', 'alice', 'A', 'membership-1'];
  const first = await agent.run('red', { scope, context: policy.context });
  assert.match(first.text, /92/);
  for (const index of scope.keys()) {
    const changed = scope.with(index, 'other');
    const turn = await agent.run('red', { scope: changed, threadId: first.threadId, context: policy.context });
    assert.equal(turn.errorCode, 'thread_not_found');
    assert.equal(turn.usage.totalTokens, 0);
  }
  const thread = agent.resumeThread(first.threadId, { scope });
  assert.equal((await thread.run('red', { context: async () => null })).errorCode, 'forbidden');
  assert.equal(
    (await thread.runStreamed('red', { context: { ...policy.context, canSeeCost: false } }).result).errorCode,
    'thread_not_found',
  );
});

test('authorize after acquiring the thread lock and refresh services for each turn', async () => {
  let count = 4;
  let locked = false;
  const rows = new Map();
  const context = async () => {
    assert.ok(locked);
    return { ...policy.context, count };
  };
  const agent = createAgent({
    provider,
    tools,
    storage: {
      conversations: {
        async withLock(key, work) {
          locked = true;
          count++;
          try {
            return await work();
          } finally {
            locked = false;
          }
        },
        async load(key) {
          return rows.get(key);
        },
        async save(key, state) {
          rows.set(key, state);
        },
      },
    },
  });
  const scope = ['alice', 'A'];
  const thread = agent.startThread({ scope });
  scope[1] = 'B';
  const [first, second] = await Promise.all([thread.run('red', { context }), thread.run('red', { context })]);
  assert.match(first.text, /5 bottles/);
  assert.match(second.text, /6 bottles/);
  assert.equal(rows.size, 1);
});

test('custom identity defaults billing to the owner and keeps unrelated owners separate', async () => {
  const agent = createAgent({ provider, tools });
  const run = user => agent.run('red', { scope: [user], context: policy.context, budget: { limitTokens: 999 } });
  const first = await run('alice');
  assert.match(first.text, /92/);
  assert.ok(first.usage.totalTokens > 0);
  assert.equal((await run('alice')).budget.usedTokens, first.usage.totalTokens * 2);
  assert.equal((await run('bob')).budget.usedTokens, first.usage.totalTokens);
});

test('rejoining with the same local access version isolates history without resetting spending', async () => {
  let membership = 'first';
  const agent = createAgent({ provider, tools });
  const settings = () => ({
    scope: ['alice', membership],
    context: policy.context,
    budget: { accountId: 'alice', limitTokens: 999 },
  });
  const first = await agent.run('red', settings());
  assert.match(first.text, /92/);
  membership = 'second';
  const stale = await agent.run('red', { ...settings(), threadId: first.threadId });
  assert.equal(stale.errorCode, 'thread_not_found');
  assert.equal(stale.usage.totalTokens, 0);
  const next = await agent.run('red', settings());
  assert.match(next.text, /92/);
  assert.equal(next.budget.usedTokens, first.usage.totalTokens + next.usage.totalTokens);
});

test('changing scope or access version does not renew a budget', async () => {
  let accessVersion = '1';
  const agent = createAgent({
    provider,
    tools,
  });
  const run = (scopeId, accountId) =>
    agent.run('red', {
      scope: ['alice', scopeId, accessVersion],
      context: policy.context,
      budget: { accountId: accountId ?? 'alice', limitTokens: 999 },
    });
  const one = await run('A');
  accessVersion = '2';
  const two = await run('B');
  assert.equal(two.budget.usedTokens, one.usage.totalTokens + two.usage.totalTokens);
  const named = await run('B', 'org');
  assert.equal(named.budget.usedTokens, named.usage.totalTokens);
});

test('low-level builders never discard permission declarations', () => {
  const restricted = {
    name: 'stock',
    description: 'Stock',
    permissions: ['inventory.read'],
    inputSchema: z.object({}),
    execute: () => 5,
  };
  assert.throws(() => bindOperation({ ...restricted, kind: ToolKind.Read }), /enabled/);
  assert.throws(() => defineTerminalTool(restricted), /enabled/);
  const action = { ...restricted, approval: 'not_required' };
  assert.throws(() => defineAction('stock', 'Stock', restricted.inputSchema, action), /enabled/);
});

test('reject misplaced auth, including inherited configuration', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const auth = {};
  {
    const create = createStructuredAgent;
    for (const access of [{ auth }, { principal }, { scope: ['private'] }, { allowedTools: [] }, { permissions: [] }]) {
      const config = { ...access };
      assert.throws(() => create(config), /Unsupported access/);
      assert.throws(() => create(Object.create(config)), /Unsupported access/);
    }
  }
  const agent = createAgent({ provider });
  const misplaced = { scope: ['tenant'], auth };
  assert.throws(() => agent.startThread(misplaced), /auth/);
  await assert.rejects(agent.run('red', misplaced), /auth/);
  await assert.rejects(agent.startThread().runStreamed('red', { auth }).result, /auth/);
});

test('delivery options cannot silently supply access to structured requests', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');

  const request = new Request('https://example.test', { method: 'POST', body: '{}' });
  const models = { routine: 's', reasoning: 'm', advanced: 'l' };
  assert.throws(() => createStructuredAgent({ provider: { models } }), /jev and transport/);
  const structured = createStructuredAgent({
    provider: { models, jev: assert.fail, transport: assert.fail },
  });
  const access = { message: 'red', auth: {}, allowedTools: [] };
  for (const delivery of [access, Object.create(access), Object.defineProperty({}, 'auth', { value: {} })]) {
    assert.throws(() => structured.handle(request, delivery), /Unsupported access/);
  }
});

test('structured plans reject unsupported ceilings before inference', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  let calls = 0;
  const provider = {
    models: { routine: 'a', reasoning: 'b', advanced: 'c' },
    jev() {
      calls++;
    },
    transport() {
      calls++;
    },
  };

  for (const ceiling of [
    { limits: { maxTokens: 0 } },
    { budget: { limitTokens: 100, maxTokens: 0 } },
    { maxTokens: 0 },
  ]) {
    const plan = { provider, tools: [], ...ceiling };
    assert.throws(() => createStructuredAgent(plan), /limit/i);
  }
  assert.equal(calls, 0);
});

test('structured threads and HTTP delivery cannot silently drop ceilings', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');

  const provider = {
    models: { routine: 'a', reasoning: 'b', advanced: 'c' },
    jev: assert.fail,
    transport: assert.fail,
  };
  const agent = createStructuredAgent({ provider });
  const thread = agent.startThread();
  assert.throws(() => agent.run('red', { signal: {} }), /AbortSignal/);
  for (const bad of [{ limits: { maxTokens: 0 } }, { maxTurnTokens: 0 }, { budget: { limitTokens: 0 } }]) {
    assert.throws(() => agent.run('red', bad), /limit|budget/);
    assert.throws(() => agent.thread({ scope: ['x'], ...bad }), /limit|budget/i);
    assert.throws(() => thread.run('red', bad), /limit|budget/i);
    assert.throws(() => thread.runStreamed('red', bad), /limit|budget/i);
    assert.throws(() => agent.handle(new Request('https://example.test'), bad), /limit|budget/i);
  }
});

test('structured definitions reject unsupported paging on registration', () => {
  const options = {
    name: 'stock',
    description: 'Stock',
    inputSchema: z.object({}),
    paginate: true,
    execute: () => 1,
  };
  for (const register of [bindOperation, defineTerminalTool]) assert.throws(() => register(options), /pagination/);
});

test('spreading a protected operation into a new definition cannot strip permissions', () => {
  const read = { kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: () => 12 };
  const guarded = tool({ ...read, enabled: false });
  assert.throws(() => tool({ ...guarded, ...read }), TypeError);
});

for (const when of ['generation', 'approval', 'resume']) {
  test('a revoked grant during ' + when + ' stops a pending write', async () => {
    const { actionSdk, lockedStore } = await import('./action-fixture.mjs');
    let granted = true,
      writes = 0,
      approvals = 0;
    const provider = actionSdk([]);
    const generate = provider.models.routine.doGenerate.bind(provider.models.routine);
    provider.models.routine.doGenerate = async request => {
      if (when === 'generation') granted = false;
      return generate(request);
    };
    const context = async () => ({ granted });
    const reserve = tool({
      enabled: ctx => ctx.granted,
      kind: 'action',
      description: 'Reserve',
      inputSchema: z.object({ sku: z.string() }),
      approval: when === 'resume' ? 'required' : 'not_required',
      preview() {
        approvals++;
        if (when === 'approval' || approvals === 2) granted = false;
        return { summary: 'Reserve red', revision: '1', changes: {} };
      },
      execute() {
        writes++;
        return 'written';
      },
    });
    const agent = createAgent({
      provider,
      tools: { reserve },
      storage: { conversations: lockedStore() },
      execution: { version: '1', interrupts: true, checkpoints: true },
    });
    const thread = agent.startThread({ scope: ['alice'] });
    const first = await thread.run('Reserve red', { context });
    const result =
      when === 'resume'
        ? await thread.resume({ interruptId: first.interrupt.interruptId, approved: true }, { context })
        : first;
    assert.equal(writes, 0);
    assert.equal(approvals, { generation: 0, approval: 1, resume: 2 }[when]);
    assert.equal(result.errorCode, 'forbidden');
  });
}

test('a Workers read cannot use the membership that offered it after revocation', async () => {
  const { workersProvider } = await import('@agent-inside/core/cloudflare');
  let active = true,
    reads = 0;
  const context = async () => (active ? policy.context : null);
  const tools = createToolCatalog({
    stock: {
      tool: tool({
        enabled: true,
        kind: 'read',
        description: 'Stock',
        inputSchema: z.object({}),
        execute: () => ++reads,
      }),
    },
  });
  const provider = workersProvider(
    {
      async run(_, body) {
        if (body.questions) {
          const choice = choice => ({ type: 'choice', choice, confidence: 1 });
          const answers = body.questions.difficulty
            ? { difficulty: choice('routine'), read: choice('stock') }
            : { review: choice('accept') };
          return { result: { answers, usage: { input_tokens: 3, output_tokens: 1 } } };
        }
        assert.ok(body.tools.some(tool => tool.name === 'stock'));
        active = false;
        return {
          status: 'completed',
          output: [{ type: 'function_call', name: 'stock', arguments: '{}' }],
          usage: { total_tokens: 5 },
        };
      },
    },
    'offline',
  );
  const result = await createAgent({ provider, tools }).run('Stock?', { scope: ['alice'], context });
  assert.equal(active, false);
  assert.equal(reads, 0);
  assert.equal(result.errorCode, 'forbidden');
});

test('a grant revoked during async input validation stops the underlying read', async () => {
  let granted = true,
    reads = 0;
  const context = async () => (granted ? policy.context : null);
  const stock = tool({
    enabled: true,
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({
      sku: z.string().refine(async () => {
        granted = false;
        return true;
      }),
    }),
    execute: () => ++reads,
  });
  const result = await createAgent({ provider, tools: { stock } }).run('red', { scope: ['alice'], context });
  assert.equal(granted, false);
  assert.equal(reads, 0);
  assert.equal(result.errorCode, 'forbidden');
});

for (const stage of ['preview', 'review', 'no reviewer'])
  test('revocation prevents further disclosure at ' + stage, async () => {
    const { actionSdk, lockedStore } = await import('./action-fixture.mjs');
    let active = true;
    const seen = [];
    const agent = createAgent({
      provider: actionSdk([]),

      tools: createToolCatalog({
        reserve: {
          tool: tool({
            enabled: true,
            kind: 'action',
            description: 'Reserve',
            inputSchema: z.object({ sku: z.string() }),
            approval: 'required',
            preview() {
              if (stage !== 'review') active = false;
              return { revision: '1', summary: 'Private', changes: {} };
            },
            execute() {
              seen.push('execute');
            },
          }),
        },
      }),
      storage: { conversations: lockedStore() },
      execution: {
        interrupts: true,
        version: '1',
        ...(stage !== 'no reviewer' && {
          async reviewPreview(display) {
            if (active) active = false;
            else seen.push(display);
            return 'continue';
          },
        }),
      },
    });
    const result = await agent
      .startThread({ scope: ['alice'] })
      .run('Reserve red', { context: async () => (active ? policy.context : null) });
    assert.equal(active, false);
    assert.deepEqual(seen, []);
    assert.equal(result.errorCode, 'forbidden');
  });

test('AI SDK shares one forecast policy across actions and excludes ungranted writes', async () => {
  const seen = [];
  function change(description) {
    return tool({
      enabled: ctx => ctx.write,
      kind: 'action',
      approval: 'not_required',
      description,
      inputSchema: z.object({ sku: z.string() }),
      preview({ sku }) {
        seen.push(description);
        return { revision: 'private', summary: sku, changes: { count: { after: 2 } } };
      },
      execute: assert.fail,
    });
  }
  const policy = { preview: { enabled: true } };
  const tools = createToolCatalog({
    reserve: { ...policy, tool: change('Reserve') },
    release: { ...policy, tool: change('Release') },
  });
  let write = false;
  const context = () => ({ write });
  const provider = skuProvider('preview_release', value => JSON.stringify(value));
  provider.jev = skuProvider('other', String).jev;
  const { lockedStore } = await import('./action-fixture.mjs');
  const agent = createAgent({
    provider,
    tools,
    storage: { conversations: lockedStore() },
    execution: { interrupts: true, requireApproval: true, version: '1' },
  });
  const result = await agent.run('red', { scope: ['alice'], context });
  assert.deepEqual(seen, ['Release']);
  assert.match(result.text, /red/);
  assert.doesNotMatch(result.text, /private/);
  const calls = provider.models.routine.doGenerateCalls;
  assert.deepEqual(calls[0].tools.map(t => t.name).sort(), ['preview_release', 'preview_reserve']);
  assert.ok(calls[0].tools.every(t => !t.description.includes('directly')));
  write = true;
  const next = calls.length;
  await agent.run('red', { scope: ['alice'], context });
  assert.match(calls[next].tools.find(t => t.name === 'release').description, /required confirmation/);
  assert.match(calls[next].tools.find(t => t.name === 'preview_release').description, /call release directly/);
});

test('authenticated chat uses fresh availability before executing a selected read', async () => {
  let calls = 0;
  let checks = 0;
  const scoped = createToolCatalog({
    stock: {
      tool: tool({
        kind: 'read',
        description: 'stock',
        inputSchema: z.object({ sku: z.string() }),
        enabled: ({ open }) => open,
        execute: () => ++calls,
      }),
    },
  });
  const context = async () => ({ open: ++checks === 1 });
  const agent = createAgent({ provider, tools: scoped });
  assert.equal((await agent.run('red', { scope: ['alice'], context })).errorCode, 'forbidden');
  assert.equal(calls, 0);
});

test('standalone tools reject disabled or asynchronous predicates before dispatch', async () => {
  let calls = 0;
  for (const enabled of [
    false,
    () => false,
    () => null,
    async () => true,
    () => {
      throw new Error('unavailable');
    },
  ]) {
    const [op] = bindTools({
      read: tool({
        kind: 'read',
        description: 'stock',
        inputSchema: z.object({}),
        enabled,
        execute: () => ++calls,
      }),
    });
    await assert.rejects(op.execute({}, { context: {} }), /disabled|synchronous boolean|unavailable/);
  }
  assert.equal(calls, 0);
});

test('nested grant checks cannot change the outer permission snapshot', () => {
  const grant = scopeGrant({
    current: ['inventory.read'],
    scopes: ['inventory.read'],
    get requested() {
      scopeGrant({ current: [], scopes: [] });
      return ['inventory.read'];
    },
  });
  assert.deepEqual(grant.scopes, ['inventory.read']);
  assert.equal(grant.allowsRequested, true);
});

test('reject misplaced auth and misspelled tool policies', () => {
  const read = { kind: ToolKind.Read, description: 'Check', execute: () => 42 };
  assert.throws(() => tool({ ...read, enable: () => false }), /enabled/);
  assert.throws(() => createAgent({ provider, tools: { check: tool(read) }, auth: {} }), /auth/);
});
