import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { definePermissions, guardReads, tool, ToolKind } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

const url = new URL('https://shop.example/mcp');
const inputSchema = z.strictObject({ wine: z.string().min(1, 'private validation message') });
const read = (execute) => tool({ kind: ToolKind.Read, description: 'Stock', inputSchema, execute });
const call = (client, name, args = { wine: 'red' }) => client.callTool({ name, arguments: args });

async function connect(t, server, scope, mode = 'legacy') {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      fetch: (url, init) => server.handle(new Request(url, init), scope),
    }),
  );
  return client;
}

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('bounded UTF-8 results ' + (mode.pin ?? mode), async (t) => {
    let writes = 0;
    const big = '€'.repeat(47);
    const tools = {
      stock: read(() => ({ big })),
      reserve: tool({
        kind: ToolKind.Action,
        inputSchema,
        description: 'Reserve',
        approve: () => true,
        execute: () => ++writes,
        toModelOutput: () => ({ big }),
      }),
    };
    const options = { name: 'shop', version: '1', tools };
    assert.throws(() => createMcpServer({ ...options, maxResultBytes: 255 }));
    const client = await connect(
      t,
      createMcpServer({ ...options, maxResultBytes: 256 }),
      { context: {}, allowedTools: Object.keys(tools) },
      mode,
    );
    const r = await call(client, 'stock');
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /smaller page/);
    const a = await call(client, 'reserve');
    assert.deepEqual(a.structuredContent, { status: 'completed', outputOmitted: true });
    for (const response of [a, r]) assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 256);
    assert.equal(writes, 1);
  });
  test('one portable catalog for ' + (mode.pin ?? mode), async (t) => {
    let writes = 0;
    const tools = {
      stock: read(({ wine }, { context }) => ({ wine, count: context.count })),
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approve: (_, { context }) => context.approved,
        execute: () => ({ secret: 'private id', count: ++writes }),
        toModelOutput: ({ count }) => ({ count, status: 'wrong' }),
      }),
      propose: tool({ kind: ToolKind.Proposal, description: 'Propose', inputSchema }),
    };
    const server = createMcpServer({
      name: 'shop',
      version: '1',
      tools,
      annotations: { reserve: { destructiveHint: true, idempotentHint: false, openWorldHint: false } },
    });
    const scope = { context: { count: 4, approved: false }, allowedTools: Object.keys(tools) };
    const client = await connect(t, server, scope, mode);
    const { tools: list } = await client.listTools();
    assert.deepEqual(
      list.map((t) => t.name),
      Object.keys(tools),
    );
    assert.deepEqual(
      list.map((t) => t.annotations.readOnlyHint),
      [true, false, true],
    );
    assert.deepEqual(list[1].annotations, {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    assert.deepEqual(list[0].inputSchema.required, ['wine']);
    assert.deepEqual((await call(client, 'stock')).structuredContent, { wine: 'red', count: 4 });
    assert.deepEqual((await call(client, 'propose')).structuredContent, { status: 'proposed' });
    assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'confirmation_required' });
    for (const args of [{}, { wine: '' }, { wine: 23 }]) {
      const bad = await call(client, 'reserve', args);
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, /Invalid arguments.*wine/);
      assert.doesNotMatch(JSON.stringify(bad), /private/);
    }
    assert.equal(writes, 0);
    scope.context = { approved: true };
    const result = await call(client, 'reserve');
    assert.deepEqual(result.structuredContent, { status: 'completed', count: 1 });
    assert.doesNotMatch(JSON.stringify(result), /private|wrong|secret/);
    scope.allowedTools = ['stock'];
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['stock'],
    );
    for (const name of ['reserve', 'missing', 'constructor']) {
      await assert.rejects(
        call(client, name),
        (err) => err.code === -32602 && err.message.includes('Unknown tool'),
      );
    }
    scope.allowedTools = [];
    assert.deepEqual((await client.listTools()).tools, []);
    assert.equal(writes, 1);
  });
}

