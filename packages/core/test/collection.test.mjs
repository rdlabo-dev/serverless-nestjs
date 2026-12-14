import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { guardReads, tool, definePermissions, approvedAction, createToolCatalog, bindTools } from '@agent-inside/core/tools';

test('shared definitions isolate concurrent credentials and authorize again after approval', async () => {
  let registered = 0;
  const writes = [];
  const catalog = createToolCatalog({
    register: [
      (add) => {
        registered++;
        add({
          name: 'reserve',
          description: 'Reserve',
          kind: 'action',
          permission: 'write',
          inputSchema: z.strictObject({ count: z.int().positive() }),
          async execute({ count }, ctx, key) {
            writes.push([ctx.user, count, key]);
            return { private: true };
          },
        });
      },
    ],
    visible: (_, ctx) => ctx.visible,
    async authorize(_, input, ctx) {
      assert.equal(ctx.canWrite, true);
    },
  });
  const [op] = bindTools(catalog.tools);
  const run = (user, count, more = {}) => {
    const ctx = { user, visible: true, canWrite: true, ...more };
    return op.execute(
      { count },
      catalog.access(ctx, async () => {
        await Promise.resolve();
        if (ctx.demote) ctx.canWrite = false;
        return ctx.user + '-receipt';
      }),
    );
  };
  const readOnly = catalog.access({ visible: true });
  assert.deepEqual(readOnly.allowedTools, []);
  await assert.rejects(op.execute({ count: 1 }, readOnly));
  assert.deepEqual(catalog.access({ visible: false }, async () => undefined).allowedTools, []);
  assert.deepEqual(catalog.access({ visible: true }, async () => undefined).allowedTools, ['reserve']);
  await assert.rejects(run('hidden', 1, { visible: false }));
  await assert.rejects(run('stale', 1, { demote: true }));
  assert.equal(await run('invalid', -1), undefined);
  assert.deepEqual(await Promise.all([run('A', 1), run('B', 2)]), [
    { status: 'completed' },
    { status: 'completed' },
  ]);
  assert.equal(registered, 1);
  assert.deepEqual(writes.sort(), [
    ['A', 1, 'A-receipt'],
    ['B', 2, 'B-receipt'],
  ]);
});

test('receipts are single-use and cannot cross invocations or altered inputs', async () => {
  const first = { user: 'A' };
  const second = { user: 'B' };
  const writes = [];
  const action = approvedAction(
    async (_, request) => request.user,
    async (input, key) => writes.push([input, key]),
  );
  const input = { qty: 1 };
  assert.equal(await action.approve(input, first), true);
  await assert.rejects(action.execute(input, second));
  await assert.rejects(action.execute({ qty: 2 }, first));
  await assert.rejects(action.execute(input, first));
  await Promise.all([action.approve(input, first), action.approve(input, second)]);
  await action.execute(input, second);
  await assert.rejects(action.execute(input, second));
  await action.execute(input, first);
  assert.deepEqual(writes, [
    [input, 'B'],
    [input, 'A'],
  ]);
});

test('target checks precede approval and cannot reuse stale data after consumption', async () => {
  const actions = [];
  const catalog = createToolCatalog({
    register: [
      (add) =>
        add({
          name: 'move',
          kind: 'action',
          description: 'Transfer',
          permission: 'move',
          inputSchema: z.object({}),
          async prepare(_, ctx) {
            actions.push('check');
            if (!ctx.valid) throw new Error('Target unavailable');
            const version = ctx.version;
            return async (key) => actions.push(['write', key, version]);
          },
        }),
    ],
    visible: () => true,
    authorize: async () => {},
  });
  const [op] = bindTools(catalog.tools);
  const run = (valid, revoke = false) => {
    const ctx = { valid, version: 1 };
    return op.execute(
      {},
      catalog.access(ctx, async () => {
        actions.push('approve');
        ctx.version++;
        if (revoke) ctx.valid = false;
        return 'key';
      }),
    );
  };
  await assert.rejects(run(false), /Target/);
  assert.deepEqual(actions.splice(0), ['check']);
  await assert.rejects(run(true, true), /Target/);
  assert.deepEqual(actions.splice(0), ['check', 'approve', 'check']);
  await run(true);
  assert.deepEqual(actions, ['check', 'approve', 'check', ['write', 'key', 2]]);
});

