import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { actionSdk, lockedStore } from './action-fixture.mjs';

const inputSchema = z.object({ sku: z.string() });

test('standalone reads get a distinct call ID and only public invocation fields', async () => {
  const stock = tool({
    kind: 'read',
    description: 'Stock',
    inputSchema,
    execute: (_, request) => request,
  });
  const [read] = bindTools({ stock });
  const options = { context: {}, abortSignal: new AbortController().signal, progress: async () => {} };
  const invoke = () => read.execute({ sku: 'red' }, options);
  const { toolCallId, ...request } = await invoke();
  assert.ok(toolCallId);
  assert.notEqual((await invoke()).toolCallId, toolCallId);
  assert.deepEqual(request, options);
});

for (const interrupt of [false, true]) {
  test('approval cannot observe action execution keys, interrupted=' + interrupt, async () => {
    const approvals = [];
    let executed;
    const reserve = tool({
      kind: 'action',
      description: 'Reserve',
      inputSchema,
      approve(_, request) {
        approvals.push(request);
        return interrupt ? { summary: 'Reserve red', version: 'v1' } : true;
      },
      execute(_, request) {
        executed = request;
        return { count: 1 };
      },
    });
    const thread = createAgent({
      provider: actionSdk([]),
      tools: { reserve },
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, checkpoints: true, version: '1' },
    }).startThread({ scope: ['tenant', 'user'] });
    const first = await thread.run('reserve');
    if (interrupt) {
      const { interruptId } = first.interrupt;
      await thread.resume({ interruptId, approved: true });
      assert.equal(executed.expectedVersion, 'v1');
      assert.equal(executed.idempotencyKey, interruptId);
    }
    assert.equal(approvals[0].toolCallId, 'write');
    assert.ok(executed.idempotencyKey);
    assert.ok(executed.toolCallId);
    assert.equal(executed.toolCallId, approvals.at(-1).toolCallId);
    for (const approval of approvals) {
      assert.ok(!('expectedVersion' in approval));
      assert.ok(!('idempotencyKey' in approval));
    }
  });
}
