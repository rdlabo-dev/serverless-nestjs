import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createToolCatalog, tool, definePermissions, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth, principal } from '../examples/typescript/support/local-auth.mjs';
import { Permission, permissions, tools } from '../examples/typescript/support/staff-tools.mjs';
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

async function setup(t, confirmation = false, onEvent, skuSchema = z.string()) {
  const permissions = definePermissions({ Write: 'stock.write', Issue: 'tokens.issue' });
  const writes = [],
    log = [];
  let active = true;
  const auth = localAuth(permissions, async owner => {
    assert.deepEqual(owner, principal);
    return {
      context: { shop: owner.tenantId },
      permissions: active ? ['stock.write', 'tokens.issue'] : [],
      credentialVersion: 'membership',
      accessVersion: active ? '1' : '2',
    };
  });
  const tools = createToolCatalog({
    reserve: {
      permissions: ['stock.write'],
      tool: tool({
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
    },
  });
  const agent = createAgent({
    model: aiSdk(actionSdk(log)),
    onEvent,
    tools,
    auth,
    storage: { conversations: lockedStore() },
    execution: { interrupts: true, version: '1' },
  });
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth });
  const client = await connect(mcp, auth, ['stock.write']);
  t.after(() => client.close());
  const call = () => client.callTool({ name: 'reserve', arguments: { sku: 'red' } });
  return {
    agent,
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
  const { agent, call, writes, log } = await setup(t);
  const turn = await agent.run('Reserve red', { principal });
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
  const { agent, call, writes } = await setup(t, true);
  const thread = agent.startThread({ principal });
  const turn = await thread.run('Reserve red');
  assert.equal(turn.finishReason, 'interrupted');
  assert.deepEqual((await call()).structuredContent, { status: 'confirmation_required' });
  assert.equal(writes.length, 0);
  const decision = { interruptId: turn.interrupt.interruptId, approved: true };
  assert.equal((await thread.resume(decision)).finishReason, 'completed');
  await thread.resume(decision);
  assert.deepEqual(writes, [['shop', 'red']]);
});

test('permission removal hides a listed MCP tool and blocks the pending chat write', async t => {
  const { agent, client, call, writes, revoke } = await setup(t, true);
  const thread = agent.startThread({ principal });
  const turn = await thread.run('Reserve red');
  assert.equal(turn.finishReason, 'interrupted');
  assert.deepEqual(
    (await client.listTools()).tools.map(tool => tool.name),
    ['reserve'],
  );
  revoke();
  assert.deepEqual((await client.listTools()).tools, []);
  await assert.rejects(call(), /Unknown tool/);
  const resumed = await thread.resume({ interruptId: turn.interrupt.interruptId, approved: true });
  assert.equal(resumed.errorCode, 'thread_not_found');
  assert.equal(writes.length, 0);
});

for (const cancel of [false, true])
  test('saved approval after disconnect, explicit cancellation=' + cancel, async t => {
    const { agent, writes, operation, client, log } = await setup(t, true, e => {
      if (e.type === 'interrupt.created') controller.abort();
    });
    const controller = new AbortController();
    const thread = agent.startThread({ principal });
    const run = thread.runStreamed('reserve red', { signal: controller.signal });
    for await (const _event of run.events) break;
    const { interrupt } = await run.result;
    assert.ok(controller.signal.aborted);
    const access = { context: { shop: 'shop' }, permissions: ['stock.write'] };
    const args = { sku: 'red' };
    await assert.rejects(operation.execute(args, { ...access, permissions: [] }), /permission/);
    assert.equal(await operation.execute({ sku: 1 }, access), undefined);
    assert.deepEqual(await operation.execute(args, access), { status: 'confirmation_required' });
    assert.equal((await client.callTool({ name: 'reserve', arguments: { sku: 1 } })).isError, true);
    assert.equal(writes.length, 0);
    const device = agent.resumeThread(thread.id, { principal });
    const approval = { interruptId: interrupt.interruptId, approved: true };
    const calls = log.length;
    if (cancel) await device.resume({ ...approval, approved: false });
    const turn = await thread.resume(approval);
    assert.equal(turn.finishReason === 'completed', !cancel);
    assert.equal(log.length, calls);
    assert.deepEqual(writes, cancel ? [] : [['shop', 'red']]);
  });

test('approval cannot rebuild the order from a changed selection', async t => {
  const { agent, writes, log } = await setup(t, true);
  const thread = agent.startThread({ principal });
  const { interrupt } = await thread.run('reserve red');
  const saved = { interruptId: interrupt.interruptId, approved: true };
  const calls = log.length;
  assert.throws(() => thread.resume({ ...saved, args: { sku: 'blue' } }), TypeError);
  assert.equal(writes.length, 0);
  await thread.resume(saved);
  assert.deepEqual(writes, [['shop', 'red']]);
  assert.equal(log.length, calls);
});

