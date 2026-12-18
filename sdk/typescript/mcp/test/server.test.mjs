import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { McpServer, ResourceTemplate, completable, createMcpHandler } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createToolCatalog, tool, ToolKind } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

const url = new URL('https://shop.example/mcp');
const inputSchema = z.strictObject({ wine: z.string().min(1, 'private validation message') });
function preview({ wine }) {
  return {
    revision: 'private-version',
    summary: 'Reserve ' + wine,
    changes: { [wine]: { after: 1 } },
  };
}
function read(execute, enabled = true) {
  return tool({ enabled, kind: ToolKind.Read, description: 'Stock', inputSchema, execute });
}
function call(client, name, args = { wine: 'red' }) {
  return client.callTool({ name, arguments: args });
}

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

test('optional server and tool fields can be absent but cannot be null', () => {
  const base = { name: 'shop', version: '1', tools: { stock: read(() => null) } };
  for (const field of ['title', 'description', 'icons', 'websiteUrl'])
    assert.throws(() => createMcpServer({ ...base, [field]: null }), TypeError);
  assert.throws(() => createMcpServer({ ...base, annotations: { stock: { icons: null } } }), TypeError);
});

test('the current request scopes resources, prompts, completions and tools', async t => {
  const endpoint = createMcpServer({
    name: 'shop',
    version: '1',
    pageSize: 1,
    tools: {
      stock: read(
        () => null,
        ctx => !!ctx.shop,
      ),
      constructor: read(
        () => 2,
        ctx => !!ctx.shop,
      ),
    },
    sdk(info, { context }) {
      const sdk = new McpServer(info, { instructions: 'Check stock before ordering.' });
      if (context.shop) {
        sdk.registerResource('shop', 'shop://local/name', { mimeType: 'text/plain' }, uri => ({
          contents: [{ uri: uri.href, text: context.shop }],
        }));
        sdk.registerResource('help', 'shop://local/help', {}, uri => ({
          contents: [{ uri: uri.href, text: 'Help' }],
        }));
        sdk.registerResource(
          'stock',
          new ResourceTemplate('shop://local/{item}', {
            list: undefined,
            complete: { item: () => ['red'] },
          }),
          {},
          (uri, { item }) => ({ contents: [{ uri: uri.href, text: context.shop + ' ' + item }] }),
        );
        sdk.registerPrompt('order', { argsSchema: { item: completable(z.string(), () => ['red']) } }, ({ item }) => ({
          messages: [{ role: 'user', content: { type: 'text', text: context.shop + ' ' + item } }],
        }));
      }
      return sdk;
    },
  });
  const scope = { context: { shop: 'Paris' } };
  const client = await connect(t, endpoint, scope, { pin: '2026-07-28' });
  const uri = 'shop://local/name';
  const resources = await client.request({ method: 'resources/list', params: {} });
  assert.deepEqual(
    resources.resources.map(r => r.uri),
    [uri],
  );
  assert.equal((await client.listResources({ cursor: resources.nextCursor })).resources[0].uri, 'shop://local/help');
  await assert.rejects(client.readResource({ uri: 'shop://local/absent/item' }), { code: -32602 });
  const first = await client.request({ method: 'tools/list', params: {} });
  assert.deepEqual(
    first.tools.map(t => t.name),
    ['stock'],
  );
  assert.equal((await client.listTools({ cursor: first.nextCursor })).tools[0].name, 'constructor');
  await assert.rejects(client.listTools({ cursor: 'invalid' }), { code: -32602 });
  assert.equal((await call(client, 'constructor')).structuredContent, 2);
  assert.equal((await client.readResource({ uri })).contents[0].text, 'Paris');
  const [{ uriTemplate }] = (await client.listResourceTemplates()).resourceTemplates;
  assert.equal((await client.readResource({ uri: 'shop://local/red' })).contents[0].text, 'Paris red');
  const [{ name }] = (await client.listPrompts()).prompts;
  for (const ref of [
    { type: 'ref/prompt', name },
    { type: 'ref/resource', uri: uriTemplate },
  ]) {
    const { completion } = await client.complete({ ref, argument: { name: 'item', value: 'r' } });
    assert.deepEqual(completion.values, ['red']);
  }
  assert.equal((await client.getPrompt({ name, arguments: { item: 'red' } })).messages[0].content.text, 'Paris red');
  assert.equal((await call(client, 'stock')).structuredContent, null);
  scope.context = {};
  await assert.rejects(client.readResource({ uri }));
  await assert.rejects(client.getPrompt({ name, arguments: { item: 'red' } }));
  await assert.rejects(call(client, 'stock'), /Unknown tool/);
});

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('bounded UTF-8 results ' + (mode.pin ?? mode), async t => {
    let writes = 0;
    const big = '€'.repeat(47);
    const tools = {
      stock: read(() => ({ big })),
      reserve: tool({
        enabled: true,
        kind: ToolKind.Action,
        inputSchema,
        description: 'Reserve',
        approval: 'not_required',
        execute: () => ++writes,
        toModelOutput: () => ({ big }),
      }),
    };
    const options = { name: 'shop', version: '1', tools };
    assert.throws(() => createMcpServer({ ...options, maxResultBytes: 255 }));
    const client = await connect(t, createMcpServer({ ...options, maxResultBytes: 256 }), { context: {} }, mode);
    const r = await call(client, 'stock');
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /smaller page/);
    const a = await call(client, 'reserve');
    assert.deepEqual(a.structuredContent, { status: 'completed', outputOmitted: true });
    for (const response of [a, r]) assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 256);
    assert.equal(writes, 1);
  });
  test('one portable catalog for ' + (mode.pin ?? mode), async t => {
    let writes = 0;
    const tools = {
      stock: read(
        ({ wine }, { context }) => ({ wine, count: context.count }),
        ctx => !ctx.disabled,
      ),
      reserve: tool({
        kind: ToolKind.Action,
        enabled: ctx => !ctx.readOnly,
        title: 'Reserve wine',
        description: 'Reserve',
        inputSchema,
        approval: (_, { context }) => (context.requiresApproval ? 'required' : 'not_required'),
        preview,
        execute: () => ({ secret: 'private id', count: ++writes }),
        toModelOutput: ({ count }) => ({ count, status: 'wrong' }),
      }),
      propose: tool({ enabled: ctx => !ctx.readOnly, kind: ToolKind.Proposal, description: 'Propose', inputSchema }),
    };
    const serverInfo = {
      name: 'shop',
      version: '1',
      title: 'ワイン管理',
      description: 'Manage wine inventory',
      websiteUrl: 'https://shop.example/',
      icons: [{ src: 'https://shop.example/shop.png', sizes: ['48x48'] }],
    };
    const server = createMcpServer({
      ...serverInfo,
      tools,
      annotations: {
        reserve: {
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
          icons: [{ src: 'https://shop.example/wine.png' }],
          _meta: { 'shop.example/category': 'wine' },
        },
      },
    });
    const scope = { context: { count: 4, requiresApproval: true } };
    const client = await connect(t, server, scope, mode);
    const { tools: list } = await client.listTools();
    assert.deepEqual(client.getServerVersion(), serverInfo);
    assert.deepEqual(
      list.map(t => t.name),
      Object.keys(tools),
    );
    assert.deepEqual(
      list.map(t => t.annotations.readOnlyHint),
      [true, false, true],
    );
    assert.equal(list[1].title, 'Reserve wine');
    assert.deepEqual(list[1].icons, [{ src: 'https://shop.example/wine.png' }]);
    assert.deepEqual(list[1]._meta, { 'shop.example/category': 'wine' });
    assert.deepEqual(list[1].annotations, {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    assert.deepEqual(list[0].inputSchema.required, ['wine']);
    assert.deepEqual((await call(client, 'stock')).structuredContent, { wine: 'red', count: 4 });
    assert.deepEqual((await call(client, 'propose')).structuredContent, { status: 'proposed' });
    assert.deepEqual(list[1].inputSchema, list[0].inputSchema);
    const pending = await call(client, 'reserve');
    assert.deepEqual(pending.structuredContent, { status: 'confirmation_required' });
    assert.doesNotMatch(JSON.stringify([list, pending]), /private-version|Reserve red|idempotencyKey/);
    for (const args of [{}, { wine: '' }, { wine: 23 }, { wine: 'red', approved: true }]) {
      const bad = await call(client, 'reserve', args);
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, 'approved' in args ? /Invalid arguments/ : /Invalid arguments.*wine/);
      assert.doesNotMatch(JSON.stringify(bad), /private/);
    }
    assert.equal(writes, 0);
    scope.context = { requiresApproval: false };
    const result = await call(client, 'reserve');
    assert.deepEqual(result.structuredContent, { status: 'completed', count: 1 });
    assert.doesNotMatch(JSON.stringify(result), /private|wrong|secret/);
    scope.context.readOnly = true;
    assert.deepEqual(
      (await client.listTools()).tools.map(t => t.name),
      ['stock'],
    );
    for (const name of ['reserve', 'missing', 'constructor']) {
      await assert.rejects(call(client, name), err => err.code === -32602 && err.message.includes('Unknown tool'));
    }
    scope.context.disabled = true;
    assert.deepEqual((await client.listTools()).tools, []);
    assert.equal(writes, 1);
  });
}