test('host reads share validation, scope and live authorization with protocol calls', async () => {
  const events = [];
  const read = {
    kind: 'read',
    name: 'stock',
    permission: 'see',
    description: 'Stock',
    inputSchema: z.strictObject({ sku: z.string().trim().min(1) }),
    async execute(input, ctx) {
      events.push('execute');
      return ctx.id + input.sku;
    },
  };
  const catalog = createToolCatalog({
    register: [(add) => add(read)],
    visible: (_, ctx) => ctx.visible,
    scope: async (_, run) => {
      events.push('scope');
      return run();
    },
    authorize: async (_, input, ctx) => {
      events.push(input.sku);
      if (!ctx.allowed) throw Error('denied');
    },
  });
  const ctx = { visible: true, allowed: true, id: 'A' };
  const input = { sku: ' red ' };
  assert.equal(await catalog.read(read, input, ctx), 'Ared');
  const [operation] = bindTools(catalog.tools);
  assert.equal(await operation.execute(input, catalog.access(ctx)), 'Ared');
  assert.deepEqual(events, ['scope', 'red', 'execute', 'scope', 'red', 'execute']);
  await assert.rejects(catalog.read({ ...read }, input, ctx), /registered/);
  await assert.rejects(catalog.read(read, { sku: '' }, ctx), /arguments/);
  await assert.rejects(catalog.read(read, input, ctx, AbortSignal.abort()));
  await assert.rejects(catalog.read(read, input, { ...ctx, visible: false }), /permitted/);
  await assert.rejects(catalog.read(read, input, { ...ctx, allowed: false }), /denied/);
  assert.equal(events.filter((e) => e === 'execute').length, 2);
});

test('catalog chat binds history to the tenant, user and membership before loading it', async () => {
  const { createAgent } = await import('@agent-inside/core');
  const { localProvider } = await import('../../../examples/support/local-provider.mjs');
  const catalog = createToolCatalog({
    register: [
      (add) =>
        add({
          name: 'stock',
          kind: 'read',
          permission: 'stock',
          description: 'Stock',
          inputSchema: z.object({ sku: z.string() }),
          execute: async ({ sku }) => ({ sku, count: 12 }),
        }),
    ],
    visible: () => true,
    authorize: async () => {},
  });
  const agent = createAgent({
    provider: localProvider,
    tools: { ...catalog.tools },
  });
  const access = catalog.access({});
  await assert.rejects(agent.run('red', access), /scope/);
  assert.throws(() => agent.startThread(), /scope/);
  const scope = ['shop', 'alice', '1'];
  const { threadId } = await agent.run('red', { ...access, scope });
  assert.throws(() => agent.resumeThread(threadId), /scope/);
  for (const other of [
    ['shop', 'bob', '1'],
    ['other', 'alice', '1'],
    ['shop', 'alice', '2'],
  ]) {
    const turn = await agent.runStreamed('blue', {
      ...access,
      threadId,
      scope: other,
    }).result;
    assert.equal(turn.errorCode, 'thread_not_found');
    assert.equal(turn.usage.calls.length, 0);
  }
  assert.equal((await agent.resumeThread(threadId, { scope }).run('blue', access)).finishReason, 'completed');
});

test('a catalog still requires an owner when all registrations are disabled', async () => {
  const { createAgent } = await import('@agent-inside/core');
  const { localProvider } = await import('../../../examples/support/local-provider.mjs');
  const empty = createToolCatalog({
    register: [],
    visible: () => true,
    authorize: async () => {},
  });
  const agent = createAgent({
    provider: localProvider,
    tools: { ...empty.tools },
  });
  assert.throws(() => agent.startThread(), /scope/);
});