test('concurrent requests snapshot their own allowed tools and service context', async (t) => {
  const tools = {
    stock: read(async (_, { context }) => {
      await Promise.resolve();
      return context.tenant;
    }),
    other: read(() => false),
  };
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const a = { context: { tenant: 'first' }, allowedTools: ['stock'] };
  const b = { context: { tenant: 'second' }, allowedTools: ['other', 'stock'] };
  const [first, second] = await Promise.all([connect(t, server, a), connect(t, server, b)]);
  const [x, y, one, two] = await Promise.all([
    call(first, 'stock'),
    call(second, 'stock'),
    first.listTools(),
    second.listTools(),
  ]);
  assert.equal(x.content[0].text, 'first');
  assert.equal(y.content[0].text, 'second');
  assert.deepEqual(
    one.tools.map((t) => t.name),
    ['stock'],
  );
  assert.deepEqual(
    two.tools.map((t) => t.name),
    ['stock', 'other'],
  );
  assert.equal((await call(second, 'other')).content[0].text, 'false');
});

test('errors stay private and failed projections never replay a write', async (t) => {
  let calls = 0;
  const fail = () => {
    throw Error('private error');
  };
  const tools = {
    broken: read(fail),
    empty: read(() => undefined),
    reserve: tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approve: () => true,
      execute: () => ({ id: ++calls }),
      toModelOutput: fail,
    }),
  };
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools }), {
    context: {},
    allowedTools: Object.keys(tools),
  });
  for (const name of ['broken', 'empty']) {
    const response = await call(client, name);
    assert.equal(response.isError, true);
    assert.doesNotMatch(JSON.stringify(response), /private|Invalid arguments/);
  }
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed' });
  assert.equal(calls, 1);
});

test('rejects foreign origins and missing permission lists before dispatch', async () => {
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools: {},
    allowedOrigins: ['https://shop.example'],
  });
  const request = (origin) => new Request(url, { headers: { origin } });
  assert.equal(
    (await server.handle(request('https://shop.example.evil'), { context: {}, allowedTools: [] })).status,
    403,
  );
  assert.equal((await server.handle(request('https://shop.example'), { context: {} })).status, 403);
  assert.equal(
    (await server.handle(request('https://shop.example'), { context: {}, allowedTools: [] })).status,
    405,
  );
});

test('request cancellation reaches the operation before approval can commit', async () => {
  let started,
    writes = 0;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const tools = {
    reserve: tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approve: (_, { abortSignal }) =>
        new Promise((resolve) => {
          abortSignal.addEventListener('abort', () => resolve(true), { once: true });
          started(abortSignal);
        }),
      execute: () => ++writes,
    }),
  };
  const controller = new AbortController();
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const pending = server.handle(
    new Request(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'reserve', arguments: { wine: 'red' } },
      }),
    }),
    { context: {}, allowedTools: ['reserve'] },
  );
  const signal = await ready;
  controller.abort();
  assert.equal(signal.aborted, true);
  await pending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 0);
});

test('list describes input before defaults and transforms, call parses it once', async (t) => {
  let parses = 0;
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.strictObject({
      wine: z.string().transform((value) => {
        parses++;
        return value.toUpperCase();
      }),
      quantity: z.number().default(1),
    }),
    execute: (args) => args,
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { stock } }), {
    context: {},
    allowedTools: ['stock'],
  });
  const {
    tools: [entry],
  } = await client.listTools();
  assert.deepEqual(entry.inputSchema.required, ['wine']);
  assert.equal(entry.inputSchema.properties.wine.type, 'string');
  assert.deepEqual((await call(client, 'stock')).structuredContent, { wine: 'RED', quantity: 1 });
  assert.equal(parses, 1);
});