test('concurrent requests snapshot their own allowed tools and service context', async t => {
  const tools = {
    stock: read(async (_, { context }) => {
      await Promise.resolve();
      return context.tenant;
    }),
    other: read(
      () => false,
      ctx => ctx.tenant === 'second',
    ),
  };
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const a = { context: { tenant: 'first' } };
  const b = { context: { tenant: 'second' } };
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
    one.tools.map(t => t.name),
    ['stock'],
  );
  assert.deepEqual(
    two.tools.map(t => t.name),
    ['stock', 'other'],
  );
  assert.equal((await call(second, 'other')).content[0].text, 'false');
});

test('modern clients can inspect the validated public output before calling', async t => {
  const tree = z.object({
    id: z.int(),
    get next() {
      return tree.optional();
    },
  });
  const tools = {
    stock: tool({
      enabled: true,
      kind: 'read',
      description: 'Stock',
      inputSchema,
      outputSchema: z.object({ quantity: z.int() }),
      execute: () => ({ quantity: 12, secret: 'private' }),
    }),
    counts: tool({
      enabled: true,
      kind: 'read',
      description: 'Counts',
      inputSchema,
      outputSchema: z.array(z.int()),
      execute: () => [1, 2],
    }),
    reserve: tool({
      enabled: true,
      kind: 'action',
      approval: 'not_required',
      description: 'Reserve',
      inputSchema,
      execute: () => ({ id: 1, secret: 'private' }),
      toModelOutput: ({ id }) => ({ id }),
      outputSchema: z.object({ id: z.int() }),
    }),
    copy: tool({
      enabled: true,
      kind: 'action',
      approval: 'not_required',
      description: 'Copy',
      inputSchema,
      execute: () => ({ id: 1, next: { id: 2 } }),
      toModelOutput: value => value,
      outputSchema: tree,
    }),
  };
  const client = await connect(
    t,
    createMcpServer({ name: 'shop', version: '1', tools }),
    { context: {} },
    { pin: '2026-07-28' },
  );
  const {
    tools: [stock, counts, reserve, copy],
  } = await client.listTools();
  assert.equal(copy.outputSchema, undefined);
  assert.deepEqual((await call(client, 'copy')).structuredContent, {
    id: 1,
    next: { id: 2 },
    status: 'completed',
  });
  assert.equal(stock.outputSchema.properties.quantity.type, 'integer');
  assert.equal(counts.outputSchema.type, 'array');
  assert.match(JSON.stringify(reserve.outputSchema), /confirmation_required/);
  assert.deepEqual((await call(client, 'stock')).structuredContent, { quantity: 12 });
  const values = await call(client, 'counts');
  assert.deepEqual(values.structuredContent, [1, 2]);
  assert.equal(values.content[0].text, '[1,2]');
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed', id: 1 });
});

test('a stock lookup never returns a malformed result and a completed reservation stays final', async t => {
  let writes = 0;
  const tools = {
    stock: tool({
      enabled: true,
      kind: 'read',
      description: 'Stock',
      inputSchema,
      outputSchema: z.looseObject({ quantity: z.unknown() }),
      execute: ({ wine }) =>
        wine === 'red' ? { quantity: undefined } : { quantity: 1, toJSON: () => ({ private: 'internal' }) },
    }),
    reserve: tool({
      enabled: true,
      kind: 'action',
      approval: 'not_required',
      description: 'Reserve',
      inputSchema,
      execute: () => ++writes,
      toModelOutput: () => ({ id: 'internal' }),
      outputSchema: z.object({ id: z.string().meta({ pattern: '^public-' }) }),
    }),
  };
  const client = await connect(
    t,
    createMcpServer({ name: 'shop', version: '1', tools }),
    { context: {} },
    { pin: '2026-07-28' },
  );
  const list = await client.listTools();
  assert.ok(list.tools.every(tool => tool.outputSchema));
  for (const wine of ['red', 'white']) {
    const response = await call(client, 'stock', { wine });
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(response), /internal/);
  }
  const receipt = await call(client, 'reserve');
  assert.deepEqual(receipt.structuredContent, { status: 'completed', outputOmitted: true });
  assert.doesNotMatch(JSON.stringify(receipt), /internal/);
  assert.equal(writes, 1);
});

test('numeric schema differences cannot hide a successful write or block a valid decimal', async t => {
  let writes = 0;
  const tools = {
    price: tool({
      enabled: true,
      kind: 'read',
      description: 'Price',
      inputSchema,
      outputSchema: z.number().multipleOf(0.1),
      execute: () => 0.3,
    }),
    reserve: tool({
      enabled: true,
      kind: 'action',
      approval: 'not_required',
      description: 'Reserve',
      inputSchema,
      execute: () => ++writes,
      toModelOutput: () => ({ quantity: 1.00000001 }),
      outputSchema: z.object({ quantity: z.number().meta({ multipleOf: 1 }) }),
    }),
  };
  const client = await connect(
    t,
    createMcpServer({ name: 'shop', version: '1', tools }),
    { context: {} },
    { pin: '2026-07-28' },
  );
  const list = await client.listTools();
  assert.ok(list.tools[1].outputSchema);
  assert.deepEqual((await call(client, 'reserve')).structuredContent, {
    status: 'completed',
    outputOmitted: true,
  });
  assert.equal(writes, 1);
  assert.equal((await call(client, 'price')).structuredContent, 0.3);
});

test('elicitation only requests a fresh check of an independent host approval', async t => {
  let decision = 'decline',
    receipt,
    writes = 0,
    prompts = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    title: 'Wine reservation',
    description: 'Reserve',
    approval: 'required',
    preview,
    inputSchema,
    execute: () => ++writes,
  });
  const server = createMcpServer({ name: 'shop', version: '1', tools: { reserve } });
  const client = new Client(
    { name: 'test', version: '1' },
    {
      versionNegotiation: { mode: { pin: '2026-07-28' } },
      capabilities: { elicitation: { form: {} } },
    },
  );
  t.after(() => client.close());
  client.setRequestHandler('elicitation/create', async ({ params }) => {
    prompts++;
    assert.match(params.message, /Wine reservation/);
    assert.doesNotMatch(JSON.stringify(params), /private-version|Reserve red/);
    if (decision === 'decline') return { action: 'decline' };
    if (decision === 'approved') receipt = preview({ wine: 'red' });
    return { action: 'accept', content: { recheck: true } };
  });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      fetch: (u, init) =>
        server.handle(new Request(u, init), {
          context: {},
          async consumeApproval(_, __, current) {
            if (!isDeepStrictEqual(current, receipt)) return;
            receipt = undefined;
            return 'one-use';
          },
        }),
    }),
  );
  assert.equal((await call(client, 'reserve')).isError, true);
  decision = 'unapproved';
  assert.equal((await call(client, 'reserve')).structuredContent.status, 'confirmation_required');
  assert.equal(writes, 0);
  decision = 'approved';
  assert.equal((await call(client, 'reserve')).structuredContent.status, 'completed');
  assert.deepEqual([prompts, writes], [3, 1]);
});

