import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '@agent-inside/auth';
import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { bindTools, defineTool, defineTerminalTool, defineAction } from '@agent-inside/core/tools';
import { localProvider as provider } from '../../../examples/local-provider.mjs';
import { z } from 'zod';

const principal = { userId: 'alice', tenantId: 'org', venueId: 'A' };
const stock = tool({
  kind: ToolKind.Read,
  description: 'stock',
  permissions: ['inventory.read', 'cost.read'],
  inputSchema: z.object({ sku: z.string() }),
  execute: ({ sku }, { context }) => ({ sku, count: context.count }),
});
const tools = { stock };
const policy = { permissions: ['inventory.read', 'cost.read'], context: { count: 92 }, accessVersion: 'membership-1' };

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
    authorize: async (p) => {
      seen.push(p);
      return access;
    },
  });
  const agent = createAgent({ provider, tools, auth });
  const first = await agent.run('red', { principal });
  assert.match(first.text, /92/);
  const threadId = first.threadId;
  for (const changed of [{ userId: 'bob' }, { tenantId: 'other' }, { venueId: 'B' }]) {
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
  assert.equal(seen.length, 7);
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
  let count = 5;
  let locked = false;
  const rows = new Map();
  const auth = createAuth({
    authorize: async (p) => {
      assert.ok(locked);
      assert.equal(p.venueId, 'A');
      return { ...policy, context: { count: count++ } };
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
  owner.venueId = 'B';
  const [first, second] = await Promise.all([thread.run('red'), thread.run('red')]);
  assert.match(first.text, /5 bottles/);
  assert.match(second.text, /6 bottles/);
  assert.equal(rows.size, 1);
});

test('changing venue or access version does not renew a budget', async () => {
  let accessVersion = '1';
  const agent = createAgent({
    provider,
    tools,
    auth: createAuth({ authorize: async () => ({ ...policy, accessVersion }) }),
  });
  const run = (venueId, accountId) =>
    agent.run('red', { principal: { ...principal, venueId }, budget: { accountId, limitTokens: 999 } });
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
  assert.throws(() => defineTool({ ...restricted, kind: ToolKind.Read }), /permissions/);
  assert.throws(() => defineTerminalTool(restricted), /permissions/);
  const action = { ...restricted, approve: () => true };
  assert.throws(() => defineAction('stock', 'Stock', restricted.inputSchema, action), /permissions/);
});
