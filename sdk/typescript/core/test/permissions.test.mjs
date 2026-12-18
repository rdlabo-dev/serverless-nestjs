import { defineTerminalTool } from '../dist/tools/terminal.js';
import { bindOperation } from '../dist/tools/define.js';
import { createAgent as createScreen } from '@agent-inside/core';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '@agent-inside/auth';
import { scopeGrant, ToolKind } from '@agent-inside/core';
import { createAgent } from './runtime-fixture.mjs';
import { tool } from '@agent-inside/core';
import { definePermissions, createToolCatalog } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { defineAction } from '../dist/tools/terminal.js';
import { localProvider as provider, skuProvider } from '../../../../examples/typescript/support/local-provider.mjs';
import { z } from 'zod';

const principal = { userId: 'alice', tenantId: 'org', scopeId: 'A' };
const { stock } = createToolCatalog({
  stock: {
    permissions: ['inventory.read', 'cost.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }, { context }) => ({ sku, count: context.count }),
    }),
  },
});
const tools = { stock };
const policy = {
  permissions: ['inventory.read', 'cost.read'],
  context: { count: 92 },
  accessVersion: 'membership-1',
};

test('permission declarations require every grant before an operation runs', async () => {
  const [operation] = bindTools(tools);
  const args = { sku: 'red' };
  await assert.rejects(operation.execute(args, { context: policy.context }), /permission/i);
  await assert.rejects(operation.execute(args, { ...policy, permissions: ['inventory.read'] }), /permission/i);
  assert.equal((await operation.execute(args, policy)).count, 92);
  assert.throws(() => createAgent({ provider, tools }), /auth/);
});

test('principal, membership version and effective grants isolate even previously shared history', async () => {
  let access = policy;
  const seen = [];
  const auth = createAuth({
    async authorize(p) {
      seen.push(p);
      return access;
    },
  });
  const agent = createAgent({ provider, tools, auth });
  const first = await agent.run('red', { principal });
  assert.match(first.text, /92/);
  const threadId = first.threadId;
  for (const changed of [{ userId: 'bob' }, { tenantId: 'other' }, { scopeId: 'B' }]) {
    const turn = await agent.run('red', { principal: { ...principal, ...changed }, threadId });
    assert.equal(turn.errorCode, 'thread_not_found');
    assert.equal(turn.usage.totalTokens, 0);
  }
  const thread = agent.resumeThread(threadId, { principal });
  access = null;
  assert.equal((await thread.run('red')).errorCode, 'forbidden');
  access = { ...policy, permissions: ['inventory.read'] };
  assert.equal((await thread.runStreamed('red').result).errorCode, 'thread_not_found');
  access = { ...policy, accessVersion: 'membership-2' };
  assert.equal((await agent.runStreamed('red', { principal, threadId }).result).errorCode, 'thread_not_found');
  assert.equal(seen.length, 8); // Seven turns and one live read.
  await assert.rejects(agent.run('red'), TypeError);
  for (const override of [
    { context: {} },
    { allowedTools: ['stock'] },
    { scope: ['other'] },
    { permissions: ['cost.read'] },
  ])
    await assert.rejects(agent.run('red', { principal, ...override }), TypeError);
});