test(
  'SDK transports share authorized tools, header checks, media and change notifications',
  { timeout: 10000 },
  async t => {
    let reads = 0;
    const tools = {
      stock: tool({
        enabled: true,
        kind: 'read',
        description: 'Stock',
        inputSchema: z.object({ wine: z.string().meta({ 'x-mcp-header': 'wine' }) }),
        title: 'Check inventory',
        async execute({ wine }, { progress }) {
          reads++;
          await progress?.('lookup', 'private detail');
          return { wine };
        },
      }),
      constructor: read(() => 2),
    };
    const info = { name: 'shop', version: '1' };
    const app = createMcpServer({ ...info, tools });
    const handler = createMcpHandler(() => {
      const sdk = new McpServer(info);
      sdk.server.registerCapabilities({ tools: { listChanged: true } });
      app.register(sdk, { context: {} });
      sdk.server.use('tools/call', async (request, ctx, next) => {
        const value = await next(request, ctx);
        return {
          ...value,
          content: [...value.content, { type: 'image', data: 'AQ==', mimeType: 'image/png' }],
          _meta: { 'shop.example/source': 'inventory' },
        };
      });
      return sdk;
    });
    t.after(() => handler.close());
    let mismatch = false;
    const client = await connect(
      t,
      {
        handle(request) {
          if (request.headers.get('mcp-method') === 'tools/call' && request.headers.get('mcp-name') === 'stock') {
            assert.equal(request.headers.get('mcp-param-wine'), 'red');
            if (mismatch) request.headers.set('mcp-param-wine', 'blue');
          }
          return handler.fetch(request);
        },
      },
      {},
      { pin: '2026-07-28' },
    );
    const listed = await client.listTools();
    assert.equal(listed.tools[0].inputSchema.properties.wine['x-mcp-header'], 'wine');
    const plain = await call(client, 'constructor');
    assert.equal(plain.structuredContent, 2);
    assert.equal(plain.content[1].type, 'image');
    assert.equal(plain._meta['shop.example/source'], 'inventory');
    const updates = [];
    const result = await client.callTool(
      { name: 'stock', arguments: { wine: 'red' } },
      { onprogress: update => updates.push(update) },
    );
    assert.deepEqual(updates, [{ progress: 1, message: 'Check inventory' }]);
    assert.equal(result.content[1].type, 'image');
    assert.equal(result._meta['shop.example/source'], 'inventory');
    mismatch = true;
    await assert.rejects(call(client, 'stock'));
    assert.equal(reads, 1);
    const changed = Promise.withResolvers();
    client.setNotificationHandler('notifications/tools/list_changed', () => changed.resolve());
    const subscription = await client.listen({ toolsListChanged: true });
    handler.notify.toolsChanged();
    await changed.promise;
    await subscription.close();
  },
);

test('reject invalid MCP names and header declarations before clients discover the tool', () => {
  function register(name, fields) {
    return createMcpServer({
      name: 'shop',
      version: '1',
      tools: {
        [name]: tool({
          enabled: true,
          kind: 'read',
          description: 'Echo',
          inputSchema: z.strictObject(fields),
          execute: args => args,
        }),
      },
    });
  }
  for (const name of ['bad name', 'a'.repeat(129)]) assert.throws(() => register(name, {}), /tool name/i);
  const region = z.string().meta({ 'x-mcp-header': 'Region' });
  register('app.echo', { 'x-mcp-header': z.string(), route: z.object({ region }) });
  for (const fields of [
    { value: z.string().meta({ 'x-mcp-header': 'not a header' }) },
    { region, other: z.boolean().meta({ 'x-mcp-header': 'region' }) },
    { value: z.number().meta({ 'x-mcp-header': 'Cost' }) },
    { regions: z.array(region) },
  ])
    assert.throws(() => register('app.echo', fields), /x-mcp-header.*app.echo/);
});

test('a call over quota never consumes approval or dispatches', async t => {
  let approvals = 0,
    writes = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema,
    approval: 'required',
    preview,
    execute: () => ++writes,
  });
  const server = createMcpServer({ name: 'shop', version: '1', tools: { reserve }, maxCallsPerSecond: 1 });
  const client = await connect(
    t,
    server,
    {
      context: {},
      consumeApproval: async () => 'receipt-' + ++approvals,
    },
    { pin: '2026-07-28' },
  );
  assert.equal((await call(client, 'reserve')).structuredContent.status, 'completed');
  const denied = await call(client, 'reserve');
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /rate limit/i);
  assert.deepEqual([approvals, writes], [1, 1]);
});

test('errors stay private and failed projections never replay a write', async t => {
  let calls = 0;
  function fail() {
    throw Error('private error');
  }
  const tools = {
    broken: read(fail),
    empty: read(() => undefined),
    invalidNumber: read(() => ({ amount: NaN })),
    reserve: tool({
      enabled: true,
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: 'not_required',
      execute: () => ({ id: ++calls }),
      toModelOutput: fail,
    }),
  };
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools }), {
    context: {},
  });
  for (const name of ['broken', 'empty', 'invalidNumber']) {
    const response = await call(client, name);
    assert.equal(response.isError, true);
    assert.doesNotMatch(JSON.stringify(response), /private|Invalid arguments/);
  }
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed' });
  assert.equal(calls, 1);
});

test('rejects foreign origins and obsolete access lists before dispatch', async () => {
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools: {},
    allowedOrigins: ['https://shop.example'],
  });
  const request = origin => new Request(url, { headers: { origin } });
  assert.equal((await server.handle(request('https://shop.example.evil'), { context: {} })).status, 403);
  assert.equal((await server.handle(request('https://shop.example'), { context: {}, allowedTools: [] })).status, 403);
  assert.equal((await server.handle(request('https://shop.example'), { context: {}, scopes: undefined })).status, 403);
  assert.equal((await server.handle(request('https://shop.example'), { context: {} })).status, 405);
});