test('paged reads authorize each request and trusted composition keeps the original value', async () => {
  let allowed = true;
  let value = { rows: ['文'.repeat(360000)] };
  const read = {
    name: 'report', permission: 'read', kind: 'read', paginate: true, description: 'Read report',
    inputSchema: z.strictObject({ id: z.number().int() }),
    async execute(input) { assert.deepEqual(input, { id: 1 }); return value; },
  };
  const options = {
    register: [add => add(read)], visible: () => true,
    async authorize(_, input) {
      assert.deepEqual(input, { id: 1 });
      if (!allowed) throw new Error('Denied');
    },
  };
  const catalog = createToolCatalog(options);
  const [operation] = bindTools(catalog.tools);
  const fetch = cursor => operation.execute({ id: 1, cursor }, catalog.access({}));
  assert.deepEqual(await catalog.read(read, { id: 1 }, {}), value);
  const first = await fetch(null);
  assert.ok(first.nextCursor);
  allowed = false;
  await assert.rejects(fetch(first.nextCursor), /Denied/);
  allowed = true;
  let page = first, text = first.text;
  while (page.nextCursor) {
    page = await fetch(page.nextCursor);
    text += page.text;
    assert.ok(text.length <= JSON.stringify(value).length);
  }
  assert.deepEqual(JSON.parse(text), value);
  value = { rows: ['updated'] };
  assert.deepEqual(await fetch(null), value);
  assert.deepEqual(await fetch(first.nextCursor), { text: JSON.stringify(value), nextCursor: null, restarted: true });
  assert.throws(() => createToolCatalog({ ...options, register: [add => add({
    ...read, inputSchema: read.inputSchema.extend({ cursor: z.string() }),
  })] }), /native cursor/);
  const atLeastOne = z.strictObject({ title: z.string().optional() }).refine(v => Object.values(v).some(Boolean));
  for (const inputSchema of [atLeastOne, z.looseObject({})]) {
    assert.throws(() => createToolCatalog({ ...options, register: [add => add({
      ...read, inputSchema,
    })] }), /explicit paging/);
  }
});

test('guard fields cannot satisfy a business predicate or enter a catchall', async () => {
  const guard = { fields: { venue: z.string() }, check() {} };
  const stock = inputSchema => tool({ kind: 'read', inputSchema, description: 'Search', execute: args => args });
  const schema = z.strictObject({ query: z.string().optional() }).refine(v => Object.values(v).some(Boolean));
  for (const shape of [schema, z.looseObject({}), z.object({}).catchall(z.string())]) {
    assert.throws(() => guardReads(guard, { search: stock(shape) }), /explicit guard fields/);
  }
  const [read] = bindTools(guardReads({ ...guard, fields: {} }, { search: stock(schema) }));
  assert.equal(await read.execute({}, { context: {} }), undefined);
});

test('permissioned portable reads page after validation and recheck access', async () => {
  const permissions = definePermissions({ Read: 'read' });
  const received = [];
  let transforms = 0;
  const stock = permissions.tool({
    kind: 'read', paginate: true, permissions: ['read'], description: 'Stock',
    inputSchema: z.strictObject({ sku: z.string().transform(s => { transforms++; return s.trim(); }) }),
    execute(input) { received.push(input); return { data: 'x'.repeat(10000) }; },
  });
  const [read] = bindTools(guardReads({ fields: { shop: z.string() }, check() {} }, { stock }));
  const input = { sku: ' red ', shop: 'a' };
  const access = { context: {}, permissions: ['read'] };
  const first = await read.execute(input, access);
  assert.ok(first.nextCursor);
  const next = { ...input, cursor: first.nextCursor };
  await assert.rejects(read.execute(next, { context: {}, permissions: [] }), /permission/);
  assert.equal((await read.execute(next, access)).nextCursor, null);
  assert.deepEqual(received, [{ sku: 'red' }, { sku: 'red' }]);
  assert.equal(transforms, 2);
  for (const kind of ['action', 'proposal']) assert.throws(() => tool({ kind, paginate: true }), /Only reads/);
});

test('paging preserves rejection of incompatible policies on both registration paths', () => {
  const permissions = definePermissions({ Read: 'read' });
  for (const register of [tool, opts => permissions.tool({ ...opts, permissions: ['read'] })]) {
    const read = { kind: 'read', paginate: true, description: 'Stock', inputSchema: z.object({}) };
    assert.throws(() => register(read), /execute/);
    for (const key of ['approve', 'needsApproval', 'constraints', 'reconcile', 'toModelOutput']) {
      assert.throws(() => bindTools({ stock: register({ ...read, execute: () => 1, [key]: () => false }) }));
    }
  }
});

test('paging and guards preserve literal-only calendar schemas', async () => {
  const read = { kind: 'read', description: 'Schedule', execute: input => input,
    inputSchema: z.strictObject({ date: z.iso.date() }).meta({ relative: false }) };
  const guarded = guardReads({ fields: { shop: z.string() }, check() {} }, { schedule: tool(read) });
  for (const tools of [guarded, { schedule: tool({ ...read, paginate: true }) }]) {
    const [bound] = bindTools(tools);
    const input = tools === guarded ? { shop: 'a' } : {};
    assert.equal(await bound.execute({ ...input, date: 'today' }, { context: {} }), undefined);
    assert.deepEqual(await bound.execute({ ...input, date: '2026-12-14' }, { context: {} }), { date: '2026-12-14' });
  }
});
