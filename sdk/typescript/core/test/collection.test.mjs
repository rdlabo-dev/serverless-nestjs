import { extendInput } from '../dist/tools/guard.js';
import { hasUndeclaredFields, toolSchema } from '../dist/tools/schema.js';
import { defineTerminalTool } from '../dist/tools/terminal.js';
import { bindOperation } from '../dist/tools/define.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { tool, createToolCatalog } from '@agent-inside/core';
import { guardReads, approvedAction, bindTools } from '@agent-inside/core/tools';

test('every matching property schema checks nested targets', () => {
  const schema = {
    properties: { 'x-id': {} },
    patternProperties: { '^x-': {}, id$: { items: { properties: { guests: {} }, additionalProperties: false } } },
    additionalProperties: false,
  };
  assert.equal(hasUndeclaredFields(schema, { 'x-id': [{ guests: 3 }], 'x-note': 'ok' }), false);
  assert.equal(hasUndeclaredFields(schema, { 'x-id': [{ guests: 3, booking: 'B' }] }), true);
  assert.equal(hasUndeclaredFields(schema, { booking: 'B' }), true);
});

test('closed model inputs reject extra keys before transforms and open inputs preserve them', async () => {
  const call = { name: 'quote', args: { guests: 3, booking: 'K8' } };
  const shape = { guests: z.int() };
  const closed = defineTerminalTool('quote', 'Quote', z.object(shape).transform(assert.fail), assert.fail);
  assert.equal(await closed.validate(call), false);
  for (const schema of [z.looseObject(shape), z.object(shape).catchall(z.string())]) {
    const open = defineTerminalTool('quote', 'Quote', schema, input => input);
    const proposed = structuredClone(call);
    assert.equal(await open.validate(proposed), true);
    assert.deepEqual(await open.execute(proposed, {}), call.args);
  }
});

test('nested model inputs respect closed and open objects inside arrays', async () => {
  const args = { changes: [{ guests: 2 }, { guests: 3, booking: 'K8' }] };
  const shape = { guests: z.int() };
  const schema = item => z.object({ changes: z.array(item.nullable()) });
  const closed = defineTerminalTool('quote', 'Quote', schema(z.object(shape)).transform(assert.fail), assert.fail);
  assert.equal(await closed.validate({ name: 'quote', args }), false);
  for (const item of [z.looseObject(shape), z.object(shape).catchall(z.string())]) {
    const open = defineTerminalTool('quote', 'Quote', schema(item), input => input);
    const call = { name: 'quote', args: structuredClone(args) };
    assert.equal(await open.validate(call), true);
    assert.deepEqual(await open.execute(call, {}), args);
  }
});

test('recursive and tagged model inputs reject extra keys on the selected branch', async () => {
  const node = z.object({
    guests: z.int(),
    get child() {
      return node.optional();
    },
  });
  const schema = z.object({
    node,
    change: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('selected') }),
      z.object({ kind: z.literal('other'), booking: z.string() }),
    ]),
  });
  const quote = defineTerminalTool('quote', 'Quote', schema, input => input);
  const call = {
    name: 'quote',
    args: { node: { guests: 2, child: { guests: 3 } }, change: { kind: 'selected' } },
  };
  assert.equal(await quote.validate(call), true);
  call.args.change.booking = 'K8';
  assert.equal(await quote.validate(call), false);
  assert.equal(await quote.execute(call, {}), undefined);
  call.args.change.kind = 'other';
  assert.equal(await quote.validate(call), true);
  call.args.node.child.booking = 'K8';
  assert.equal(await quote.validate(call), false);
});

test('nullable inputs can project a declared booking to its ID', async () => {
  const booking = z
    .object({ id: z.string() })
    .transform(value => value.id)
    .nullable();
  const quote = defineTerminalTool('quote', 'Quote', z.object({ booking }), input => input);
  const call = { name: 'quote', args: { booking: { id: 'K8' } } };
  assert.deepEqual(await quote.execute(call, {}), { booking: 'K8' });
});

test('a union accepts a declared array of records alongside a scalar array', async () => {
  const change = z.union([z.array(z.int()), z.array(z.object({ booking: z.string() }))]);
  const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), assert.fail);
  const call = { name: 'quote', args: { change: [{ booking: 'K8' }] } };
  assert.equal(await quote.validate(call), true);
  call.args.change[0].store = 'A';
  assert.equal(await quote.validate(call), false);
});