test('cancellation during preview prevents an otherwise automatic write', async () => {
  let started,
    writes = 0;
  const ready = new Promise(resolve => {
    started = resolve;
  });
  const tools = {
    reserve: tool({
      enabled: true,
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: 'not_required',
      preview: (input, { abortSignal }) =>
        new Promise(resolve => {
          abortSignal.addEventListener('abort', () => resolve(preview(input)), { once: true });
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
    { context: {} },
  );
  const signal = await Promise.race([
    ready,
    pending.then(response => response.clone().text()).then(() => assert.fail('Call completed before preview')),
  ]);
  controller.abort();
  assert.equal(signal.aborted, true);
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
});

test('list describes input before defaults and transforms, call parses it once', async t => {
  let parses = 0;
  const stock = tool({
    enabled: true,
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.strictObject({
      wine: z.string().transform(value => {
        parses++;
        return value.toUpperCase();
      }),
      quantity: z.number().default(1),
    }),
    execute: args => args,
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { stock } }), {
    context: {},
  });
  const {
    tools: [entry],
  } = await client.listTools();
  assert.deepEqual(entry.inputSchema.required, ['wine']);
  assert.equal(entry.inputSchema.properties.wine.type, 'string');
  assert.deepEqual((await call(client, 'stock')).structuredContent, { wine: 'RED', quantity: 1 });
  assert.equal(parses, 1);
});

test('authenticated MCP rechecks grants and revocation on every list and call', async t => {
  const { createAuth } = await import('@agent-inside/auth');
  let record;
  let scopes = ['inventory.read', 'tokens.issue'];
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
      scopes,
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
    tools: createToolCatalog({
      stock: {
        scopes: ['inventory.read'],
        tool: tool({
          enabled: true,
          kind: ToolKind.Read,
          inputSchema,
          description: 'Stock',
          execute(_, { context }) {
            calls++;
            return { subject: context.subject, scopeId: context.scopeId };
          },
        }),
      },
      hidden: {
        scopes: ['inventory.write'],
        tool: tool({
          enabled: true,
          kind: ToolKind.Read,
          inputSchema,
          description: 'Hidden',
          execute() {
            throw Error('hidden');
          },
        }),
      },
    }),
  });
  const override = { context: { subject: 'bob' } };
  assert.equal((await server.handle(new Request(url), override)).status, 401);
  const client = await connect(t, {
    handle(request) {
      request.headers.set('authorization', 'Bearer ' + secret);
      return server.handle(request, override);
    },
  });
  assert.deepEqual(
    (await client.listTools()).tools.map(t => t.name),
    ['stock'],
  );
  assert.match(JSON.stringify(await call(client, 'stock')), /shop\/alice/);
  scopes = ['inventory.write'];
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(call(client, 'stock'));
  assert.equal(calls, 1);
  await auth.tokens.revoke(principal, id);
  assert.equal((await server.handle(new Request(url, { headers: { authorization: 'Bearer ' + secret } }))).status, 401);
});

test('a non-serializable result cannot become an empty successful MCP result or leak private facts', async t => {
  const evidence = {
    privateStock: 12,
    toJSON() {
      throw new TypeError('private prompt');
    },
  };
  const tools = {
    draft: read(() => evidence),
    nested: read(() => ({ value: evidence })),
    stock: read(() => ({ stock: 12 })),
  };
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const client = await connect(t, server, { context: {} });
  for (const name of ['draft', 'nested']) {
    const response = await call(client, name);
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent, undefined);
    assert.deepEqual(response.content, [{ type: 'text', text: 'Tool execution failed.' }]);
  }
  assert.deepEqual((await call(client, 'stock')).structuredContent, { stock: 12 });
});

test('manual grants never cross between protected and unmarked operations', async t => {
  const calls = [];
  const server = createMcpServer({
    name: 'store',
    version: '1',
    tools: {
      stock: read(() => calls.push('stock')),
      ...createToolCatalog({
        price: {
          scopes: ['price.read'],
          tool: tool({
            enabled: true,
            kind: ToolKind.Read,
            description: 'Price',
            inputSchema,
            execute: () => calls.push('price'),
          }),
        },
      }),
    },
  });
  for (const [grant, visible, hidden] of [
    [{}, 'stock', 'price'],
    [{ scopes: ['price.read'] }, 'price', 'stock'],
  ]) {
    const client = await connect(t, server, { context: {}, ...grant });
    assert.deepEqual(
      (await client.listTools()).tools.map(tool => tool.name),
      [visible],
    );
    await assert.rejects(call(client, hidden), err => err.code === -32602);
    await call(client, visible);
  }
  assert.deepEqual(calls, ['stock', 'price']);
});

test('the existing shop operation validates input and checks access over MCP', async t => {
  const calls = [];
  const tools = {
    stock: tool({
      enabled: true,
      kind: 'read',
      description: 'Stock',
      inputSchema: inputSchema.extend({ shop: z.string().min(1) }),
      execute({ shop, ...args }, { context }) {
        if (shop !== context.shop) return 'Wrong shop';
        calls.push(args);
        return { quantity: 12 };
      },
    }),
  };
  const server = createMcpServer({ tools, name: 'shop', version: '1' });
  const client = await connect(t, server, { context: { shop: 'north' } });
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

test('a shared catalog isolates read-only and write connections', async t => {
  const writes = [];
  const order = tool({
    enabled: ctx => ['order', 'stock.write'].every(n => ctx.grants.includes(n)),
    kind: 'action',
    description: 'Order',
    inputSchema,
    approval: 'not_required',
    async execute(input, { context, idempotencyKey }) {
      writes.push([context.user, idempotencyKey, input.wine]);
    },
  });
  const catalog = createToolCatalog(
    { order: { tool: order } },
    {
      async authorize(_, { wine }) {
        if (wine !== 'red') throw Error('Not available for ordering');
      },
    },
  );
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const grants = ['order', 'stock.write'];
  const reader = await connect(t, server, { user: 'A', grants });
  const writer = await connect(
    t,
    { handle: (req, ctx) => server.handle(req, ctx, async () => 'receipt') },
    { user: 'B', grants },
  );
  assert.deepEqual((await reader.listTools()).tools, []);
  assert.deepEqual(
    (await writer.listTools()).tools.map(t => t.name),
    ['order'],
  );
  await assert.rejects(call(reader, 'order'));
  await call(writer, 'order', { wine: 'blue' });
  assert.deepEqual(writes, []);
  await call(writer, 'order');
  assert.deepEqual(writes, [['B', 'receipt', 'red']]);
});

test('a catalog read over 1 MiB remains accessible only while authorized', async t => {
  let allowed = true;
  let data = 'a'.repeat(1080000);
  const report = tool({
    enabled: true,
    kind: 'read',
    description: 'Report',
    inputSchema,
    paginate: true,
    async execute() {
      return { data };
    },
  });
  const catalog = createToolCatalog(
    { report: { tool: report } },
    {
      async authorize() {
        if (!allowed) throw new Error('denied');
      },
    },
  );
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
    enabled: true,
    kind: ToolKind.Action,
    inputSchema,
    description: 'Reserve',
    approval({ wine }) {
      if (wine === 'blue') throw Error('private');
      return 'not_required';
    },
    preview,
    execute() {
      writes++;
      throw Error('private');
    },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { reserve } }), {
    context: {},
  });
  const blocked = await call(client, 'reserve', { wine: 'blue' });
  assert.equal(blocked.content[0].text, 'Tool execution failed.');
  const lost = await call(client, 'reserve');
  assert.equal(lost.isError, true);
  assert.deepEqual(lost.structuredContent, { status: 'outcome_unknown' });
  assert.match(lost.content[0].text, /outcome unknown.*before retrying/);
  assert.deepEqual(JSON.parse(lost.content[1].text), lost.structuredContent);
  assert.doesNotMatch(lost.content[0].text, /private/);
  assert.equal(writes, 1);
});

test('losing permission after approval stops before dispatch', async t => {
  let allowed = true;
  let writes = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema,
    approval: 'not_required',
    async execute() {
      writes++;
    },
  });
  const catalog = createToolCatalog(
    { reserve: { tool: reserve } },
    {
      async authorize() {
        if (!allowed) throw Error('denied');
      },
    },
  );
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const client = await connect(
    t,
    {
      handle: (req, ctx) =>
        server.handle(req, ctx, async () => {
          allowed = false;
          return 'receipt';
        }),
    },
    {},
  );
  const blocked = await call(client, 'reserve');
  assert.equal(blocked.content[0].text, 'Tool execution failed.');
  assert.equal(blocked.structuredContent, undefined);
  assert.equal(writes, 0);
});

test('a catalog write that loses its response reports an unknown outcome', async t => {
  const keys = [];
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema,
    approval: 'not_required',
    async execute(_, { idempotencyKey }) {
      keys.push(idempotencyKey);
      throw Error('lost response');
    },
  });
  const catalog = createToolCatalog(
    { reserve: { tool: reserve } },
    {
      async authorize() {},
    },
  );
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const client = await connect(
    t,
    {
      handle: (req, ctx) => server.handle(req, ctx, async () => 'receipt'),
    },
    {},
  );
  const result = await call(client, 'reserve');
  assert.deepEqual(result.structuredContent, { status: 'outcome_unknown' });
  assert.deepEqual(keys, ['receipt']);
});

