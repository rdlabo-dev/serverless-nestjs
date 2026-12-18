import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudget, asTool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { actionSdk, lockedStore } from './action-fixture.mjs';

function fixture(budget) {
  const store = lockedStore();
  const calls = [],
    writes = [],
    events = [];
  const build = (
    approval = { summary: 'Reserve red?', revision: 'r1', changes: {} },
    version = 'v1',
    auth,
    local = false,
    immediate = false,
  ) => {
    const reserve = tool({
      kind: ToolKind.Action,
      description: 'Reserve stock',
      inputSchema: z.object({ sku: z.string() }),
      reconcile: ({ idempotencyKey, context }) => {
        assert.equal(context, undefined);
        return writes.some(write => write.idempotencyKey === idempotencyKey) ? 'completed' : 'unknown';
      },
      approval: immediate || approval === true ? 'not_required' : 'required',
      ...(approval === true ? {} : { preview: () => approval }),
      execute: ({ sku }, { context, idempotencyKey }) => {
        writes.push({ sku, idempotencyKey, context });
        return { sku, privateId: 'never-publish' };
      },
      reply: ({ sku }) => 'Reserved ' + sku + '.',
    });
    const child = createAgent({ model: aiSdk(actionSdk(calls)), tools: { reserve } });
    return createAgent({
      ...(budget && { budget }),
      model: aiSdk(actionSdk(calls, { message: 'Reserve red' })),
      ...(auth && { auth }),
      tools: {
        reserve: local
          ? reserve
          : asTool(child, {
              action: 'reserve',
              description: 'Reserve inventory',
              ...(auth && { permissions: ['write'] }),
            }),
      },
      storage: { conversations: store },
      execution: { interrupts: true, version },
      onEvent: e => events.push(e),
    });
  };
  return { build, store, calls, writes, events };
}
const options = { scope: ['owner'] };
test('one parent claim survives restart and concurrent approval without model calls', async () => {
  const { build, calls, writes, events } = fixture();
  const result = await build().startThread(options).run('Reserve red');
  assert.equal(result.finishReason, 'interrupted', JSON.stringify(events));
  assert.deepEqual(writes, []);
  assert.deepEqual(
    events.filter(e => e.type === 'tool.completed').map(e => e.status),
    ['confirmation_required', 'confirmation_required'],
  );
  const count = calls.length;
  const { interruptId } = result.interrupt;
  const approve = () => build().resumeThread(result.threadId, options).resume({ interruptId, approved: true });
  const replies = await Promise.all([approve(), approve()]);
  assert.deepEqual(replies.map(r => r.text).sort(), ['Action completed.', 'Reserved red.']);
  assert.ok(replies.every(r => r.finishReason === 'completed' && r.usage.totalTokens === 0));
  assert.doesNotMatch(JSON.stringify([replies, calls, events]), /never-publish/);
  assert.deepEqual(writes, [{ sku: 'red', idempotencyKey: interruptId, context: undefined }]);
  assert.equal(calls.length, count);
});
for (const approval of [true, false]) {
  test('delegation cannot execute a child action with ' + (approval ? 'no preview' : 'a boolean preview'), async () => {
    const { build, writes } = fixture();
    const result = await build(approval).startThread(options).run('Reserve red');
    assert.equal(result.errorCode, 'internal_error');
    assert.deepEqual(writes, []);
  });
}
for (const reason of ['revoked', 'resource', 'handler', 'local', 'declined']) {
  test('reject changed delegated approval: ' + reason, async () => {
    const { build, writes } = fixture();
    let permissions = ['write'];
    const auth =
      reason === 'revoked'
        ? {
            session: () => ({
              scope: ['a'],
              billingScope: ['a'],
              authorize: async () => ({
                permissions,
                accessVersion: '1',
                credentialVersion: '1',
                context: { secret: 1 },
              }),
            }),
          }
        : undefined;
    const identity = auth ? { principal: 'staff' } : options;
    const result = await build(undefined, undefined, auth).startThread(identity).run('Reserve red');
    const { interruptId } = result.interrupt;
    permissions = [];
    const next = build(
      reason === 'resource' ? { summary: 'Reserve red?', revision: 'r2', changes: {} } : undefined,
      reason === 'handler' ? 'v2' : undefined,
      auth,
      reason === 'local',
    );
    const thread = next.resumeThread(result.threadId, identity);
    await thread.resume({ interruptId, approved: reason !== 'declined' });
    await thread.resume({ interruptId, approved: true });
    assert.deepEqual(writes, []);
  });
}
test('reconcile a committed delegated write after receipt loss', async () => {
  const { build, writes, store } = fixture();
  const first = await build().startThread(options).run('Reserve red');
  const decision = { interruptId: first.interrupt.interruptId, approved: true };
  const save = store.save;
  store.save = async (...args) => {
    if (writes.length) throw Error('lost receipt');
    return save.apply(store, args);
  };
  const resume = () => build().resumeThread(first.threadId, options).resume(decision);
  assert.equal((await resume()).errorCode, 'internal_error');
  store.save = save;
  assert.equal((await resume()).finishReason, 'completed');
  assert.equal(writes.length, 1);
});
test('the child cannot turn a dispatch limit into a missing confirmation error', async () => {
  const { build, writes } = fixture(
    createBudget({
      limits: [{ metric: 'tool.dispatch', period: 'day', limit: 1, reserve: 1 }],
    }),
  );
  const result = await build().startThread(options).run('Reserve red');
  assert.equal(result.finishReason, 'budget_exceeded');
  assert.deepEqual(writes, []);
});

test('a previewable immediate child still requires the parent claim', async () => {
  const { build, writes } = fixture();
  const thread = build(undefined, undefined, undefined, false, true).startThread(options);
  const first = await thread.run('Reserve red');
  assert.deepEqual(writes, []);
  assert.equal(first.finishReason, 'interrupted');
  const { interruptId } = first.interrupt;
  assert.equal((await thread.resume({ interruptId, approved: true })).finishReason, 'completed');
  assert.deepEqual(writes, [{ sku: 'red', idempotencyKey: interruptId, context: undefined }]);
});