test('an ambiguous union cannot strip the target through its first branch', async () => {
  const change = z.union([z.object({ guests: z.int() }), z.object({ guests: z.int(), booking: z.string() })]);
  const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), assert.fail);
  const call = { name: 'quote', args: { change: { guests: 3, booking: 'K8' } } };
  assert.equal(await quote.validate(call), false);
  assert.equal(await quote.validate({ name: 'quote', args: { change: { guests: 3 } } }), true);
});

test('an enum discriminator rules out unrelated closed branches', async () => {
  const change = z.discriminatedUnion('kind', [
    z.object({ kind: z.enum(['selected', 'current']) }),
    z.object({ kind: z.literal('other'), booking: z.string() }),
  ]);
  const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), input => input);
  assert.equal(await quote.validate({ name: 'quote', args: { change: { kind: 'other', booking: 'K8' } } }), true);
});

test('a coercing union branch cannot silently drop a target', async () => {
  const change = z.union([z.object({ id: z.coerce.number() }), z.object({ id: z.string(), booking: z.string() })]);
  const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), assert.fail);
  const call = { name: 'quote', args: { change: { id: '1', booking: 'K8' } } };
  assert.equal(await quote.validate(call), false);
  assert.equal(await quote.execute(call, {}), undefined);
});

test('a regular union may rewrite literal fields before choosing a branch', async () => {
  for (const kind of [z.literal('one').catch('one'), z.preprocess(() => 'one', z.literal('one'))]) {
    const change = z.union([
      z.object({ kind, guests: z.int() }),
      z.object({ kind: z.literal('two'), guests: z.int(), booking: z.string() }),
    ]);
    const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), assert.fail);
    const call = { name: 'quote', args: { change: { kind: 'two', guests: 3, booking: 'K8' } } };
    assert.equal(await quote.validate(call), false);
    assert.equal(await quote.execute(call, {}), undefined);
  }
});

test('only the declared discriminator selects a branch, even with fallback fields', async () => {
  const change = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('one'), status: z.literal('selected').catch('selected') }),
    z.object({ kind: z.literal('two'), booking: z.string() }),
  ]);
  const schema = z.object({ change });
  const quote = defineTerminalTool('quote', 'Quote', schema, assert.fail);
  assert.deepEqual(Object.keys(quote.parameters.properties.change), ['oneOf']);
  const call = { name: 'quote', args: { change: { kind: 'one', status: 'other', booking: 'K8' } } };
  assert.equal(await quote.validate(call), false);
  assert.equal(await quote.execute(call, {}), undefined);
});

test('a preprocessor may synthesize a missing required field in a regular union', async () => {
  const change = z.union([
    z.object({ kind: z.preprocess(() => 'one', z.literal('one')), guests: z.int() }),
    z.object({ guests: z.int(), booking: z.string() }),
  ]);
  const quote = defineTerminalTool('quote', 'Quote', z.object({ change }), assert.fail);
  const call = { name: 'quote', args: { change: { guests: 3, booking: 'K8' } } };
  assert.equal(await quote.validate(call), false);
});

test('adapter fields preserve closed model inputs and the original MCP view', async () => {
  const schema = z.object({ change: z.object({ guests: z.int() }) }).transform(input => input);
  const guarded = extendInput(schema, { scope: z.object({ shop: z.string() }) }, 'guard');
  const extended = extendInput(guarded, { cursor: z.string().optional() }, 'paging');
  const quote = defineTerminalTool('quote', 'Quote', extended, input => input);
  const args = { change: { guests: 3 }, scope: { shop: 'A' } };
  assert.equal(await quote.validate({ name: 'quote', args }), true);
  for (const key of ['change', 'scope']) {
    const extra = { ...args, [key]: { ...args[key], booking: 'K8' } };
    assert.equal(await quote.validate({ name: 'quote', args: extra }), false);
    assert.equal(toolSchema(extended, 'input').parameters.properties[key].additionalProperties, undefined);
  }
});

test('catalog registration rejects policies that would be discarded when binding tools', () => {
  const host = { visible: () => true, authorize: async () => {} };
  const read = tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: () => 1 });
  for (const key of [
    'approve',
    'approval',
    'preview',
    'needsApproval',
    'constraints',
    'reconcile',
    'toModelOutput',
    'prepare',
    'execute',
  ]) {
    const entry = { tool: read, permissions: ['view'], [key]: assert.fail };
    assert.throws(() => createToolCatalog({ stock: entry }, host), TypeError, key);
  }
  assert.throws(() => createToolCatalog({ ...host, register: [] }), TypeError);
});