test('authenticated MCP rechecks grants and revocation on every list and call', async (t) => {
  const { createAuth } = await import('@agent-inside/auth');
  let record;
  let permissions = ['inventory.read', 'tokens.issue'];
  const catalog = definePermissions({ Read: 'inventory.read', Write: 'inventory.write' });
  const principal = { userId: 'alice', tenantId: 'shop', scopeId: 'A' };
  let calls = 0;
  const auth = createAuth({
    resource: url.href,
    storage: {
      async put(value) {
        record = value;
      },
      async get(id) {
        return record?.id === id ? record : undefined;
      },
      async delete() {
        record = undefined;
      },
      async list() {
        return record ? [record] : [];
      },
    },
    authorize: async ({ tenantId, userId, scopeId }) => ({
      context: { subject: tenantId + '/' + userId, scopeId },
      permissions,
      accessVersion: '1',
    }),
  });
  const { secret, id } = await auth.tokens.issue({
    principal,
    scopes: ['inventory.read'],
    expiresAt: Date.now() + 60000,
    label: 'client',
  });
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    auth,
    tools: {
      stock: catalog.tool({
        kind: ToolKind.Read,
        inputSchema,
        description: 'Stock',
        permissions: ['inventory.read'],
        execute: (_, { context }) => {
          calls++;
          return { subject: context.subject, scopeId: context.scopeId };
        },
      }),
      hidden: catalog.tool({
        kind: ToolKind.Read,
        inputSchema,
        description: 'Hidden',
        permissions: ['inventory.write'],
        execute: () => {
          throw Error('hidden');
        },
      }),
    },
  });
  const override = { context: { subject: 'bob' }, allowedTools: ['hidden'] };
  assert.equal((await server.handle(new Request(url), override)).status, 401);
  const client = await connect(t, {
    handle(request) {
      request.headers.set('authorization', 'Bearer ' + secret);
      return server.handle(request, override);
    },
  });
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['stock'],
  );
  assert.match(JSON.stringify(await call(client, 'stock')), /shop\/alice/);
  permissions = ['inventory.write'];
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(call(client, 'stock'));
  assert.equal(calls, 1);
  await auth.tokens.revoke(principal, id);
  assert.equal(
    (await server.handle(new Request(url, { headers: { authorization: 'Bearer ' + secret } }))).status,
    401,
  );
});

test('screen evidence cannot become an empty successful MCP result or leak private facts', async (t) => {
  const { fromEvidence } = await import('@agent-inside/core/structured');
  const evidence = fromEvidence({ privateStock: 12 }, { instructions: 'private prompt' });
  const tools = {
    draft: read(() => evidence),
    nested: read(() => ({ value: evidence })),
    stock: read(() => ({ stock: 12 })),
  };
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const client = await connect(t, server, { context: {}, allowedTools: Object.keys(tools) });
  for (const name of ['draft', 'nested']) {
    const response = await call(client, name);
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent, undefined);
    assert.deepEqual(response.content, [{ type: 'text', text: 'Tool execution failed.' }]);
  }
  assert.deepEqual((await call(client, 'stock')).structuredContent, { stock: 12 });
});

test('manual grants never cross between protected and unmarked operations', async (t) => {
  const calls = [];
  const server = createMcpServer({
    name: 'store',
    version: '1',
    tools: {
      stock: read(() => calls.push('stock')),
      price: definePermissions({ Price: 'price.read' }).tool({
        kind: ToolKind.Read,
        description: 'Price',
        inputSchema,
        permissions: ['price.read'],
        execute: () => calls.push('price'),
      }),
    },
  });
  for (const [grant, visible, hidden] of [
    [{ allowedTools: ['stock', 'price'] }, 'stock', 'price'],
    [{ permissions: ['price.read'] }, 'price', 'stock'],
  ]) {
    const client = await connect(t, server, { context: {}, ...grant });
    assert.deepEqual(
      (await client.listTools()).tools.map((tool) => tool.name),
      [visible],
    );
    await assert.rejects(call(client, hidden), (err) => err.code === -32602);
    await call(client, visible);
  }
  assert.deepEqual(calls, ['stock', 'price']);
});

