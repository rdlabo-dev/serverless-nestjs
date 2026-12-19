import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { actionSdk, lockedStore } from './action-fixture.mjs';
import { Observation } from '../dist/conversation/observation.js';
import { usageLedger } from '../dist/usage/accounting.js';

test('usage records distinguish unknown from zero and survive repeated settlement reads', () => {
  const ledger = usageLedger(new Observation(), { m: { input: 0.01, output: 0.2 } });
  ledger.add({ stage: 'generate', model: 'm', tokens: 0, usageStatus: 'unknown' }, 'failed');
  ledger.add({ stage: 'generate', model: 'm', tokens: 1, inputTokens: 1, outputTokens: 0 });
  ledger.add({ stage: 'review', tokens: 0, cost: 0 });
  const { entries, cost } = ledger.total();
  assert.equal(cost, null);
  assert.deepEqual(
    entries.map(entry => entry.quantity),
    [null, 1, 0],
  );
  assert.equal(entries[0].cost, undefined);
  assert.deepEqual(entries[1].cost, { amount: '0.00000001', currency: 'USD', status: 'estimated' });
  assert.equal(entries[2].cost.amount, '0');
  assert.equal(entries[2].cost.status, 'reported');
  assert.throws(() => (entries[1].cost.amount = '0'));
  assert.deepEqual(entries, ledger.total().entries);
});

test('resume retains logical run ID and never reuses a charge ID', async () => {
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'required',
    preview: () => ({ summary: 'Reserve', revision: 'v1', changes: {} }),
    execute: () => ({ secret: true }),
  });
  const thread = createAgent({ model: aiSdk(actionSdk([])), tools: { reserve } })
    .threads({ conversations: lockedStore() }, { checkpoints: true, version: 'v1' })
    .startThread({ scope: ['owner'] });
  const first = await thread.run('Reserve', {
    onEvent() {
      throw Error('offline');
    },
  });
  const decision = { interruptId: first.interrupt.interruptId, approved: true };
  const next = await thread.resume(decision);
  assert.equal(next.finishReason, 'completed');
  const entries = [...first.usage.entries, ...next.usage.entries];
  assert.ok(entries.some(e => e.metric === 'tool.dispatch' && e.source === 'reserve'));
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  assert.ok(entries.every(e => e.runId === first.runId));
  assert.equal(
    entries.filter(e => e.unit === 'token').reduce((sum, e) => sum + e.quantity, 0),
    first.usage.totalTokens + next.usage.totalTokens,
  );
  assert.doesNotMatch(JSON.stringify(entries), /secret|sku/);
  assert.deepEqual((await thread.resume(decision)).usage.entries, []);
});

test('decimal estimates and snapshots do not drift as work continues', () => {
  const ledger = usageLedger(new Observation(), { m: { input: 0.1, output: 0.2 } });
  ledger.add({ stage: 'generate', model: 'm', tokens: 2, inputTokens: 1, outputTokens: 1 });
  const before = ledger.total();
  ledger.add({ stage: 'review', tokens: 2, cost: 0.1 });
  assert.equal(before.entries[0].cost.amount, '0.0000003');
  assert.equal(before.calls.length, 1);
  assert.equal(before.totalTokens, 2);
  assert.equal(ledger.total().cost, 0.1000003);
});

test('failed calls keep partial token counts as a lower bound', () => {
  const ledger = usageLedger(new Observation());
  ledger.add({ stage: 'generate', tokens: 3, inputTokens: 3, usageStatus: 'unknown' }, 'failed');
  const { entries, totalTokens } = ledger.total();
  assert.equal(entries[0].status, 'unknown');
  assert.equal(entries[0].quantity, 3);
  assert.equal(totalTokens, 3);
  ledger.add({ stage: 'review', tokens: 0, inputTokens: 0, usageStatus: 'unknown' }, 'failed');
  assert.equal(ledger.total().entries[1].quantity, 0);
});

test('non-scalar provider metadata cannot reach observers or the ledger', () => {
  const events = [];
  const ledger = usageLedger(new Observation(event => events.push(event)));
  const privateData = { secret: 'private-value' };
  ledger.add({
    stage: 'generate',
    tokens: 3,
    model: privateData,
    usageStatus: privateData,
    inputTokens: privateData,
    outputTokens: privateData,
    cachedInputTokens: privateData,
  });
  const { entry } = events.find(event => event.type === 'usage.recorded');
  assert.equal(entry.source, 'model');
  assert.equal(entry.status, 'unknown');
  assert.doesNotMatch(JSON.stringify([events, ledger.total(), ledger.observation.trace()]), /private-value/);
});