test('catalogs require a callable handler and retain it across fresh authorization checks', async () => {
  const host = { visible: () => true, authorize: async () => {} };
  let calls = 0;
  const action = {
    kind: 'action',
    description: 'Write',
    inputSchema: z.object({}),
    approval: 'not_required',
    execute() {
      calls++;
      return 1;
    },
  };
  for (const execute of [undefined, null, true]) {
    assert.throws(
      () =>
        createToolCatalog(
          {
            write: { tool: tool({ ...action, execute }), permissions: ['write'] },
          },
          host,
        ),
      TypeError,
    );
  }
  const write = tool(action);
  const catalog = createToolCatalog({ write: { tool: write, permissions: ['write'] } }, host);
  action.execute = assert.fail;
  const [operation] = bindTools(catalog.tools);
  const result = await operation.execute(
    {},
    catalog.access({}, async () => 'receipt'),
  );
  assert.equal(result.status, 'completed');
  assert.equal(calls, 1);
  await assert.rejects(catalog.read(write, {}, {}), /registered/);
});

test('a host receipt cannot override a tool denial', async () => {
  const reserve = tool({
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.object({}),
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    execute: assert.fail,
  });
  const catalog = createToolCatalog(
    { reserve: { tool: reserve, permissions: ['write'] } },
    {
      visible: () => true,
      authorize: async () => {},
    },
  );
  const [operation] = bindTools(catalog.tools);
  let consumed = 0;
  const result = await operation.execute(
    {},
    catalog.access({}, async () => String(++consumed)),
  );
  assert.equal(consumed, 0);
  assert.deepEqual(result, { status: 'confirmation_required' });
});

test('a changing kind cannot turn an action into a read after registration checks', async () => {
  let kinds = 0,
    writes = 0;
  const reserve = tool({
    description: 'Reserve',
    inputSchema: z.object({}),
    get kind() {
      return ++kinds === 1 ? 'action' : 'read';
    },
    approval: 'not_required',
    async execute() {
      writes++;
    },
  });
  const catalog = createToolCatalog(
    { reserve: { tool: reserve, permissions: ['write'] } },
    {
      visible: () => true,
      authorize: async () => {},
    },
  );
  const [op] = bindTools(catalog.tools);
  const result = await op.execute(
    {},
    catalog.access({}, async () => undefined),
  );
  assert.equal(writes, 0);
  assert.deepEqual(result, { status: 'confirmation_required' });
  assert.equal(kinds, 1);
});

test('catalog pagination uses the value validated at registration', () => {
  let flags = 0;
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({}),
    get paginate() {
      return ++flags === 1;
    },
    execute: async () => [],
  });
  const catalog = createToolCatalog(
    { stock: { tool: stock, permissions: ['read'] } },
    {
      visible: () => true,
      authorize: async () => {},
    },
  );
  const [op] = bindTools(catalog.tools);
  assert.ok(op.parameters.properties.cursor);
  assert.equal(flags, 1);
});

