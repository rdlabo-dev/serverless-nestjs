import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { tool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth, principal } from '../examples/typescript/support/local-auth.mjs';
import { Scope, tools } from '../examples/typescript/support/staff.mjs';
import { inventoryScreen, history } from '../examples/typescript/screen.mjs';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { actionSdk, lockedStore } from '../sdk/typescript/core/test/action-fixture.mjs';

test('the first offline lookup gives chat and MCP the same availability', () => {
  const output = execFileSync(process.execPath, ['examples/typescript/tables.mjs'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(output.trim(), 'Chat: 7 pm or 8 pm\nMCP: 7 pm or 8 pm');
});

test('chat and MCP use the current listener’s library on each request', () => {
  const output = execFileSync(process.execPath, ['examples/typescript/music.mjs'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  });
  assert.deepEqual(output.trim().split(/\r?\n/), [
    'Mia | Chat: Midnight Train | MCP: Midnight Train',
    'Leo | Chat: Paper Planes | MCP: Paper Planes',
  ]);
});

test('a second permissioned read works offline without changing the model or MCP handler', () => {
  const output = execFileSync(process.execPath, ['examples/typescript/shared.mjs', 'shortage'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  });
  const expected = JSON.stringify({ sku: 'red', missing: 8 });
  assert.equal(output.trim(), 'Chat: ' + expected + '\nMCP: ' + expected);
});

const ownerScope = { scope: [principal.tenantId, principal.userId] };
async function setup(t, confirmation = false, skuSchema = z.string()) {
  const writes = [],
    log = [];
  let active = true;
  const auth = localAuth(
    async owner => {
      assert.deepEqual(owner, principal);
      return {
        context: { shop: owner.tenantId, active },
        scopes: active ? ['stock.write', 'tokens.issue'] : [],
        credentialVersion: 'membership',
        accessVersion: active ? '1' : '2',
      };
    },
    (ctx, scopes) => ({ ...ctx, active: ctx.active && scopes.includes('stock.write') }),
  );
  const tools = {
    reserve: tool({
      enabled: ctx => ctx.active,
      kind: ToolKind.Action,
      description: 'Reserve stock',
      inputSchema: z.strictObject({ sku: skuSchema }),
      approval: confirmation ? 'required' : 'not_required',
      preview: () => ({ summary: 'Reserve red', revision: '1', changes: {} }),
      execute({ sku }, { context }) {
        writes.push([context.shop, sku]);
        return { count: 11, privateId: 'never-publish' };
      },
      reply: ({ count }) => `Reserved. ${count} remain.`,
      toModelOutput: ({ count }) => ({ remainingStock: count }),
    }),
  };
  const agent = createAgent({ model: aiSdk(actionSdk(log)), tools }).threads(
    { conversations: lockedStore() },
    { version: '1' },
  );
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth });
  const client = await connect(mcp, auth, ['stock.write']);
  t.after(() => client.close());
  const call = () => client.callTool({ name: 'reserve', arguments: { sku: 'red' } });
  return {
    agent,
    settings: { context: async () => ({ shop: principal.tenantId, active }) },
    operation: bindTools(tools)[0],
    client,
    call,
    writes,
    log,
    revoke() {
      active = false;
    },
  };
}

test('one protected action supplies a user receipt and a separate MCP projection', async t => {
  const { agent, settings, call, writes, log } = await setup(t);
  const turn = await agent.run('Reserve red', { ...ownerScope, ...settings });
  assert.equal(turn.finishReason, 'completed');
  assert.equal(turn.text, 'Reserved. 11 remain.');
  assert.doesNotMatch(JSON.stringify(log), /remainingStock|11 remain/);
  assert.equal(writes.length, 1);
  const result = await call();
  assert.deepEqual(result.structuredContent, { status: 'completed', remainingStock: 11 });
  assert.doesNotMatch(JSON.stringify([turn, log, result]), /never-publish/);
  assert.deepEqual(writes, [
    ['shop', 'red'],
    ['shop', 'red'],
  ]);
});

test('MCP cannot consume a pending chat confirmation', async t => {
  const { agent, settings, call, writes } = await setup(t, true);
  const thread = agent.startThread(ownerScope);
  const turn = await thread.run('Reserve red', settings);
  assert.equal(turn.finishReason, 'interrupted');
  assert.deepEqual((await call()).structuredContent, { status: 'confirmation_required' });
  assert.equal(writes.length, 0);
  const decision = { interruptId: turn.interrupt.interruptId, approved: true };
  assert.equal((await thread.resume(decision, settings)).finishReason, 'completed');
  await thread.resume(decision, settings);
  assert.deepEqual(writes, [['shop', 'red']]);
});