test('shared guards keep their schema and reject another shop before dispatch over MCP', async (t) => {
  const calls = [];
  const tools = guardReads(
    {
      fields: { shop: z.string().min(1) },
      check: ({ shop }, ctx) => (shop === ctx.shop ? undefined : 'Wrong shop'),
    },
    {
      stock: read((args) => {
        calls.push(args);
        return { quantity: 12 };
      }),
    },
  );
  const server = createMcpServer({ tools, name: 'shop', version: '1' });
  const client = await connect(t, server, { context: { shop: 'north' }, allowedTools: ['stock'] });
  const [listed] = (await client.listTools()).tools;
  assert.ok(listed.inputSchema.required.includes('shop'));
  assert.equal((await call(client, 'stock', { wine: 'red' })).isError, true);
  assert.equal((await call(client, 'stock', { wine: 'red', shop: 'south' })).content[0].text, 'Wrong shop');
  assert.deepEqual(calls, []);
  assert.deepEqual((await call(client, 'stock', { wine: 'red', shop: 'north' })).structuredContent, {
    quantity: 12,
  });
  assert.deepEqual(calls, [{ wine: 'red' }]);
});

test('a shared catalog isolates read-only and write connections', async (t) => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const writes = [];
  const catalog = createToolCatalog({
    register: [
      (add) =>
        add({
          name: 'order',
          kind: 'action',
          permission: 'order',
          description: 'Order',
          inputSchema,
          async execute(input, ctx, key) {
            writes.push([ctx.user, key, input.wine]);
          },
        }),
    ],
    visible: (_, ctx) => ctx.member,
    authorize: async () => {},
  });
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const reader = await connect(t, server, { user: 'A', member: true });
  const writer = await connect(
    t,
    { handle: (req, ctx) => server.handle(req, ctx, async () => 'receipt') },
    { user: 'B', member: true },
  );
  assert.deepEqual((await reader.listTools()).tools, []);
  assert.deepEqual(
    (await writer.listTools()).tools.map((t) => t.name),
    ['order'],
  );
  await assert.rejects(call(reader, 'order'));
  await call(writer, 'order');
  assert.deepEqual(writes, [['B', 'receipt', 'red']]);
});

test('a catalog read over 1 MiB remains accessible only while authorized', async t => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  let allowed = true;
  let data = 'a'.repeat(1080000);
  const catalog = createToolCatalog({
    register: [add => add({
      name: 'report', kind: 'read', permission: 'read', description: 'Report',
      inputSchema, paginate: true, async execute() { return { data }; },
    })],
    visible: () => true,
    async authorize() { if (!allowed) throw new Error('denied'); },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', catalog }), {});
  const first = await call(client, 'report');
  const cursor = first.structuredContent.nextCursor;
  assert.ok(cursor);
  allowed = false;
  assert.equal((await call(client, 'report', { wine: 'red', cursor })).isError, true);
  allowed = true;
  data = 'updated';
  const page = await call(client, 'report', { wine: 'red', cursor });
  assert.equal(page.structuredContent.restarted, true);
  assert.deepEqual(JSON.parse(page.structuredContent.text), { data });
});

test('lost action responses are distinct from failed approvals', async t => {
  let writes = 0;
  const reserve = tool({
    kind: ToolKind.Action, inputSchema, description: 'Reserve',
    approve({ wine }) { if (wine === 'blue') throw Error('private'); return true; },
    execute() { writes++; throw Error('private'); },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { reserve } }), { context: {}, allowedTools: ['reserve'] });
  const blocked = await call(client, 'reserve', { wine: 'blue' });
  assert.equal(blocked.content[0].text, 'Tool execution failed.');
  const lost = await call(client, 'reserve');
  assert.equal(lost.isError, true);
  assert.deepEqual(lost.structuredContent, { status: 'outcome_unknown' });
  assert.match(lost.content[0].text, /outcome unknown.*before retrying/);
  assert.doesNotMatch(lost.content[0].text, /private/);
  assert.equal(writes, 1);
});

