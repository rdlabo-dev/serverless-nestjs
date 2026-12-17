import assert from 'node:assert/strict';
import test from 'node:test';
import { tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';
import { actionSdk, lockedStore } from './action-fixture.mjs';

for (const phase of ['immediate', 'proposal', 'resume']) {
  test('action input survives schema buffer reuse during ' + phase, async () => {
    const buffer = {};
    const previews = [];
    const writes = [];
    const reserve = tool({
      kind: 'action',
      description: 'Reserve stock',
      inputSchema: z.object({ sku: z.string() }).transform(input => ({ item: Object.assign(buffer, input) })),
      approval: phase === 'immediate' ? 'not_required' : 'required',
      preview({ item }) {
        previews.push(item.sku);
        // Simulate another validation reusing the same nested result during a lookup.
        if (previews.length === (phase === 'resume' ? 2 : 1)) buffer.sku = 'blue';
        return { summary: 'Reserve ' + item.sku, revision: '1', changes: { sku: { after: item.sku } } };
      },
      execute({ item }) {
        writes.push(item.sku);
      },
    });
    const agent = createAgent({
      model: aiSdk(actionSdk([])),
      tools: { reserve },
      storage: { conversations: lockedStore() },
      execution: { interrupts: true, version: '1' },
    });
    const thread = agent.startThread({ scope: ['owner'] });
    let turn = await thread.run('Reserve red');
    if (phase !== 'immediate') {
      assert.equal(turn.finishReason, 'interrupted');
      assert.equal(turn.interrupt.summary, 'Reserve red');
      assert.deepEqual(writes, []);
      turn = await thread.resume({ interruptId: turn.interrupt.interruptId, approved: true });
    }
    assert.equal(turn.finishReason, 'completed');
    assert.deepEqual(previews, phase === 'immediate' ? ['red'] : ['red', 'red']);
    assert.deepEqual(writes, ['red']);
  });
}