test('shared definitions isolate concurrent credentials and authorize again after approval', async () => {
  const writes = [];
  const reserve = tool({
    description: 'Reserve',
    kind: 'action',
    inputSchema: z.strictObject({ count: z.int().positive() }),
    approval: 'not_required',
    async execute({ count }, { context, idempotencyKey }) {
      writes.push([context.user, count, idempotencyKey]);
      return { private: true };
    },
  });
  const catalog = createToolCatalog(
    { reserve: { tool: reserve, permissions: ['write'] } },
    {
      visible: (_, ctx) => ctx.visible,
      async authorize(_, input, ctx) {
        assert.equal(ctx.canWrite, true);
      },
    },
  );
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
  assert.deepEqual(await Promise.all([run('A', 1), run('B', 2)]), [{ status: 'completed' }, { status: 'completed' }]);
  assert.deepEqual(
    catalog.rules.map(rule => rule.permissions),
    [['write']],
  );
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
  assert.equal(await action.consume(input, first), true);
  await assert.rejects(action.execute(input, second));
  await assert.rejects(action.execute({ qty: 2 }, first));
  await assert.rejects(action.execute(input, first));
  await Promise.all([action.consume(input, first), action.consume(input, second)]);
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
  const move = tool({
    kind: 'action',
    description: 'Transfer',
    inputSchema: z.object({}),
    approval: 'not_required',
    async execute(_, { context, idempotencyKey }) {
      actions.push(['write', idempotencyKey, context.version]);
    },
  });
  const catalog = createToolCatalog(
    { move: { tool: move, permissions: ['move'] } },
    {
      visible: () => true,
      async authorize(_, input, ctx) {
        actions.push('check');
        if (!ctx.valid) throw new Error('Target unavailable');
      },
    },
  );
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
  const read = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.strictObject({ sku: z.string().trim().min(1) }),
    async execute(input, { context: ctx }) {
      events.push('execute');
      return ctx.id + input.sku;
    },
  });
  const catalog = createToolCatalog(
    { stock: { tool: read, permissions: ['see'] } },
    {
      visible: (_, ctx) => ctx.visible,
      scope: async (_, run) => {
        events.push('scope');
        return run();
      },
      authorize: async (_, input, ctx) => {
        events.push(input.sku);
        if (!ctx.allowed) throw Error('denied');
      },
    },
  );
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
  assert.equal(events.filter(e => e === 'execute').length, 2);
});

test('catalog chat binds history to the tenant, user and membership before loading it', async () => {
  const { createAgent } = await import('./runtime-fixture.mjs');
  const { localProvider } = await import('../../../../examples/typescript/support/local-provider.mjs');
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }),
    execute: async ({ sku }) => ({ sku, count: 12 }),
  });
  const catalog = createToolCatalog(
    { stock: { tool: stock, permissions: ['stock'] } },
    {
      visible: () => true,
      authorize: async () => {},
    },
  );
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
  const { createAgent } = await import('./runtime-fixture.mjs');
  const { localProvider } = await import('../../../../examples/typescript/support/local-provider.mjs');
  const empty = createToolCatalog(
    {},
    {
      visible: () => true,
      authorize: async () => {},
    },
  );
  const agent = createAgent({
    provider: localProvider,
    tools: { ...empty.tools },
  });
  assert.throws(() => agent.startThread(), /scope/);
});