test('losing permission after approval stops before dispatch', async (t) => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  let allowed = true;
  let writes = 0;
  const catalog = createToolCatalog({
    register: [add => add({
      kind: 'action', name: 'reserve', permission: 'reserve', description: 'Reserve', inputSchema,
      async execute() { writes++; },
    })],
    visible: () => true,
    async authorize() { if (!allowed) throw Error('denied'); },
  });
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const client = await connect(t, {
    handle: (req, ctx) => server.handle(req, ctx, async () => { allowed = false; return 'receipt'; }),
  }, {});
  const blocked = await call(client, 'reserve');
  assert.equal(blocked.content[0].text, 'Tool execution failed.');
  assert.equal(blocked.structuredContent, undefined);
  assert.equal(writes, 0);
});

test('a catalog write that loses its response reports an unknown outcome', async (t) => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const keys = [];
  const catalog = createToolCatalog({
    register: [add => add({
      kind: 'action', name: 'reserve', permission: 'reserve', description: 'Reserve', inputSchema,
      async execute(input, ctx, key) { keys.push(key); throw Error('lost response'); },
    })],
    visible: () => true,
    async authorize() {},
  });
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const client = await connect(t, {
    handle: (req, ctx) => server.handle(req, ctx, async () => 'receipt'),
  }, {});
  const result = await call(client, 'reserve');
  assert.deepEqual(result.structuredContent, { status: 'outcome_unknown' });
  assert.deepEqual(keys, ['receipt']);
});

test('the catalog resolves the same business date for host reads and MCP', async (t) => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const read = { name: 'sales', kind: 'read', permission: 'read', description: 'Sales',
    inputSchema: z.strictObject({ date: z.iso.date() }), execute: async input => input };
  const catalog = createToolCatalog({
    register: [add => add(read)], visible: () => true, async authorize() {},
    calendar: ctx => ({ today: ctx.today }),
  });
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  for (const today of ['2030-12-31', '2031-01-01']) {
    const ctx = { today };
    const input = { date: 'today' };
    const client = await connect(t, server, ctx);
    assert.deepEqual(await catalog.read(read, input, ctx), { date: today });
    assert.deepEqual((await call(client, 'sales', input)).structuredContent, { date: today });
  }
});

test('Valibot publishes the input contract and validates before approval on MCP', async t => {
  const v = await import('valibot');
  const { toStandardJsonSchema } = await import('@valibot/to-json-schema');
  const checked = [];
  const schema = v.pipe(
    v.strictObject({ bottles: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)) }),
    v.transform(({ bottles }) => ({ quantity: bottles })),
  );
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: toStandardJsonSchema(schema),
    approve: args => { checked.push(args); return args.quantity === 2; },
    execute: args => { checked.push(args); return 'private'; },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { reserve } }),
    { context: {}, allowedTools: ['reserve'] });
  const [offered] = (await client.listTools()).tools;
  assert.equal(offered.inputSchema.properties.bottles.minimum, 1);
  assert.equal(offered.inputSchema.properties.bottles.maximum, 10);
  for (const args of [{ bottles: 0 }, { bottles: 2, unknown: true }])
    assert.equal((await call(client, 'reserve', args)).isError, true);
  assert.deepEqual(checked, []);
  await call(client, 'reserve', { bottles: 1 });
  const result = await call(client, 'reserve', { bottles: 2 });
  assert.deepEqual(checked, [{ quantity: 1 }, { quantity: 2 }, { quantity: 2 }]);
  assert.deepEqual(result.structuredContent, { status: 'completed' });
});