test('authorize after acquiring the thread lock and refresh services for each turn', async () => {
  let count = 4;
  let locked = false;
  const rows = new Map();
  const auth = createAuth({
    async authorize(p) {
      assert.ok(locked);
      assert.equal(p.scopeId, 'A');
      return { ...policy, context: { count } };
    },
  });
  const agent = createAgent({
    provider,
    tools,
    auth,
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
  const owner = { ...principal };
  const thread = agent.startThread({ principal: owner });
  owner.scopeId = 'B';
  const [first, second] = await Promise.all([thread.run('red'), thread.run('red')]);
  assert.match(first.text, /5 bottles/);
  assert.match(second.text, /6 bottles/);
  assert.equal(rows.size, 1);
});

test('custom identity defaults billing to the owner and keeps unrelated owners separate', async () => {
  const auth = {
    session: user => ({
      scope: [user],
      ...(user === 'bob' && { billingScope: undefined }),
      authorize: async () => ({ ...policy, credentialVersion: '1' }),
    }),
  };
  const agent = createAgent({ provider, tools, auth });
  const run = principal => agent.run('red', { principal, budget: { limitTokens: 999 } });
  const first = await run('alice');
  assert.match(first.text, /92/);
  assert.ok(first.usage.totalTokens > 0);
  assert.equal((await run('alice')).budget.usedTokens, first.usage.totalTokens * 2);
  assert.equal((await run('bob')).budget.usedTokens, first.usage.totalTokens);
});

test('only Auth resolves a missing credential version before handing access to Core', async () => {
  const auth = createAuth({ authorize: async () => policy });
  const session = auth.session(principal);
  assert.equal((await session.authorize()).credentialVersion, policy.accessVersion);
  const custom = { session: () => ({ ...session, authorize: async () => policy }) };
  const turn = await createAgent({ provider, tools, auth: custom }).run('red', { principal });
  assert.equal(turn.errorCode, 'internal_error');
  assert.equal(turn.usage.totalTokens, 0);
});

test('rejoining with the same local access version isolates history without resetting spending', async () => {
  let membership = 'first';
  const auth = createAuth({
    authorize: async () => ({ ...policy, accessVersion: '1', credentialVersion: membership }),
  });
  const agent = createAgent({ provider, tools, auth });
  const budget = { limitTokens: 999 };
  const first = await agent.run('red', { principal, budget });
  assert.match(first.text, /92/);
  const thread = agent.resumeThread(first.threadId, { principal });
  membership = 'second';
  const stale = await thread.run('red', { budget });
  assert.equal(stale.errorCode, 'thread_not_found');
  assert.equal(stale.usage.totalTokens, 0);
  const next = await agent.run('red', { principal, budget });
  assert.match(next.text, /92/);
  assert.equal(next.budget.usedTokens, first.usage.totalTokens + next.usage.totalTokens);
});

test('changing scope or access version does not renew a budget', async () => {
  let accessVersion = '1';
  const agent = createAgent({
    provider,
    tools,
    auth: createAuth({ authorize: async () => ({ ...policy, accessVersion }) }),
  });
  const run = (scopeId, accountId) =>
    agent.run('red', { principal: { ...principal, scopeId }, budget: { accountId, limitTokens: 999 } });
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
  assert.throws(() => bindOperation({ ...restricted, kind: ToolKind.Read }), /permissions/);
  assert.throws(() => defineTerminalTool(restricted), /permissions/);
  const action = { ...restricted, approval: 'not_required' };
  assert.throws(() => defineAction('stock', 'Stock', restricted.inputSchema, action), /permissions/);
});

test('permission catalogs check registration and preserve the runtime grant intersection', async () => {
  const permissions = { Stock: 'inventory.read', Cost: 'cost.read' };
  const auth = definePermissions(permissions);
  const read = { kind: ToolKind.Read, description: 'Stock', inputSchema: z.object({}), execute: () => 12 };
  assert.throws(() => tool({ ...read, permissions: ['inventory.read'] }), /createToolCatalog/);
  permissions.Stock = 'unknown';
  for (const names of [undefined, [], ['inventory.raed'], ['inventory.read', 'unknown']]) {
    assert.throws(
      () => bindTools(createToolCatalog({ stock: { tool: tool(read), permissions: names } }), { auth }),
      TypeError,
    );
  }
  const catalog = createToolCatalog({
    stock: { tool: tool(read), permissions: ['inventory.read', 'cost.read'] },
  });
  const [operation] = bindTools(catalog, { auth });
  assert.equal(operation.permits(['inventory.read']), false);
  assert.equal(operation.permits(['cost.read', 'inventory.read']), true);
});

test('only createAgent accepts an auth policy, including inherited configuration', async () => {
  const { bindRequestHandler } = await import('../dist/request/handler.js');
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const auth = createAuth({ authorize: async () => null });
  for (const create of [
    createStructuredAgent,
    config =>
      createScreen({
        model: provider,
        tools: {},
        request: config,
      }),
    bindRequestHandler,
  ]) {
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

test('delivery options cannot silently supply access to structured or screen requests', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const { bindRequestHandler } = await import('../dist/request/handler.js');
  const request = new Request('https://example.test', { method: 'POST', body: '{}' });
  const screen = bindRequestHandler({
    schema: z.object({}),
    tools: () => assert.fail('unexpected preparation'),
  });
  const models = { routine: 's', reasoning: 'm', advanced: 'l' };
  assert.throws(() => createStructuredAgent({ provider: { models } }), /jev and transport/);
  const structured = createStructuredAgent({
    provider: { models, jev: assert.fail, transport: assert.fail },
  });
  const access = { message: 'red', auth: {}, allowedTools: [] };
  for (const delivery of [access, Object.create(access), Object.defineProperty({}, 'auth', { value: {} })]) {
    assert.throws(() => structured.handle(request, delivery), /Unsupported access/);
    assert.throws(() => screen.handle(request, delivery), /Unsupported access/);
  }
});

test('screen factories reject misplaced policies before preparing any reads', async () => {
  const { bindRequestHandler } = await import('../dist/request/handler.js');
  const input = { message: 'red' };
  const config = { provider: {}, schema: z.object({ message: z.string() }) };
  for (const access of [{ auth: {} }, { allowedTools: [] }, { principal }, { scope: ['tenant'] }]) {
    const screen = createScreen({
      model: config.provider,
      tools: {},
      request: {
        schema: config.schema,
        reply: message => ({ message }),
        prepare: () => Object.assign(Object.create(access), input, { context: {} }),
        presentation: () => assert.fail('unexpected tool registration'),
      },
    });
    await assert.rejects(screen.plan(input), /Unsupported access/);
    const handler = bindRequestHandler({ ...config, tools: () => ({ ...input, ...access, tools: [] }) });
    await assert.rejects(handler.plan(input), /Unsupported access/);
  }
});

test('structured plans and screen preparation reject unsupported ceilings before inference', async () => {
  const { bindRequestHandler } = await import('../dist/request/handler.js');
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
  const config = { provider, schema: z.object({ message: z.string() }) };
  const input = { message: 'red' };
  for (const ceiling of [
    { limits: { maxTokens: 0 } },
    { budget: { limitTokens: 100, maxTokens: 0 } },
    { maxTokens: 0 },
  ]) {
    const plan = { provider, tools: [], ...ceiling };
    assert.throws(() => createStructuredAgent(plan), /limit/i);
    assert.throws(
      () =>
        createScreen({
          model: config.provider,
          tools: {},
          request: { schema: config.schema, prepare() {}, ...ceiling },
        }),
      /limit/i,
    );
    const screen = createScreen({
      model: config.provider,
      tools: {},
      request: {
        schema: config.schema,
        reply: message => ({ message }),
        prepare: () => ({ ...input, context: {}, ...ceiling }),
      },
    });
    await assert.rejects(screen.plan(input), /limit/i);
    const handler = bindRequestHandler({ ...config, tools: () => ({ ...input, tools: [], ...ceiling }) });
    await assert.rejects(handler.plan(input), /limit/i);
  }
  assert.equal(calls, 0);
});

test('structured threads and HTTP delivery cannot silently drop ceilings', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const { bindRequestHandler } = await import('../dist/request/handler.js');
  const provider = {
    models: { routine: 'a', reasoning: 'b', advanced: 'c' },
    jev: assert.fail,
    transport: assert.fail,
  };
  const agent = createStructuredAgent({ provider });
  const screen = bindRequestHandler({ provider, schema: z.object({}), tools: assert.fail });
  const thread = agent.startThread();
  assert.throws(() => agent.run('red', { signal: {} }), /AbortSignal/);
  for (const bad of [{ limits: { maxTokens: 0 } }, { maxTurnTokens: 0 }, { budget: { limitTokens: 0 } }]) {
    assert.throws(() => bindRequestHandler({ provider, ...bad }), /limit|budget/i);
    assert.throws(() => agent.run('red', bad), /limit|budget/);
    assert.throws(() => agent.thread({ scope: ['x'], ...bad }), /limit|budget/i);
    assert.throws(() => thread.run('red', bad), /limit|budget/i);
    assert.throws(() => thread.runStreamed('red', bad), /limit|budget/i);
    for (const handler of [agent, screen])
      assert.throws(() => handler.handle(new Request('https://example.test'), bad), /limit|budget/i);
  }
});

test('a custom session owns the validity of a numeric principal', async () => {
  const seen = [];
  const auth = {
    session(value) {
      seen.push(value);
      return { scope: ['member'], billingScope: ['team'], authorize: async () => null };
    },
  };
  const agent = createAgent({ provider, tools: { stock }, auth });
  assert.equal((await agent.run('red', { principal: 0 })).errorCode, 'forbidden');
  for (const missing of [null, undefined]) await assert.rejects(agent.run('red', { principal: missing }), TypeError);
  assert.deepEqual(seen, [0]);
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
  const { guarded } = createToolCatalog({ guarded: { tool: tool({ ...read }), permissions: ['stock'] } });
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
    const auth = createAuth({
      authorize: async () => ({ ...policy, permissions: granted ? ['write'] : [] }),
    });
    const reserve = tool({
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
      auth,
      tools: createToolCatalog({ reserve: { tool: reserve, permissions: ['write'] } }),
      storage: { conversations: lockedStore() },
      execution: { version: '1', interrupts: true, checkpoints: true },
    });
    const thread = agent.startThread({ principal });
    const first = await thread.run('Reserve red');
    const result =
      when === 'resume' ? await thread.resume({ interruptId: first.interrupt.interruptId, approved: true }) : first;
    assert.equal(writes, 0);
    assert.equal(approvals, { generation: 0, approval: 1, resume: 2 }[when]);
    assert.equal(result.errorCode, 'forbidden');
  });
}

test('a Workers read cannot use the membership that offered it after revocation', async () => {
  const { workersProvider } = await import('@agent-inside/core/cloudflare');
  let active = true,
    reads = 0;
  const auth = createAuth({ authorize: async () => (active ? policy : null) });
  const tools = createToolCatalog({
    stock: {
      permissions: ['inventory.read', 'cost.read'],
      tool: tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: () => ++reads }),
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
  const result = await createAgent({ provider, tools, auth }).run('Stock?', { principal });
  assert.equal(active, false);
  assert.equal(reads, 0);
  assert.equal(result.errorCode, 'forbidden');
});

test('a grant revoked while checking a shared input guard stops the underlying read', async () => {
  const { guardReads } = await import('@agent-inside/core/tools');
  let granted = true,
    reads = 0;
  const auth = createAuth({ authorize: async () => (granted ? policy : null) });
  const guarded = guardReads(
    {
      fields: {},
      async check() {
        granted = false;
      },
    },
    createToolCatalog({
      stock: {
        permissions: ['inventory.read'],
        tool: tool({
          kind: 'read',
          description: 'Stock',
          inputSchema: z.object({ sku: z.string() }),
          execute: ({ sku }) => ({ sku, count: ++reads }),
        }),
      },
    }),
  );
  const result = await createAgent({ provider, auth, tools: guarded }).run('red', { principal });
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
      auth: createAuth({ authorize: async () => (active ? policy : null) }),
      tools: createToolCatalog({
        reserve: {
          permissions: ['inventory.read'],
          tool: tool({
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
    const result = await agent.startThread({ principal }).run('Reserve red');
    assert.equal(active, false);
    assert.deepEqual(seen, []);
    assert.equal(result.errorCode, 'forbidden');
  });

test('AI SDK shares one forecast policy across actions and excludes ungranted writes', async () => {
  const seen = [];
  function change(description) {
    return tool({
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
  const policy = { permissions: ['write'], preview: { permissions: ['view'] } };
  const tools = createToolCatalog({
    reserve: { ...policy, tool: change('Reserve') },
    release: { ...policy, tool: change('Release') },
  });
  const permissions = ['view'];
  const auth = createAuth({ authorize: async () => ({ permissions, context: {}, accessVersion: '1' }) });
  const provider = skuProvider('preview_release', value => JSON.stringify(value));
  provider.jev = skuProvider('other', String).jev;
  const { lockedStore } = await import('./action-fixture.mjs');
  const agent = createAgent({
    provider,
    tools,
    auth,
    storage: { conversations: lockedStore() },
    execution: { interrupts: true, requireApproval: true, version: '1' },
  });
  const result = await agent.run('red', { principal });
  assert.deepEqual(seen, ['Release']);
  assert.match(result.text, /red/);
  assert.doesNotMatch(result.text, /private/);
  const calls = provider.models.routine.doGenerateCalls;
  assert.deepEqual(calls[0].tools.map(t => t.name).sort(), ['preview_release', 'preview_reserve']);
  assert.ok(calls[0].tools.every(t => !t.description.includes('directly')));
  permissions.push('write');
  const next = calls.length;
  await agent.run('red', { principal });
  assert.match(calls[next].tools.find(t => t.name === 'release').description, /required confirmation/);
  assert.match(calls[next].tools.find(t => t.name === 'preview_release').description, /call release directly/);
});

test('authenticated chat uses fresh availability before executing a selected read', async () => {
  let calls = 0;
  let checks = 0;
  const scoped = createToolCatalog({
    stock: {
      permissions: ['inventory.read'],
      tool: tool({
        kind: 'read',
        description: 'stock',
        inputSchema: z.object({ sku: z.string() }),
        enabled: ({ open }) => open,
        execute: () => ++calls,
      }),
    },
  });
  const auth = createAuth({ authorize: async () => ({ ...policy, context: { open: ++checks === 1 } }) });
  const agent = createAgent({ provider, tools: scoped, auth });
  assert.equal((await agent.run('red', { principal })).errorCode, 'forbidden');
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
  assert.deepEqual(grant.permissions, ['inventory.read']);
  assert.equal(grant.allowsRequested, true);
});