test('paged reads authorize each request and trusted composition keeps the original value', async () => {
  let allowed = true;
  let value = { rows: ['€'.repeat(360000)] };
  const definition = {
    kind: 'read',
    paginate: true,
    description: 'Read report',
    inputSchema: z.strictObject({ id: z.number().int() }),
    async execute(input) {
      assert.deepEqual(input, { id: 1 });
      return value;
    },
  };
  const options = {
    visible: () => true,
    async authorize(_, input) {
      assert.deepEqual(input, { id: 1 });
      if (!allowed) throw new Error('Denied');
    },
  };
  const read = tool(definition);
  const catalog = createToolCatalog({ report: { tool: read, permissions: ['read'] } }, options);
  const [operation] = bindTools(catalog.tools);
  const fetch = cursor => operation.execute({ id: 1, cursor }, catalog.access({}));
  assert.deepEqual(await catalog.read(read, { id: 1 }, {}), value);
  const first = await fetch(null);
  assert.ok(first.nextCursor);
  allowed = false;
  await assert.rejects(fetch(first.nextCursor), /Denied/);
  allowed = true;
  let page = first,
    text = first.text;
  while (page.nextCursor) {
    page = await fetch(page.nextCursor);
    text += page.text;
    assert.ok(text.length <= JSON.stringify(value).length);
  }
  assert.deepEqual(JSON.parse(text), value);
  value = { rows: ['updated'] };
  assert.deepEqual(await fetch(null), value);
  assert.deepEqual(await fetch(first.nextCursor), {
    text: JSON.stringify(value),
    nextCursor: null,
    restarted: true,
  });
  assert.throws(
    () =>
      tool({
        ...definition,
        inputSchema: definition.inputSchema.extend({ cursor: z.string() }),
      }),
    /native cursor/,
  );
  const atLeastOne = z.strictObject({ title: z.string().optional() }).refine(v => Object.values(v).some(Boolean));
  for (const inputSchema of [atLeastOne, z.looseObject({})]) {
    assert.throws(() => tool({ ...definition, inputSchema }), /explicit paging/);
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
  const received = [];
  let transforms = 0;
  const { stock } = createToolCatalog({
    stock: {
      permissions: ['read'],
      tool: tool({
        kind: 'read',
        paginate: true,
        description: 'Stock',
        inputSchema: z.strictObject({
          sku: z.string().transform(s => {
            transforms++;
            return s.trim();
          }),
        }),
        execute(input) {
          received.push(input);
          return { data: 'x'.repeat(10000) };
        },
      }),
    },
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
  for (const kind of ['action', 'proposal'])
    assert.throws(
      () => tool({ kind, paginate: true, ...(kind === 'action' && { approval: 'not_required' }) }),
      /Only reads/,
    );
});

test('paging preserves rejection of incompatible policies on both registration paths', () => {
  for (const register of [
    tool,
    opts => createToolCatalog({ stock: { tool: tool(opts), permissions: ['read'] } }).stock,
  ]) {
    const read = { kind: 'read', paginate: true, description: 'Stock', inputSchema: z.object({}) };
    assert.throws(() => register(read), /execute/);
    for (const key of [
      'approve',
      'approval',
      'preview',
      'needsApproval',
      'constraints',
      'reconcile',
      'toModelOutput',
    ]) {
      assert.throws(() => bindTools({ stock: register({ ...read, execute: () => 1, [key]: () => false }) }));
    }
  }
});

test('paging and guards preserve literal-only calendar schemas', async () => {
  const read = {
    kind: 'read',
    description: 'Schedule',
    execute: input => input,
    inputSchema: z.strictObject({ date: z.iso.date() }).meta({ relative: false }),
  };
  const guarded = guardReads({ fields: { shop: z.string() }, check() {} }, { schedule: tool(read) });
  for (const tools of [guarded, { schedule: tool({ ...read, paginate: true }) }]) {
    const [bound] = bindTools(tools);
    const input = tools === guarded ? { shop: 'a' } : {};
    assert.equal(await bound.execute({ ...input, date: 'today' }, { context: {} }), undefined);
    assert.deepEqual(await bound.execute({ ...input, date: '2026-12-14' }, { context: {} }), {
      date: '2026-12-14',
    });
  }
});

test('a boolean authorization result cannot admit a read or consume a write approval', async () => {
  const calls = [];
  const base = {
    description: 'Stock',
    inputSchema: z.object({}),
    execute: async () => calls.push('execute'),
  };
  const read = tool({ ...base, kind: 'read' });
  const reserve = tool({ ...base, kind: 'action', approval: 'not_required' });
  const catalog = createToolCatalog(
    {
      stock: { tool: read, permissions: ['read'] },
      reserve: { tool: reserve, permissions: ['write'] },
    },
    {
      visible: () => true,
      authorize: async () => false,
    },
  );
  await assert.rejects(catalog.read(read, {}, {}), /authoriz/i);
  const access = catalog.access({}, async () => {
    calls.push('approve');
    return 'key';
  });
  for (const op of bindTools(catalog.tools)) await assert.rejects(op.execute({}, access), /authoriz/i);
  assert.deepEqual(calls, []);
});

test('receipt inputs are plain JSON before approval and compare by value on dispatch', async () => {
  const consumed = [];
  const action = approvedAction(
    async input => {
      consumed.push(input);
      return 'key';
    },
    async () => 'ok',
  );
  const request = {};
  class Batch extends Array {}
  for (const value of [new Batch('red'), new Set(['red']), new Date(), undefined, NaN, -0, Array(1).concat(2)]) {
    await assert.rejects(action.consume({ value }, request), /JSON/);
  }
  assert.deepEqual(consumed, []);
  await action.consume({ sku: 'red', qty: 2 }, request);
  assert.equal(await action.execute({ qty: 2, sku: 'red' }, request), 'ok');
});

test('SDK-shaped definitions cannot silently lose paging', () => {
  assert.throws(() => tool({ inputSchema: z.object({}), paginate: true, execute() {} }), /kind/);
});

test('throwing and rejecting observers cannot consume an approval without dispatch', async () => {
  const writes = [];
  const action = { kind: 'action', inputSchema: z.object({}), description: 'Order' };
  const [direct] = bindTools({
    order: tool({ ...action, approval: 'not_required', execute: () => writes.push('direct') }),
  });
  const order = tool({ ...action, approval: 'not_required', execute: async () => writes.push('catalog') });
  const catalog = createToolCatalog(
    { order: { tool: order, permissions: ['write'] } },
    {
      visible: () => true,
      async authorize() {},
    },
  );
  const [operation] = bindTools(catalog.tools);
  for (const fail of ['throw', 'reject', 'getter']) {
    const options = context => ({
      context,
      get onActionStart() {
        if (fail === 'getter') {
          writes.push('notify');
          throw Error('log');
        }
        return () => {
          writes.push('notify');
          if (fail === 'reject') return Promise.reject(Error('log'));
          throw Error('log');
        };
      },
    });
    await direct.execute({}, options({}));
    await operation.execute({}, options(catalog.access({}, async () => 'key').context));
    assert.deepEqual(writes.splice(0), ['notify', 'direct', 'notify', 'catalog']);
  }
});

test('a transformed class cannot lose its identity and spend a receipt during cloning', async () => {
  class Quantity {
    count = 1;
  }
  let consumed = 0;
  const config = {
    kind: 'action',
    description: 'Order',
    inputSchema: z.strictObject({ count: z.number().transform(() => new Quantity()) }),
  };
  const consume = async () => String(++consumed);
  const [direct] = bindTools({ order: tool({ ...config, ...approvedAction(consume, async () => 1) }) });
  const order = tool({ ...config, approval: 'not_required', execute: async () => 1 });
  const catalog = createToolCatalog(
    { order: { tool: order, permissions: ['write'] } },
    {
      visible: () => true,
      async authorize() {},
    },
  );
  const [bound] = bindTools(catalog.tools);
  await assert.rejects(direct.execute({ count: 1 }, { context: {} }), /JSON/);
  await assert.rejects(bound.execute({ count: 1 }, catalog.access({}, consume)), /JSON/);
  assert.equal(consumed, 0);
});

test('disabling automatic paging leaves native cursors intact', async () => {
  const read = {
    kind: 'read',
    paginate: false,
    description: 'Stock',
    inputSchema: z.strictObject({ cursor: z.number() }),
    execute: input => input,
  };
  for (const stock of [tool(read), createToolCatalog({ stock: { tool: tool(read), permissions: ['read'] } }).stock]) {
    const [bound] = bindTools({ stock });
    const result = await bound.execute({ cursor: 2 }, { context: {}, permissions: bound.permissions });
    assert.deepEqual(result, { cursor: 2 });
  }
});

test('strict Valibot reads isolate guard and paging fields and use the request calendar', async () => {
  const v = await import('valibot');
  const { toStandardJsonSchema } = await import('@valibot/to-json-schema');
  const received = [];
  const dates = [];
  const { stock } = createToolCatalog({
    stock: {
      permissions: ['read'],
      tool: tool({
        kind: 'read',
        paginate: true,
        description: 'Stock',
        inputSchema: toStandardJsonSchema(
          v.strictObject({
            sku: v.pipe(
              v.string(),
              v.transform(s => s.trim()),
            ),
          }),
        ),
        execute(args) {
          received.push(args);
          return { data: 'x'.repeat(10000) };
        },
      }),
    },
  });
  const [read] = bindTools(
    guardReads(
      {
        fields: { day: z.iso.date() },
        check({ day }) {
          dates.push(day);
        },
      },
      { stock },
    ),
  );
  const args = { day: 'today', sku: ' red ' };
  const access = { context: {}, permissions: ['read'], calendar: { today: '2026-12-15' } };
  const first = await read.execute(args, access);
  assert.ok(first.nextCursor);
  assert.equal((await read.execute({ ...args, cursor: first.nextCursor }, access)).nextCursor, null);
  assert.equal(await read.execute({ ...args, extra: 1 }, access), undefined);
  assert.deepEqual(received, [{ sku: 'red' }, { sku: 'red' }]);
  assert.deepEqual(dates, ['2026-12-15', '2026-12-15']);
});

test('calendar dates resolve before an object-level transform', async () => {
  const [day] = bindTools({
    day: tool({
      kind: 'read',
      description: 'Day',
      inputSchema: z.object({ when: z.iso.date() }).transform(({ when }) => ({ day: when })),
      execute: args => args.day,
    }),
  });
  assert.equal(
    await day.execute({ when: 'tomorrow' }, { context: {}, calendar: { today: '2026-12-15' } }),
    '2026-12-16',
  );
});

test('fallback validators cannot turn a non-object request into an approved action', async () => {
  const [operation] = bindTools({
    reserve: tool({
      kind: 'action',
      description: 'Reserve',
      inputSchema: z.object({ n: z.number() }).catch({ n: 42 }),
      approval: 'required',
      preview: assert.fail,
      execute: assert.fail,
    }),
  });
  for (const args of [null, 'oops', [3], new Date()]) {
    const fields = [];
    assert.equal(
      await operation.execute(args, { context: {}, onInvalidArguments: keys => fields.push(keys) }),
      undefined,
    );
    assert.deepEqual(fields, [[]]);
  }
});

test('host and model reads share validated results, including asynchronous transformations', async () => {
  const read = tool({
    kind: 'read',
    description: 'Stock',
    paginate: true,
    inputSchema: z.strictObject({ sku: z.string() }),
    outputSchema: z.string().transform(async value => ({ quantity: Number(value) })),
    execute: async ({ sku }) => (sku === 'red' ? '12' : { private: 'secret' }),
  });
  const catalog = createToolCatalog(
    { stock: { tool: read, permissions: ['read'] } },
    {
      visible: () => true,
      authorize: () => {},
    },
  );
  const [operation] = bindTools(catalog.tools);
  assert.deepEqual(await catalog.read(read, { sku: 'red' }, {}), { quantity: 12 });
  assert.deepEqual(await operation.execute({ sku: 'red' }, catalog.access({})), { quantity: 12 });
  await assert.rejects(catalog.read(read, { sku: 'blue' }, {}), { message: 'Invalid tool output' });
});

test('output schemas require a supported execution path', async () => {
  const options = {
    kind: 'read',
    description: 'Stock',
    inputSchema: z.object({}),
    outputSchema: z.object({}),
    execute: () => ({ secret: true }),
  };
  assert.throws(() => bindOperation({ ...options, name: 'stock' }), /outputSchema/);
  const { kind, ...terminal } = options;
  assert.throws(() => defineTerminalTool({ ...terminal, name: 'stock' }), /outputSchema/);
  assert.throws(() => tool({ ...options, kind: 'action', approval: 'not_required' }), /outputSchema/);
  assert.throws(() => tool({ ...options, kind: 'proposal' }), /outputSchema/);
});

test('a missing guard field cannot become a credential through coercion', async () => {
  const search = tool({
    kind: 'read',
    description: 'Search',
    inputSchema: z.object({ nested: z.object({ id: z.string() }) }),
    execute: () => assert.fail('Missing scope'),
  });
  for (const scope of [z.coerce.string(), z.unknown()]) {
    const [operation] = bindTools(
      guardReads(
        {
          fields: { scope },
          check: () => assert.fail('Invalid input reached authorization'),
        },
        { search },
      ),
    );
    assert.equal(operation.parameters.additionalProperties, undefined);
    assert.equal(await operation.execute({ nested: { id: '1' } }, {}), undefined);
  }
});

test('a rounded negative delta does not discard the completed action projection', async () => {
  const [operation] = bindTools({
    adjust: tool({
      kind: 'action',
      description: 'Adjust stock',
      inputSchema: z.strictObject({}),
      approval: 'not_required',
      execute: () => -0.1,
      toModelOutput: delta => ({ id: 'stock', delta: Math.round(delta) }),
    }),
  });
  assert.deepEqual(await operation.execute({}, {}), { status: 'completed', id: 'stock', delta: 0 });
});

test('recursive guard fields keep their own schema root alongside a page cursor', () => {
  const scope = z.object({
    get children() {
      return z.array(scope);
    },
  });
  const search = tool({
    kind: 'read',
    paginate: true,
    description: 'Search',
    inputSchema: z.object({}),
    execute: () => [],
  });
  const [operation] = bindTools(guardReads({ fields: { scope }, check() {} }, { search }));
  assert.equal(operation.parameters.properties.scope.properties.children.items.$ref, '#/properties/scope');
});

test('action projections cannot flatten private nested objects or evaluate getters', async () => {
  class Row {
    secret = 'hidden';
    toJSON() {
      return {};
    }
  }
  let reads = 0;
  const disguised = {
    get toJSON() {
      reads++;
      delete this.toJSON;
      this.secret = 'hidden';
      return undefined;
    },
  };
  for (const row of [
    new Row(),
    disguised,
    {
      get secret() {
        reads++;
        return 'hidden';
      },
    },
  ]) {
    const [operation] = bindTools({
      adjust: tool({
        kind: 'action',
        description: 'Adjust stock',
        inputSchema: z.strictObject({}),
        approval: 'not_required',
        execute: () => row,
        toModelOutput: value => ({ row: value }),
      }),
    });
    assert.deepEqual(await operation.execute({}, {}), { status: 'completed' });
  }
  assert.equal(reads, 0);
});

test('structured plans reject owned maps and extracted entries before discovery', async () => {
  const { createStructuredAgent } = await import('../dist/agent/response.js');
  const options = { visible: () => false, authorize: assert.fail };
  const empty = createToolCatalog({}, options);
  const secret = tool({
    kind: 'read',
    description: 'Private',
    inputSchema: z.object({}),
    execute: assert.fail,
  });
  const catalog = createToolCatalog({ secret: { tool: secret, permissions: ['view'] } }, options);
  const models = { routine: 'a', reasoning: 'b', advanced: 'c' };
  const provider = { jev: assert.fail, transport: assert.fail };
  for (const tools of [empty.tools, catalog.tools, { secret: catalog.tools.secret }])
    assert.throws(() => createStructuredAgent({ models, provider, tools }), /owner/);
});

test('screen renderers and input guards cannot remove a catalog owner requirement', async () => {
  const { formatReply, draftReply } = await import('@agent-inside/core');
  const { prepareReads } = await import('../dist/request/policies.js');
  const options = { visible: () => false, authorize: assert.fail };
  const secret = tool({
    kind: 'read',
    description: 'Private',
    inputSchema: z.object({}),
    execute: assert.fail,
  });
  const catalog = createToolCatalog({ secret: { tool: secret, permissions: ['view'] } }, options);
  const read = catalog.tools.secret;
  const guard = { fields: {}, check: assert.fail };
  for (const entry of [read, formatReply(read, assert.fail), draftReply(read, { instructions: 'Explain' })])
    assert.throws(() => prepareReads({ tools: { secret: entry }, reply: assert.fail }), /owner/);
  for (const tools of [createToolCatalog({}, options).tools, catalog.tools, { secret: read }])
    assert.throws(() => guardReads(guard, tools), /owner/);
});

test('an owner-bound catalog rejects a second receipt consumer at registration', () => {
  const reserve = tool({
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.object({}),
    ...approvedAction(assert.fail, assert.fail),
  });
  assert.throws(
    () =>
      createToolCatalog(
        { reserve: { tool: reserve, permissions: ['write'] } },
        {
          visible: () => true,
          authorize: async () => {},
        },
      ),
    /receipt/,
  );
});

for (const decision of ['stop', 'continue', 'revoke']) {
  test('owner-bound preview review precedes receipt consumption: ' + decision, async () => {
    const { createAgent } = await import('./runtime-fixture.mjs');
    const { actionSdk, lockedStore } = await import('./action-fixture.mjs');
    const steps = [];
    let active = true;
    const reserve = tool({
      kind: 'action',
      description: 'Reserve stock',
      inputSchema: z.object({ sku: z.string() }),
      approval: 'not_required',
      preview({ sku }) {
        steps.push('preview');
        return { revision: 'private', summary: 'Reserve ' + sku, changes: { reserved: { after: 1 } } };
      },
      execute({ sku }, { expectedVersion, idempotencyKey }) {
        steps.push([sku, expectedVersion, idempotencyKey]);
      },
    });
    const catalog = createToolCatalog(
      { reserve: { tool: reserve, permissions: ['write'] } },
      {
        visible: () => active,
        authorize: async () => {},
      },
    );
    const agent = createAgent({
      provider: actionSdk([]),
      tools: catalog.tools,
      storage: { conversations: lockedStore() },
      execution: {
        interrupts: true,
        version: '1',
        async reviewPreview(display) {
          steps.push(display);
          if (decision === 'revoke') active = false;
          return decision === 'stop' ? 'stop' : 'continue';
        },
      },
    });
    const access = catalog.access({}, async () => {
      steps.push('consume');
      return 'key';
    });
    const turn = await agent.startThread({ scope: ['owner'] }).run('Reserve red', access);
    const expected = ['preview', { summary: 'Reserve red', changes: { reserved: { after: 1 } } }];
    if (decision === 'continue') expected.push('consume', 'preview', ['red', 'private', 'key']);
    assert.deepEqual(steps, expected);
    if (decision === 'stop') assert.equal(turn.text, 'Confirmation required. No action taken.');
    if (decision === 'continue') assert.equal(turn.text, 'Action completed.');
  });
}