test('the catalog resolves the same business date for host reads and MCP', async t => {
  const sales = tool({
    enabled: true,
    kind: 'read',
    description: 'Sales',
    inputSchema: z.strictObject({ date: z.iso.date() }),
    execute: async input => input,
  });
  const catalog = createToolCatalog(
    { sales: { tool: sales } },
    {
      async authorize() {},
      calendar: ctx => ({ today: ctx.today }),
    },
  );
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  for (const today of ['2030-12-31', '2031-01-01']) {
    const ctx = { today };
    const input = { date: 'today' };
    const client = await connect(t, server, ctx);
    assert.deepEqual(await bindTools(catalog.tools)[0].execute(input, catalog.access(ctx)), { date: today });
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
    enabled: true,
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: toStandardJsonSchema(schema),
    approval(args) {
      checked.push(args);
      return args.quantity === 2 ? 'not_required' : 'required';
    },
    preview: ({ quantity }) => ({
      revision: '1',
      summary: 'Reserve bottles',
      changes: { quantity: { after: quantity } },
    }),
    execute(args) {
      checked.push(args);
      return 'private';
    },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { reserve } }), {
    context: {},
  });
  const [offered] = (await client.listTools()).tools;
  assert.equal(offered.inputSchema.properties.bottles.minimum, 1);
  assert.equal(offered.inputSchema.properties.bottles.maximum, 10);
  for (const args of [{ bottles: 0 }, { bottles: 2, unknown: true }])
    assert.equal((await call(client, 'reserve', args)).isError, true);
  assert.deepEqual(checked, []);
  assert.deepEqual((await call(client, 'reserve', { bottles: 1 })).structuredContent, {
    status: 'confirmation_required',
  });
  const result = await call(client, 'reserve', { bottles: 2 });
  assert.deepEqual(checked, [{ quantity: 1 }, { quantity: 2 }, { quantity: 2 }]);
  assert.deepEqual(result.structuredContent, { status: 'completed' });
});

test('validation runs once before paging and failed projections keep writes final', async t => {
  let validations = 0;
  let writes = 0;
  const tools = {
    stock: tool({
      enabled: true,
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema,
      paginate: true,
      execute: () => ({ quantity: '12', private: 'secret' }),
      outputSchema: z.object({ quantity: z.string() }).transform(async ({ quantity }) => {
        validations++;
        return { quantity: Number(quantity) };
      }),
    }),
    reserve: tool({
      enabled: true,
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: 'not_required',
      execute: () => ({ id: ++writes, private: 'secret' }),
      toModelOutput: ({ id }) => ({ id }),
      outputSchema: z.object({ id: z.string() }),
    }),
  };
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools }), {
    context: {},
  });
  assert.deepEqual((await call(client, 'stock')).structuredContent, { quantity: 12 });
  assert.equal(validations, 1);
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed' });
  assert.equal(writes, 1);
});

test('project grants, discovery and dynamic expense approval share one catalog', async t => {
  const ctx = { scopes: ['projects.read'], member: true, limit: 50 };
  let writes = 0;
  let approvals = 0;
  const catalog = createToolCatalog(
    {
      projects: {
        scopes: ['projects.read'],
        tool: tool({
          enabled: ctx => ctx.member,
          kind: 'read',
          inputSchema,
          description: 'List projects',
          async execute() {
            return ['a'];
          },
        }),
      },
      private: {
        tool: tool({
          enabled: ctx => ctx.member,
          kind: 'read',
          inputSchema,
          description: 'Internal',
          async execute() {
            return 'secret';
          },
        }),
      },
      expense: {
        scopes: ['projects.read', 'expenses.submit'],
        tool: tool({
          enabled: ctx => ctx.member,
          kind: 'action',
          approval: 'not_required',
          inputSchema: z.object({ amount: z.number() }),
          description: 'Submit',
          async execute() {
            writes++;
          },
        }),
      },
    },
    {
      grantedScopes: c => c.scopes,

      async authorize(rule, input, c) {
        if (input.amount > c.limit) throw new Error('private business rule');
      },
    },
  );
  const server = createMcpServer({ name: 'projects', version: '1', catalog });
  async function approve() {
    approvals++;
    ctx.limit = 0;
    return 'key';
  }
  const client = await connect(t, { handle: (req, c) => server.handle(req, c, approve) }, ctx);
  const list = async () => (await client.listTools()).tools.map(tool => tool.name);
  assert.deepEqual(await list(), ['projects']);
  assert.deepEqual(visibleNames(catalog, catalog.access(ctx, approve)), await list());
  const expense = () => catalog.inspect('expense', ctx);
  assert.deepEqual(expense(), ['projects.read', 'expenses.submit']);
  await assert.rejects(call(client, 'private'), /Unknown tool/);
  await assert.rejects(call(client, 'expense', { amount: 10 }), /Unknown tool/);
  ctx.scopes.push('expenses.submit');
  assert.deepEqual(await list(), ['projects', 'expense']);
  assert.equal(expense(), undefined);
  assert.ok(!visibleNames(catalog, catalog.access(ctx)).includes('expense'));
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

test('a scoped action loses access when the host withdraws the scope during approval', async () => {
  let scopes = ['expenses.submit'];
  let writes = 0;
  const catalog = createToolCatalog(
    {
      expense: {
        scopes: ['expenses.submit'],
        tool: tool({
          enabled: true,
          kind: 'action',
          approval: 'not_required',
          description: 'Submit',
          inputSchema,
          async execute() {
            writes++;
          },
        }),
      },
    },
    { grantedScopes: () => scopes, async authorize() {} },
  );
  const access = catalog.access({}, async () => {
    scopes = [];
    return 'receipt';
  });
  assert.deepEqual(visibleNames(catalog, access), ['expense']);
  const [expense] = bindTools(catalog.tools);
  await assert.rejects(expense.execute({ wine: 'red' }, access), /disabled/);
  assert.equal(writes, 0);
  assert.deepEqual(
    visibleNames(
      catalog,
      catalog.access({}, async () => 'receipt'),
    ),
    [],
  );
});

test('personal notes need no resource model and normal discovery needs no extra tool', async t => {
  const note = tool({
    enabled: true,
    kind: 'read',
    description: 'Personal notes',
    inputSchema: z.object({}),
    async execute() {
      return ['one'];
    },
  });
  const notes = { tool: note };
  const policy = { async authorize() {} };
  const catalog = createToolCatalog({ notes }, policy);
  const client = await connect(t, createMcpServer({ name: 'notes', version: '1', catalog }), {});
  assert.deepEqual(
    (await client.listTools()).tools.map(x => x.name),
    ['notes'],
  );
  assert.deepEqual((await call(client, 'notes', {})).structuredContent, { result: ['one'] });
  assert.throws(() => createToolCatalog({ notes: { ...notes, scopes: [] } }, policy));
  const scopes = ['notes.read'];
  const restricted = createToolCatalog(
    { notes: { ...notes, scopes } },
    {
      ...policy,
      grantedScopes: context => context.grants,
    },
  );
  scopes.length = 0;
  assert.throws(() => restricted.inspect('notes', {}), /Invalid granted scopes/);
  assert.deepEqual(visibleNames(restricted, restricted.access({ grants: null })), ['notes']);
  const context = { grants: ['notes.read'] };
  const [operation] = bindTools(restricted.tools);
  assert.deepEqual(await operation.execute({}, restricted.access(context)), ['one']);
  context.grants = [];
  assert.deepEqual(visibleNames(restricted, restricted.access(context)), []);
  await assert.rejects(operation.execute({}, restricted.access(context)), /disabled/);
});

test('legacy read-only discovery does not invoke action predicates', async () => {
  const catalog = createToolCatalog(
    {
      write: {
        tool: tool({
          enabled() {
            throw new Error('No approval context');
          },
          kind: 'action',
          approval: 'not_required',
          description: 'Change',
          inputSchema,
          async execute() {},
        }),
      },
    },
    {
      async authorize() {},
    },
  );
  assert.deepEqual(visibleNames(catalog, catalog.access({})), []);
});

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('only registered, denied operations can request OAuth step-up ' + (mode.pin ?? mode), async t => {
    const catalog = createToolCatalog(
      {
        stock: { scopes: ['workspace.read'], tool: read(() => 'ok') },
        update: {
          scopes: ['workspace.write'],
          tool: tool({
            enabled: true,
            kind: 'action',
            approval: 'not_required',
            description: 'Write',
            inputSchema,
            async execute() {
              assert.fail();
            },
          }),
        },
        private: { scopes: ['private'], tool: read(() => assert.fail()) },
      },
      {
        grantedScopes: c => c.scopes,

        async authorize() {},
      },
    );
    const server = createMcpServer({ name: 'scopes', version: '1', catalog });
    const ctx = { scopes: ['workspace.read'] };
    const requests = [];
    const statuses = [];
    const client = await connect(
      t,
      {
        async handle(req) {
          const result = await server.handle(
            req,
            ctx,
            async () => 'ok',
            async name => {
              requests.push(name);
              if (name === 'update') return new Response('Forbidden', { status: 403 });
            },
          );
          statuses.push(result.status);
          return result;
        },
      },
      ctx,
      mode,
    );
    assert.deepEqual(
      (await client.listTools()).tools.map(x => x.name),
      ['stock'],
    );
    await assert.rejects(call(client, 'unknown'), /Unknown tool/);
    await assert.rejects(call(client, 'private'), /Unknown tool/);
    await assert.rejects(call(client, 'update'));
    assert.equal(statuses.at(-1), 403);
    assert.deepEqual(requests, ['private', 'update']);
  });
}

test('a denied operation never replaces completed results in a legacy batch', async () => {
  const catalog = createToolCatalog(
    {
      stock: { tool: read(() => ({ quantity: 12 })) },
      detail: { tool: tool({ enabled: false, kind: 'read', description: 'Detail', execute: assert.fail }) },
    },
    {
      async authorize() {},
    },
  );
  const server = createMcpServer({ name: 'batch', version: '1', catalog });
  const response = await server.handle(
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(
        ['stock', 'detail'].map((name, id) => ({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: { wine: 'red' } },
        })),
      ),
    }),
    {},
    undefined,
    async () => new Response('Forbidden', { status: 403 }),
  );
  assert.equal(response.status, 200);
  const output = await response.text();
  assert.match(output, /quantity/);
  assert.match(output, /Unknown tool/);
});