test('a tool outside the configured vocabulary fails at registration on both paths', () => {
  const auth = localAuth(definePermissions({ Read: 'inventory.read' }), async () => null);
  const tools = createToolCatalog({
    stock: {
      permissions: ['other'],
      tool: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema: z.object({}),
        execute: () => 12,
      }),
    },
  });
  assert.equal([tools, tools].map(bindTools).length, 2);
  assert.throws(() => bindTools(tools, { auth }), /Unknown permission/);
  assert.throws(() => createAgent({ model: aiSdk(actionSdk([])), tools, auth }), /Unknown permission/);
  assert.throws(() => createMcpServer({ name: 'inventory', version: '1', tools, auth }), /Unknown permission/);
});

test('async validation runs once per dispatch and again on the saved input at approval', async t => {
  let calls = 0,
    valid = true;
  const sku = z.string().refine(async value => {
    calls++;
    return valid && value === 'red';
  });
  const { agent, client, writes, call } = await setup(t, true, undefined, sku);
  const thread = agent.startThread({ principal });
  const pending = await thread.run('reserve red');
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
  await thread.resume({ interruptId: pending.interrupt.interruptId, approved: true });
  assert.equal(calls, 4);
  assert.deepEqual(writes, []);
});

test('shared async tool schemas admit valid calls once and reject invalid calls before writes', async t => {
  let checks = 0;
  const sku = z.string().refine(async value => {
    checks++;
    return value === 'red';
  });
  const { agent, call, writes } = await setup(t, false, undefined, sku);
  assert.equal((await agent.run('reserve red', { principal })).finishReason, 'completed');
  assert.equal(checks, 1);
  assert.equal((await call()).structuredContent.status, 'completed');
  assert.equal(checks, 2);
  assert.equal(writes.length, 2);
  const denied = await setup(
    t,
    false,
    undefined,
    z.string().refine(async () => false),
  );
  await denied.agent.run('reserve red', { principal });
  assert.deepEqual(denied.writes, []);
});

test('the screen example checks access before exposing a read and projects only public facts', async () => {
  const provider = workersProvider({ run: async () => assert.fail('unexpected inference') }, 'offline');
  let access;
  const screen = inventoryScreen(provider, () => access);
  const input = { message: 'How many red bottles?' };
  assert.equal((await screen.plan(input)).status, 403);
  access = { context: {}, permissions: [] };
  assert.equal(
    (await screen.plan(input)).tools.some(t => t.name === 'stock'),
    false,
  );
  access.permissions.push('inventory.read');
  assert.equal(
    (await screen.plan(input)).tools.some(t => t.name === 'stock'),
    true,
  );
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
        const name = body.tools.some(tool => tool.name === 'stock') ? 'stock' : 'answer_question';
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
      context: { inventory },
      permissions: allowed ? [Permission.Read, Permission.Issue] : [Permission.Issue],
      accessVersion: allowed ? '1' : '2',
      credentialVersion: 'member',
    };
  }
  const screen = inventoryScreen(provider, access);
  const response = await screen.handle(
    new Request('https://example.test/screen', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'How many red bottles?' }),
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(reads, ['red']);
  assert.deepEqual((await response.json()).data, { message: 'red: 12 bottles', action: null, fields: [] });

  const auth = localAuth(permissions, async () => access());
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth });
  const client = await connect(mcp, auth, [Permission.Read]);
  t.after(() => client.close());
  const call = () => client.callTool({ name: 'stock', arguments: { sku: 'red' } });
  assert.deepEqual((await call()).structuredContent, { sku: 'red', count: 12 });
  assert.deepEqual(reads, ['red', 'red']);

  allowed = false;
  const plan = await screen.plan({ message: 'Check again' });
  assert.equal(
    plan.tools.some(tool => tool.name === 'stock'),
    false,
  );
  await assert.rejects(call());
  assert.deepEqual(reads, ['red', 'red']);
});

test('MCP advertises the date inputs it can resolve in the configured time zone', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:05Z') });
  const auth = localAuth(permissions, async () => ({
    context: {},
    permissions: [Permission.Read, Permission.Issue],
    accessVersion: '1',
  }));
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Read stock',
    inputSchema: z.strictObject({ date: z.iso.date() }),
    execute: ({ date }) => ({ date }),
  });
  const tools = createToolCatalog({ stock: { tool: stock, permissions: [Permission.Read] } });
  const mcp = createMcpServer({ name: 'shop', version: '1', tools, auth, timeZone: 'Asia/Tokyo' });
  const client = await connect(mcp, auth, [Permission.Read]);
  t.after(() => client.close());
  assert.match(JSON.stringify((await client.listTools()).tools[0].inputSchema), /tomorrow/);
  const result = await client.callTool({ name: 'stock', arguments: { date: 'today' } });
  assert.deepEqual(result.structuredContent, { date: '2027-01-01' });
});

test('the shared playground retains permissions when starting a new thread', () => {
  const output = execFileSync(process.execPath, ['examples/typescript/playground.mjs', '--shared', 'shortage'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    input: 'red\n/new\nblue\n/exit\n',
    env: {},
  });
  assert.match(output, /"missing":8.*New conversation.*"missing":12/s);
});
