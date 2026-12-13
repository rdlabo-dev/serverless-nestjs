import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createAgent, definePermissions, ToolKind } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth, principal } from '../examples/local-auth.mjs';
import { actionSdk, lockedStore } from '../packages/core/test/action-fixture.mjs';

test('the authenticated offline example prints both results documented in the README', () => {
  const cwd = new URL('../', import.meta.url);
  const readme = readFileSync(new URL('README.md', cwd), 'utf8');
  const expected = readme.split('## Try it offline')[1].split('```text\n')[1].split('```')[0].trim();
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "globalThis.fetch=async()=>{throw Error('Unexpected network call')}; await import('./examples/shared.mjs');",
    ],
    { cwd, encoding: 'utf8' },
  );
  assert.equal(output.trim(), expected);
});

async function setup(t, confirmation = false, onEvent, skuSchema = z.string()) {
  const permissions = definePermissions({ Write: 'stock.write', Issue: 'tokens.issue' });
  const writes = [],
    log = [];
  let active = true;
  const auth = localAuth(permissions, async (owner) => {
    assert.deepEqual(owner, principal);
    return {
      context: { shop: owner.tenantId },
      permissions: active ? ['stock.write', 'tokens.issue'] : [],
      credentialVersion: 'membership',
      accessVersion: active ? '1' : '2',
    };
  });
  const tools = {
    reserve: permissions.tool({
      permissions: ['stock.write'],
      kind: ToolKind.Action,
      description: 'Reserve stock',
      inputSchema: z.strictObject({ sku: skuSchema }),
      approve: () => (confirmation ? { summary: 'Reserve red', version: '1' } : true),
      execute({ sku }, { context }) {
        writes.push([context.shop, sku]);
        return { count: 11, privateId: 'never-publish' };
      },
      toModelOutput: ({ count }) => ({ remainingStock: count }),
    }),
  };
  const agent = createAgent({
    provider: actionSdk(log),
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

test('one protected action projects the same public fields for chat and MCP', async (t) => {
  const { agent, call, writes, log } = await setup(t);
  const turn = await agent.run('Reserve red', { principal });
  assert.equal(turn.finishReason, 'completed');
  assert.match(JSON.stringify(log), /remainingStock/);
  assert.equal(writes.length, 1);
  const result = await call();
  assert.deepEqual(result.structuredContent, { status: 'completed', remainingStock: 11 });
  assert.doesNotMatch(JSON.stringify([turn, log, result]), /never-publish/);
  assert.deepEqual(writes, [
    ['shop', 'red'],
    ['shop', 'red'],
  ]);
});

test('MCP cannot consume a pending chat confirmation', async (t) => {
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

test('permission removal hides a listed MCP tool and blocks the pending chat write', async (t) => {
  const { agent, client, call, writes, revoke } = await setup(t, true);
  const thread = agent.startThread({ principal });
  const turn = await thread.run('Reserve red');
  assert.equal(turn.finishReason, 'interrupted');
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name),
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
  test('saved approval after disconnect, explicit cancellation=' + cancel, async (t) => {
    const { agent, writes, operation, client, log } = await setup(t, true, (e) => {
      if (e.type === 'interrupt.created') controller.abort();
    });
    const controller = new AbortController();
    const thread = agent.startThread({ principal });
    const run = thread.runStreamed('reserve red', { signal: controller.signal });
    for await (const event of run.events) break;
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

test('approval cannot rebuild the order from a changed selection', async (t) => {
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
  const tools = {
    stock: definePermissions({ Other: 'other' }).tool({
      kind: ToolKind.Read,
      description: 'Stock',
      permissions: ['other'],
      inputSchema: z.object({}),
      execute: () => 12,
    }),
  };
  assert.throws(() => createAgent({ provider: actionSdk([]), tools, auth }), /Unknown permission/);
  assert.throws(() => createMcpServer({ name: 'inventory', version: '1', tools, auth }), /Unknown permission/);
});

test('async validation runs once per dispatch and again on the saved input at approval', async (t) => {
  let calls = 0,
    valid = true;
  const sku = z.string().refine(async (value) => {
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

test('shared async tool schemas admit valid calls once and reject invalid calls before writes', async (t) => {
  let checks = 0;
  const sku = z.string().refine(async (value) => {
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