test('a bearer grant revoked during action approval cannot dispatch a write', async t => {
  let granted = true,
    writes = 0;
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    auth: {
      async authenticate() {
        return { context: {}, accessVersion: '1', scopes: granted ? ['write'] : [] };
      },
    },
    tools: createToolCatalog({
      reserve: {
        scopes: ['write'],
        tool: tool({
          enabled: true,
          kind: 'action',
          description: 'Reserve',
          inputSchema,
          approval() {
            granted = false;
            return 'not_required';
          },
          preview,
          execute() {
            writes++;
            return 1;
          },
        }),
      },
    }),
  });
  const result = await call(await connect(t, server), 'reserve');
  assert.equal(writes, 0);
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /outcome_unknown/);
});

test('a bearer grant revoked during async input validation stops the underlying read', async t => {
  let granted = true,
    reads = 0;
  const stock = tool({
    enabled: true,
    kind: 'read',
    description: 'Stock',
    inputSchema: inputSchema.extend({
      wine: z.string().refine(async () => {
        granted = false;
        return true;
      }),
    }),
    execute: () => ++reads,
  });
  const tools = createToolCatalog({ stock: { tool: stock, scopes: ['read'] } });
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools,
    auth: {
      async authenticate() {
        return { context: {}, accessVersion: '1', scopes: granted ? ['read'] : [] };
      },
    },
  });
  const result = await call(await connect(t, server), 'stock');
  assert.equal(granted, false);
  assert.equal(reads, 0);
  assert.equal(result.isError, true);
});

test('a bearer action that loses its response after dispatch has an unknown outcome', async t => {
  let writes = 0;
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    auth: {
      async authenticate() {
        return { context: {}, accessVersion: '1', scopes: ['write'] };
      },
    },
    tools: createToolCatalog({
      reserve: {
        scopes: ['write'],
        tool: tool({
          enabled: true,
          kind: 'action',
          description: 'Reserve',
          inputSchema,
          approval: 'not_required',
          execute() {
            writes++;
            throw new Error('connection lost');
          },
        }),
      },
    }),
  });
  const result = await call(await connect(t, server), 'reserve');
  assert.equal(writes, 1);
  assert.deepEqual(result.structuredContent, { status: 'outcome_unknown' });
});

test('manual MCP grants consume a single receipt for the normalized input and full preview', async t => {
  const writes = [],
    inspected = [];
  let fee = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.strictObject({ wine: z.string().trim() }),
    approval: 'required',
    preview: input => ({
      ...preview(input),
      changes: { fee: { after: fee } },
      warnings: ['private warning'],
    }),
    execute(input, { context, expectedVersion, idempotencyKey }) {
      writes.push([context.shop, input.wine, expectedVersion, idempotencyKey]);
    },
  });
  const server = createMcpServer({ name: 'shop', version: '1', tools: { reserve } });
  const context = { shop: 'east', user: 'alice' };
  let approved,
    now = 0;
  const approve = () => ({ target: inspected.at(-1), expires: now + 60 });
  const client = await connect(t, server, {
    context,
    async consumeApproval(name, input, current) {
      const target = { ...context, name, input, current };
      inspected.push(target);
      if (!approved || approved.expires <= now || !isDeepStrictEqual(approved.target, target)) return;
      approved = undefined;
      return 'private-key';
    },
  });
  const pending = { status: 'confirmation_required' };
  const run = async () => (await call(client, 'reserve', { wine: ' red ' })).structuredContent;
  assert.deepEqual(await run(), pending);
  assert.deepEqual(inspected, [
    {
      shop: 'east',
      user: 'alice',
      name: 'reserve',
      input: { wine: 'red' },
      current: {
        revision: 'private-version',
        summary: 'Reserve red',
        changes: { fee: { after: 0 } },
        warnings: ['private warning'],
      },
    },
  ]);
  approved = approve();
  context.user = 'bob';
  assert.deepEqual(await run(), pending);
  context.user = 'alice';
  context.shop = 'west';
  assert.deepEqual(await run(), pending);
  context.shop = 'east';
  now = 60;
  assert.deepEqual(await run(), pending);
  approved = approve();
  fee = 3;
  assert.deepEqual(await run(), pending);
  assert.deepEqual(writes, []);
  approved = approve();
  assert.deepEqual(await run(), { status: 'completed' });
  assert.deepEqual(await run(), pending);
  assert.deepEqual(writes, [['east', 'red', 'private-version', 'private-key']]);
});

test('only the bearer authenticator can supply an MCP receipt and grants are checked after consumption', async t => {
  const writes = [];
  let granted = true,
    consumeApproval;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema,
    approval: 'required',
    preview,
    execute(_, { idempotencyKey }) {
      writes.push(idempotencyKey);
    },
  });
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools: createToolCatalog({ reserve: { tool: reserve, scopes: ['write'] } }),
    auth: {
      async authenticate() {
        return { context: {}, accessVersion: '1', scopes: granted ? ['write'] : [], consumeApproval };
      },
    },
  });
  const client = await connect(t, server, { consumeApproval: async () => 'injected' });
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'confirmation_required' });
  consumeApproval = async () => 'trusted';
  assert.deepEqual((await call(client, 'reserve')).structuredContent, { status: 'completed' });
  consumeApproval = async () => {
    granted = false;
    return 'revoked';
  };
  const denied = await call(client, 'reserve');
  assert.equal(denied.isError, true);
  assert.doesNotMatch(JSON.stringify(denied), /outcome_unknown|revoked/);
  assert.deepEqual(writes, ['trusted']);
});