test('validation runs once before paging and failed projections keep writes final', async (t) => {
  let validations = 0;
  let writes = 0;
  const tools = {
    stock: tool({
      kind: ToolKind.Read, description: 'Stock', inputSchema, paginate: true,
      execute: () => ({ quantity: '12', private: 'secret' }),
      outputSchema: z.object({ quantity: z.string() }).transform(async ({ quantity }) => {
        validations++;
        return { quantity: Number(quantity) };
      }),
    }),
    reserve: tool({
      kind: ToolKind.Action, description: 'Reserve', inputSchema, approve: () => true,
      execute: () => ({ id: ++writes, private: 'secret' }),
      toModelOutput: ({ id }) => ({ id }),
      outputSchema: z.object({ id: z.string() }),
    }),
  };
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools }), { context: {}, allowedTools: Object.keys(tools) });
  assert.deepEqual((await call(client, 'stock')).structuredContent, { quantity: 12 });
  assert.equal(validations, 1);
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed' });
  assert.equal(writes, 1);
});

test('project grants, discovery and dynamic expense approval share one catalog', async t => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const ctx = { scopes: ['projects.read'], member: true, limit: 50 };
  let writes = 0;
  let approvals = 0;
  const catalog = createToolCatalog({
    register: [add => {
      add({ name: 'projects', permission: 'member', scopes: ['projects.read'], kind: 'read',
        inputSchema, description: 'List projects', async execute() { return ['a']; } });
      add({ name: 'private', permission: 'member', kind: 'read',
        inputSchema, description: 'Internal', async execute() { return 'secret'; } });
      add({ name: 'expense', permission: 'member', scopes: ['projects.read', 'expenses.submit'], kind: 'action',
        inputSchema: z.object({ amount: z.number() }), description: 'Submit',
        async execute() { writes++; } });
    }],
    grantedScopes: c => c.scopes,
    visible: (rule, c) => c.member,
    async authorize(rule, input, c) {
      if (input.amount > c.limit) throw new Error('private business rule');
    },
  });
  const server = createMcpServer({ name: 'projects', version: '1', catalog });
  const approve = async () => { approvals++; ctx.limit = 0; return 'key'; };
  const client = await connect(t, { handle: (req, c) => server.handle(req, c, approve) }, ctx);
  const list = async () => (await client.listTools()).tools.map(tool => tool.name);
  assert.deepEqual(await list(), ['projects']);
  assert.deepEqual(catalog.access(ctx, approve).allowedTools, await list());
  const expense = () => catalog.inspect(ctx, true).find(entry => entry.rule.name === 'expense');
  assert.deepEqual(expense().missingScopes, ['expenses.submit']);
  await assert.rejects(call(client, 'private'), /Unknown tool/);
  await assert.rejects(call(client, 'expense', { amount: 10 }), /Unknown tool/);
  ctx.scopes.push('expenses.submit');
  assert.deepEqual(await list(), ['projects', 'expense']);
  assert.equal(expense().allowed, true);
  assert.equal(catalog.inspect(ctx, false).find(x => x.rule.name === 'expense').approvalUnavailable, true);
  const rejected = await call(client, 'expense', { amount: 60 });
  assert.equal(rejected.isError, true);
  assert.doesNotMatch(JSON.stringify(rejected), /projects/);
  assert.doesNotMatch(JSON.stringify(rejected), /private business rule/);
  assert.equal(approvals, 0);
  await call(client, 'expense', { amount: 10 });
  assert.equal(approvals, 1);
  assert.equal(writes, 0);
  ctx.member = false;
  assert.deepEqual(await list(), []);
  await assert.rejects(call(client, 'private'), e => !e.message.includes('projects'));
});