test('permission removal hides a listed MCP tool and blocks the pending chat write', async t => {
  const { agent, settings, client, call, writes, revoke } = await setup(t, true);
  const thread = agent.startThread(ownerScope);
  const turn = await thread.run('Reserve red', settings);
  assert.equal(turn.finishReason, 'interrupted');
  assert.deepEqual(
    (await client.listTools()).tools.map(tool => tool.name),
    ['reserve'],
  );
  revoke();
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(call(), /Unknown tool/);
  const resumed = await thread.resume({ interruptId: turn.interrupt.interruptId, approved: true }, settings);
  assert.equal(resumed.errorCode, 'thread_not_found');
  assert.equal(writes.length, 0);
});

for (const cancel of [false, true])
  test('saved approval after disconnect, explicit cancellation=' + cancel, async t => {
    const { agent, settings, writes, operation, client, log } = await setup(t, true);
    const controller = new AbortController();
    const thread = agent.startThread(ownerScope);
    const run = thread.runStreamed('reserve red', {
      ...settings,
      signal: controller.signal,
      onEvent(e) {
        if (e.type === 'interrupt.created') controller.abort();
      },
    });
    for await (const _event of run.events) break;
    const { interrupt } = await run.result;
    assert.ok(controller.signal.aborted);
    const access = { context: { shop: 'shop', active: true } };
    const args = { sku: 'red' };
    await assert.rejects(operation.execute(args, { context: { ...access.context, active: false } }), /disabled/);
    assert.equal(await operation.execute({ sku: 1 }, access), undefined);
    assert.deepEqual(await operation.execute(args, access), { status: 'confirmation_required' });
    assert.equal((await client.callTool({ name: 'reserve', arguments: { sku: 1 } })).isError, true);
    assert.equal(writes.length, 0);
    const device = agent.resumeThread(thread.id, ownerScope);
    const approval = { interruptId: interrupt.interruptId, approved: true };
    const calls = log.length;
    if (cancel) await device.resume({ ...approval, approved: false }, settings);
    const turn = await thread.resume(approval, settings);
    assert.equal(turn.finishReason === 'completed', !cancel);
    assert.equal(log.length, calls);
    assert.deepEqual(writes, cancel ? [] : [['shop', 'red']]);
  });

test('approval cannot rebuild the order from a changed selection', async t => {
  const { agent, settings, writes, log } = await setup(t, true);
  const thread = agent.startThread(ownerScope);
  const { interrupt } = await thread.run('reserve red', settings);
  const saved = { interruptId: interrupt.interruptId, approved: true };
  const calls = log.length;
  assert.throws(() => thread.resume({ ...saved, args: { sku: 'blue' } }), TypeError);
  assert.equal(writes.length, 0);
  await thread.resume(saved, settings);
  assert.deepEqual(writes, [['shop', 'red']]);
  assert.equal(log.length, calls);
});

test('MCP requires explicit availability even for an otherwise public chat tool', () => {
  const auth = localAuth(
    async () => null,
    () => null,
  );
  const tools = {
    stock: tool({
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema: z.object({}),
      execute: () => 12,
    }),
  };
  assert.equal([tools, tools].map(bindTools).length, 2);
  assert.throws(() => bindTools(tools, { authenticated: true }), /enabled/);
  assert.doesNotThrow(() => createAgent({ model: aiSdk(actionSdk([])), tools }));
  assert.throws(() => createMcpServer({ name: 'inventory', version: '1', tools, auth }), /enabled/);
});

test('async validation runs once per dispatch and again on the saved input at approval', async t => {
  let calls = 0,
    valid = true;
  const sku = z.string().refine(async value => {
    calls++;
    return valid && value === 'red';
  });
  const { agent, settings, client, writes, call } = await setup(t, true, sku);
  const thread = agent.startThread(ownerScope);
  const pending = await thread.run('reserve red', settings);
  assert.equal(pending.finishReason, 'interrupted');
  assert.equal(calls, 1);
  const result = await call();
  assert.equal(result.structuredContent.status, 'confirmation_required');
  assert.equal(calls, 2);
  const bad = await client.callTool({ name: 'reserve', arguments: { sku: 'blue' } });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /sku/);
  assert.equal(calls, 3);
  valid = false;
  await thread.resume({ interruptId: pending.interrupt.interruptId, approved: true }, settings);
  assert.equal(calls, 4);
  assert.deepEqual(writes, []);
});

test('shared async tool schemas admit valid calls once and reject invalid calls before writes', async t => {
  let checks = 0;
  const sku = z.string().refine(async value => {
    checks++;
    return value === 'red';
  });
  const { agent, settings, call, writes } = await setup(t, false, sku);
  assert.equal((await agent.run('reserve red', { ...ownerScope, ...settings })).finishReason, 'completed');
  assert.equal(checks, 1);
  assert.equal((await call()).structuredContent.status, 'completed');
  assert.equal(checks, 2);
  assert.equal(writes.length, 2);
  const denied = await setup(
    t,
    false,
    z.string().refine(async () => false),
  );
  await denied.agent.run('reserve red', { ...ownerScope, ...denied.settings });
  assert.deepEqual(denied.writes, []);
});