test('a changed MCP preview while the host consumes a receipt requires a new approval', async t => {
  let warnings = [],
    writes = 0,
    consumed = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve',
    inputSchema,
    approval: () => 'required',
    preview: input => ({ ...preview(input), warnings }),
    execute() {
      writes++;
    },
  });
  const server = createMcpServer({ name: 'shop', version: '1', tools: { reserve } });
  const client = await connect(t, server, {
    context: {},
    async consumeApproval() {
      consumed++;
      warnings.push('private warning');
      return 'private-key';
    },
  });
  const result = await call(client, 'reserve');
  assert.deepEqual(result.structuredContent, { status: 'confirmation_required' });
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(consumed, 1);
  assert.equal(writes, 0);
});

test('direct reservation writes recheck bearer access and survive a lost response without a second dispatch', async t => {
  const {
    tool: name,
    input,
    initialPreview,
  } = JSON.parse(readFileSync(new URL('../../../../test/fixtures/tool-contract/approval.v1.json', import.meta.url)));
  const directory = mkdtempSync(join(tmpdir(), 'mcp-receipt-'));
  const path = join(directory, 'host.sqlite');
  let db = new DatabaseSync(path);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE claims (tenant TEXT, member TEXT, key TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE reservations (id TEXT PRIMARY KEY, guests INTEGER, revision TEXT, receipt TEXT UNIQUE)');
  db.prepare('INSERT INTO reservations VALUES (?, ?, ?, NULL)').run(
    input.reservationId,
    initialPreview.changes.guests.before,
    initialPreview.revision,
  );
  const requests = t.mock.method(globalThis, 'fetch', () => {
    throw Error('Unexpected network call');
  });
  const writes = [];
  let receipt, denial, finalCheck;
  const update = tool({
    enabled: true,
    kind: 'action',
    description: 'Update reservation',
    inputSchema: z.strictObject({ reservationId: z.string(), guests: z.number().int() }),
    approval: 'required',
    preview() {
      // The second preview follows consumption, just before the last authorization check.
      if (!receipt) finalCheck = true;
      return initialPreview;
    },
    execute({ reservationId, guests }, { expectedVersion, idempotencyKey }) {
      writes.push(idempotencyKey);
      db.prepare(
        "UPDATE reservations SET guests=?, revision='v2', receipt=? WHERE id=? AND revision=? AND receipt IS NULL",
      ).run(guests, idempotencyKey, reservationId, expectedVersion);
      throw Error('Lost response after commit');
    },
  });
  const server = createMcpServer({
    name: 'restaurant',
    version: '1',
    tools: createToolCatalog({ [name]: { tool: update, scopes: ['write'] } }),
    auth: {
      async authenticate() {
        if (finalCheck && denial) return denial;
        return {
          context: {},
          scopes: ['write'],
          accessVersion: '1',
          async consumeApproval(operation, args, preview) {
            if (operation !== name || !isDeepStrictEqual(args, input) || !isDeepStrictEqual(preview, initialPreview))
              return;
            const key = receipt;
            receipt = undefined;
            if (key === 'approved') db.prepare("INSERT INTO claims VALUES ('shop','alice',?)").run(key);
            return key;
          },
        };
      },
    },
  });
  const client = await connect(t, server);
  const run = () => call(client, name, input);
  for (const invalid of [
    { context: {}, scopes: [] },
    { scopes: ['write'] },
    { context: {}, scopes: ['write'], allowedTools: [] },
  ]) {
    denial = invalid;
    finalCheck = false;
    receipt = 'revoked';
    const result = await run();
    assert.equal(receipt, undefined);
    assert.deepEqual(writes, []);
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /outcome_unknown/);
  }
  denial = undefined;
  receipt = 'approved';
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results.map(result => result.structuredContent.status).sort(), [
    'confirmation_required',
    'outcome_unknown',
  ]);
  assert.deepEqual((await run()).structuredContent, { status: 'confirmation_required' });
  // A later invocation has no request-local state, only the host's durable
  // claim. The caller supplies neither a key nor a new write instruction.
  db.close();
  db = new DatabaseSync(path, { readOnly: true });
  const status = tool({
    enabled: true,
    kind: 'read',
    description: 'Check my reservation change',
    inputSchema: z.strictObject({}),
    execute(_, { context }) {
      const row = db
        .prepare(
          `SELECT guests FROM claims JOIN reservations ON receipt = key
        WHERE tenant = ? AND member = ? AND id = ?`,
        )
        .get(context.tenant, context.member, context.reservation);
      return row ? { status: 'completed', guests: row.guests } : { status: 'unknown' };
    },
  });
  const fresh = createMcpServer({ name: 'restaurant', version: '1', tools: { status } });
  const context = { tenant: 'shop', member: 'bob', reservation: input.reservationId };
  const next = await connect(t, fresh, { context }, { pin: '2026-07-28' });
  const lookup = async () => (await call(next, 'status', {})).structuredContent;
  assert.deepEqual(await lookup(), { status: 'unknown' });
  context.member = 'alice';
  assert.deepEqual(await lookup(), { status: 'completed', guests: input.guests });
  await assert.rejects(call(next, name, input), { code: -32602 });
  assert.deepEqual(writes, ['approved']);
  assert.equal(requests.mock.callCount(), 0);
});

test('a quote-only grant publishes the display schema and cannot commit even with an approval', async t => {
  const { previewOf } = await import('@agent-inside/core/tools');
  let effects = 0;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    inputSchema,
    description: 'Reserve wine',
    approval: 'required',
    preview,
    execute() {
      effects++;
    },
  });
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools: { quote: previewOf(reserve) },
  });
  for (const mode of ['legacy', { pin: '2026-07-28' }]) {
    const client = await connect(
      t,
      server,
      {
        context: {},
        async consumeApproval() {
          effects++;
          return 'private-key';
        },
      },
      mode,
    );
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map(tool => tool.name),
      ['quote'],
    );
    assert.equal(tools[0].annotations.readOnlyHint, true);
    assert.deepEqual(tools[0].outputSchema.required, ['summary', 'changes']);
    const result = await call(client, 'quote');
    assert.deepEqual(result.structuredContent, { summary: 'Reserve red', changes: { red: { after: 1 } } });
    assert.doesNotMatch(JSON.stringify(result), /private-|revision/);
    await assert.rejects(call(client, 'reserve'), { code: -32602 });
  }
  assert.equal(effects, 0);
});

test('after dispatch MCP reconciles the consumed key without resending the write', async t => {
  const writes = [],
    checks = [];
  let key, status;
  const reserve = tool({
    enabled: true,
    kind: 'action',
    description: 'Reserve wine',
    inputSchema,
    approval: 'required',
    preview,
    execute(_, { idempotencyKey }) {
      writes.push(idempotencyKey);
      throw Error('Lost reply');
    },
    reconcile({ idempotencyKey, context }) {
      checks.push([context.shop, idempotencyKey]);
      if (status === 'offline') throw Error('Offline');
      return status;
    },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools: { reserve } }), {
    context: { shop: 'east' },
    async consumeApproval() {
      const receipt = key;
      key = undefined;
      return receipt;
    },
  });
  for (status of ['completed', 'unknown', 'offline', 'not_executed']) {
    key = 'private-' + status;
    const response = await call(client, 'reserve');
    assert.doesNotMatch(JSON.stringify(response), /private-|Lost reply|Offline/);
    if (status === 'completed') assert.equal(response.structuredContent.status, 'completed');
    else if (status === 'not_executed') {
      assert.equal(response.isError, true);
      assert.match(response.content[0].text, /not executed/);
    } else assert.equal(response.structuredContent.status, 'outcome_unknown');
    assert.equal((await call(client, 'reserve')).structuredContent.status, 'confirmation_required');
  }
  assert.deepEqual(writes, ['private-completed', 'private-unknown', 'private-offline', 'private-not_executed']);
  assert.deepEqual(
    checks,
    writes.map(key => ['east', key]),
  );
});