test('personal notes need no resource model and normal discovery needs no extra tool', async t => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const note = { name: 'notes', kind: 'read', permission: 'read', description: 'Personal notes',
    inputSchema: z.object({}), async execute() { return ['one']; } };
  const policy = { visible: () => true, async authorize() {} };
  const catalog = createToolCatalog({ ...policy, register: [add => add(note)] });
  const client = await connect(t, createMcpServer({ name: 'notes', version: '1', catalog }), {});
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['notes']);
  assert.deepEqual(await catalog.read(note, {}, {}), ['one']);
  assert.throws(() => createToolCatalog({ ...policy, register: [add => add({ ...note, scopes: [] })] }));
  const scopes = ['notes.read'];
  const shared = { ...note, scopes };
  const restricted = createToolCatalog({
    ...policy, grantedScopes: context => context.grants, register: [add => add(shared)],
  });
  scopes.length = 0;
  assert.throws(() => restricted.access({}), /Invalid granted scopes/);
  assert.deepEqual(restricted.access({ grants: null }).allowedTools, ['notes']);
  const context = { grants: ['notes.read'] };
  assert.deepEqual(await restricted.read(shared, {}, context), ['one']);
  context.grants = [];
  assert.deepEqual(restricted.access(context).allowedTools, []);
  await assert.rejects(restricted.read(shared, {}, context), /not permitted/);
});

test('legacy read-only discovery does not invoke action predicates', async () => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const catalog = createToolCatalog({
    register: [add => add({ name: 'write', kind: 'action', permission: 'write', description: 'Change',
      inputSchema, async execute() {} })],
    visible() { throw new Error('No approval context'); },
    async authorize() {},
  });
  assert.deepEqual(catalog.access({}).allowedTools, []);
});

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('only registered, denied operations can request OAuth step-up ' + (mode.pin ?? mode), async t => {
    const { createToolCatalog } = await import('@agent-inside/core/tools');
    const catalog = createToolCatalog({
      register: [add => {
        add({ name: 'stock', permission: 'member', kind: 'read', description: 'Read', inputSchema,
          async execute() { return 'ok'; } });
        add({ name: 'update', permission: 'member', kind: 'action', description: 'Write', inputSchema,
          async execute() { assert.fail(); } });
        add({ name: 'private', permission: 'member', kind: 'read', scopes: ['private'], description: 'Private',
          inputSchema, async execute() { assert.fail(); } });
      }],
      grantedScopes: c => c.scopes,
      defaultScopes: { read: ['workspace.read'], action: ['workspace.write'] },
      visible: () => true, async authorize() {},
    });
    const server = createMcpServer({ name: 'scopes', version: '1', catalog });
    const ctx = { scopes: ['workspace.read'] };
    const requests = [];
    const statuses = [];
    const client = await connect(t, { async handle(req) {
      const result = await server.handle(req, ctx, async () => 'ok', async name => {
        requests.push(name);
        if (name === 'update') return new Response('Forbidden', { status: 403 });
      });
      statuses.push(result.status);
      return result;
    } }, ctx, mode);
    assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['stock']);
    await assert.rejects(call(client, 'unknown'), /Unknown tool/);
    await assert.rejects(call(client, 'private'), /Unknown tool/);
    await assert.rejects(call(client, 'update'));
    assert.equal(statuses.at(-1), 403);
    assert.deepEqual(requests, ['private', 'update']);
  });
}

test('a denied operation never replaces completed results in a legacy batch', async () => {
  const { createToolCatalog } = await import('@agent-inside/core/tools');
  const catalog = createToolCatalog({
    register: [add => {
      for (const name of ['stock', 'detail']) add({
        name, permission: 'member', kind: 'read', description: name, inputSchema,
        async execute() { return { quantity: 12 }; },
      });
    }],
    visible: rule => rule.name === 'stock', async authorize() {},
  });
  const server = createMcpServer({ name: 'batch', version: '1', catalog });
  const response = await server.handle(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(['stock', 'detail'].map((name, id) => ({
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { wine: 'red' } },
    }))),
  }), {}, undefined, async () => new Response('Forbidden', { status: 403 }));
  assert.equal(response.status, 200);
  const output = await response.text();
  assert.match(output, /quantity/);
  assert.match(output, /Unknown tool/);
});