test('the screen example projects only public facts', () => {
  const rows = [
    { id: 'q', speaker: 'user', time: 1, text: 'red' },
    {
      id: 'a',
      speaker: 'assistant',
      time: 2,
      text: 'private',
      context: '12 bottles',
      sku: 'red',
      internalId: 42,
    },
  ];
  const packed = history.pack(history.restore(rows, 'red', () => '2026-12-01'));
  assert.deepEqual(packed.messages, ['Q red', 'A 12 bottles']);
  assert.equal(packed.observations.at(-1).sku, 'red');
  assert.equal(packed.observations.at(-1).origin.businessDate, '2026-12-01');
  assert.doesNotMatch(JSON.stringify(packed), /private|internalId/);
});

test('screen and MCP share the same read and honor permission removal on the next request', async t => {
  const reads = [];
  const inventory = {
    count(sku) {
      reads.push(sku);
      return 12;
    },
  };
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  const provider = workersProvider(
    {
      async run(_, body) {
        if (body.questions) {
          const answers = body.questions.difficulty
            ? { difficulty: choice('routine'), read: choice('stock') }
            : { review: choice('accept') };
          return { result: { answers, usage: { input_tokens: 3, output_tokens: 1 } } };
        }
        const offered = body.tools.some(tool => tool.name === 'stock');
        if (!allowed) assert.equal(offered, false);
        const name = offered ? 'stock' : 'answer_question';
        const args = name === 'stock' ? { sku: 'red' } : { message: 'red: 12 bottles' };
        return {
          status: 'completed',
          output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }],
          usage: { total_tokens: 5 },
        };
      },
    },
    'offline',
  );
  let allowed = true;
  function access() {
    return {
      context: { inventory, canReadInventory: allowed },
      scopes: allowed ? [Scope.Read, Scope.Issue] : [Scope.Issue],
      accessVersion: allowed ? '1' : '2',
      credentialVersion: 'member',
    };
  }
  const screen = inventoryScreen(provider);
  const response = await screen.handle(
    new Request('https://example.test/screen', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'How many red bottles?' }),
    }),
    { context: access().context },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(reads, ['red']);
  assert.deepEqual((await response.json()).data, { text: 'red: 12 bottles', finishReason: 'completed' });

  const auth = localAuth(
    async () => access(),
    (ctx, scopes) => ({ ...ctx, canReadInventory: ctx.canReadInventory && scopes.includes(Scope.Read) }),
  );
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth });
  const client = await connect(mcp, auth, [Scope.Read]);
  t.after(() => client.close());
  const call = () => client.callTool({ name: 'stock', arguments: { sku: 'red' } });
  assert.deepEqual((await call()).structuredContent, { sku: 'red', count: 12 });
  assert.deepEqual(reads, ['red', 'red']);

  allowed = false;
  await screen.run('Check again', { context: access().context });
  await assert.rejects(call());
  assert.deepEqual(reads, ['red', 'red']);
});

test('authenticated MCP advertises the application ISO date schema', async t => {
  const auth = localAuth(
    async () => ({
      context: {},
      scopes: [Scope.Read, Scope.Issue],
      accessVersion: '1',
    }),
    (_, scopes) => ({ canRead: scopes.includes(Scope.Read) }),
  );
  const stock = tool({
    enabled: ctx => ctx.canRead,
    kind: ToolKind.Read,
    description: 'Read stock',
    inputSchema: z.strictObject({ date: z.iso.date() }),
    execute: ({ date }) => ({ date }),
  });
  const tools = { stock };
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth });
  const client = await connect(mcp, auth, [Scope.Read]);
  t.after(() => client.close());
  const { date } = (await client.listTools()).tools[0].inputSchema.properties;
  assert.equal(date.type, 'string');
  assert.equal(date.format, 'date');
});

test('the shared playground retains scopes when starting a new thread', () => {
  const output = execFileSync(process.execPath, ['examples/typescript/playground.mjs', '--shared', 'shortage'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    input: 'red\n/new\nblue\n/exit\n',
    env: {},
  });
  assert.match(output, /"missing":8.*New conversation.*"missing":12/s);
});

for (const entry of ['auth/client', 'auth', 'auth/workspace', 'mcp', 'core/ai-sdk']) {
  test(entry + ' loads independently of the Agent runtime', () => {
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `
        import { registerHooks } from 'node:module';
        const root = import.meta.resolve('@agent-inside/core');
        registerHooks({
          load(url, context, next) {
            if (url === root || url.endsWith('/agent/create.js')) throw Error(url);
            if (process.argv[1] === 'auth/client' && url.endsWith('/embedded.js')) throw Error(url);
            return next(url, context);
          },
        });
        await import('@agent-inside/' + process.argv[1]);
      `,
      entry,
    ]);
  });
}