test('deferred catalog writes reconcile inside the current scope only', async () => {
  let allowed = true,
    inside = false;
  const checks = [];
  const catalog = createToolCatalog(
    {
      expense: {
        scopes: ['submit'],
        tool: tool({
          enabled: true,
          kind: 'action',
          approval: 'not_required',
          description: 'Submit',
          inputSchema,
          execute({ wine }) {
            if (wine === 'blue') allowed = false;
            throw Error('Disconnected');
          },
          reconcile({ idempotencyKey }) {
            assert.equal(inside, true);
            checks.push(idempotencyKey);
            return 'completed';
          },
        }),
      },
    },
    {
      grantedScopes: () => (allowed ? ['submit'] : []),

      async authorize() {},
      async scope(_, work) {
        inside = true;
        try {
          return await work();
        } finally {
          inside = false;
        }
      },
    },
  );
  const [expense] = bindTools(catalog.tools);
  function run(wine) {
    return expense.execute(
      { wine },
      catalog.access({}, async () => wine),
    );
  }
  assert.equal((await run('red')).status, 'completed');
  await assert.rejects(run('blue'));
  assert.deepEqual(checks, ['red']);
});

test('catalog previews have independent grants even for immediate writes', async t => {
  let writes = 0;
  const action = {
    kind: 'action',
    approval: 'not_required',
    description: 'Reserve',
    inputSchema,
    preview,
    execute() {
      writes++;
    },
  };
  const reserve = {
    tool: tool({ ...action, enabled: true }),
    scopes: ['write'],
    preview: { enabled: true, scopes: ['view'] },
  };
  const internal = {
    tool: tool({
      enabled: true,
      ...action,
      approval: 'required',
      preview: () => ({ ...preview({ wine: 'red' }), summary: 'Staff only' }),
    }),
    scopes: ['write'],
  };
  const tools = createToolCatalog({ reserve, internal });
  assert.throws(() => createToolCatalog({ preview_reserve: internal, reserve }), /collision/);
  assert.throws(
    () => createToolCatalog({ reserve: { ...reserve, preview: { ...reserve.preview, scopes: [] } } }),
    TypeError,
  );
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const viewer = await connect(t, server, { context: {}, scopes: ['view'] }, { pin: '2026-07-28' });
  const listed = (await viewer.listTools()).tools;
  assert.deepEqual(
    listed.map(x => x.name),
    ['preview_reserve'],
  );
  assert.equal(listed[0].annotations.readOnlyHint, true);
  assert.ok(listed[0].outputSchema.properties.changes);
  const result = await call(viewer, 'preview_reserve');
  assert.deepEqual(result.structuredContent, { summary: 'Reserve red', changes: { red: { after: 1 } } });
  assert.doesNotMatch(JSON.stringify([listed, result]), /private-version|Staff only/);
  for (const name of ['reserve', 'preview_internal'])
    await assert.rejects(call(viewer, name), err => err.code === -32602);
  const writer = await connect(t, server, { context: {}, scopes: ['write'] });
  assert.deepEqual((await writer.listTools()).tools.map(x => x.name).sort(), ['internal', 'reserve']);
  await assert.rejects(call(writer, 'preview_reserve'), err => err.code === -32602);
  const both = await connect(t, server, { context: {}, scopes: ['view', 'write'] });
  const descriptions = Object.fromEntries((await both.listTools()).tools.map(x => [x.name, x.description]));
  assert.match(descriptions.preview_reserve, /call reserve directly/);
  assert.match(descriptions.reserve, /No prior preview/);
  assert.doesNotMatch(descriptions.reserve, /confirmation|approval/);
  assert.deepEqual((await viewer.listTools()).tools, listed);
  assert.doesNotMatch(listed[0].description, /call reserve directly/);
  assert.equal((await writer.listTools()).tools.find(x => x.name === 'reserve').description, 'Reserve');
  assert.equal(writes, 0);
});

test('availability is request-local and never widens MCP grants', async t => {
  let calls = 0;
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema,
    enabled: ({ staff, restricted }) => staff && !restricted,
    execute: () => ++calls,
  });
  const server = createMcpServer({ name: 'shop', version: '1', tools: { stock } });
  const client = (staff, restricted = false) => connect(t, server, { context: { staff, restricted } });
  const [guest, member, restricted] = await Promise.all([client(false), client(true), client(true, true)]);
  for (const denied of [guest, restricted]) {
    assert.deepEqual((await denied.listTools()).tools, []);
    await assert.rejects(call(denied, 'stock'), /Unknown tool/);
  }
  assert.deepEqual(
    (await member.listTools()).tools.map(t => t.name),
    ['stock'],
  );
  await call(member, 'stock');
  assert.equal(calls, 1);
});

test('an unavailable action and its derived preview stay hidden despite matching grants', async t => {
  const tools = createToolCatalog({
    reserve: {
      tool: tool({
        kind: 'action',
        description: 'Reserve',
        inputSchema,
        enabled: false,
        approval: 'required',
        preview,
        execute: () => assert.fail('disabled'),
      }),
      scopes: ['write'],
      preview: { enabled: false, scopes: ['read'] },
    },
  });
  const client = await connect(t, createMcpServer({ name: 'shop', version: '1', tools }), {
    context: {},
    scopes: ['read', 'write'],
  });
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(call(client, 'preview_reserve'), /Unknown tool/);
});

test('a venue change during validation stops a call even when the tool list is unchanged', async t => {
  let venue = 'north';
  let reads = 0;
  const stock = tool({
    kind: ToolKind.Read,
    enabled: ctx => ctx.staff,
    description: 'Read stock',
    inputSchema: z.object({ wine: z.string() }).transform(args => {
      venue = 'south';
      return args;
    }),
    execute() {
      reads++;
      return 'private';
    },
  });
  const server = createMcpServer({
    name: 'shop',
    version: '1',
    tools: createToolCatalog({ stock: { tool: stock, scopes: ['read'] } }),
    auth: {
      async authenticate() {
        return { context: { venue, staff: true }, accessVersion: venue, scopes: ['read'] };
      },
    },
  });
  const client = await connect(t, server);
  assert.deepEqual(
    (await client.listTools()).tools.map(t => t.name),
    ['stock'],
  );
  const denied = await call(client, 'stock');
  assert.equal(denied.isError, true);
  assert.equal(venue, 'south');
  assert.equal(reads, 0);
});

test('a viewer can use a published preview without discovering or dispatching the action', async t => {
  let writes = 0;
  const reserve = tool({
    kind: ToolKind.Action,
    enabled: ctx => ctx.canWrite,
    description: 'Reserve',
    inputSchema,
    approval: 'required',
    preview,
    execute() {
      writes++;
    },
  });
  const tools = createToolCatalog({ reserve: { tool: reserve, preview: { enabled: ctx => ctx.canView } } });
  const server = createMcpServer({ name: 'shop', version: '1', tools });
  const client = await connect(t, server, {
    context: { canWrite: false, canView: true },
  });
  const { tools: listed } = await client.listTools();
  assert.deepEqual(
    listed.map(t => t.name),
    ['preview_reserve'],
  );
  assert.equal((await call(client, 'preview_reserve')).structuredContent.summary, 'Reserve red');
  await assert.rejects(call(client, 'reserve'), /Unknown tool/);
  assert.equal(writes, 0);
});

function visibleNames(catalog, { context }) {
  return bindTools(catalog.tools)
    .filter(entry => entry.enabled(context))
    .map(entry => entry.name);
}

test('only a visible read missing a delegated scope can request step-up', async () => {
  const catalog = createToolCatalog(
    {
      stock: { tool: read(assert.fail, ctx => ctx.member), scopes: ['stock.read'] },
    },
    { grantedScopes: () => [], async authorize() {} },
  );
  const server = createMcpServer({ name: 'shop', version: '1', catalog });
  const requested = [];
  function run(name, member, batch = false) {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { wine: 'red' } } };
    return server.handle(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify(batch ? [call, { ...call, id: 2 }] : call),
      }),
      { member },
      undefined,
      async tool => {
        requested.push(tool);
        return new Response(null, { status: 403 });
      },
    );
  }
  assert.equal((await run('stock', true)).status, 403);
  await run('stock', false);
  await run('other', true);
  await run('stock', true, true);
  assert.deepEqual(requested, ['stock']);
});
