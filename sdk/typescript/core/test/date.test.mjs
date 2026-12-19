import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { actionSdk, lockedStore } from './action-fixture.mjs';

const inputSchema = z.strictObject({ date: z.iso.date() });
test('an approved date cannot drift across midnight', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:05Z') });
  const seen = [];
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema,
    approval: 'required',
    preview: ({ date }) => ({ summary: date, revision: 'v1', changes: {} }),
    execute({ date }) {
      seen.push(date);
      return { ok: true };
    },
  });
  const agent = createAgent({ model: aiSdk(actionSdk([], { date: '2027-01-02' })), tools: { reserve } }).threads(
    { conversations: lockedStore() },
    { version: 'v1', ttlMs: 172800000 },
  );
  const thread = agent.startThread({ scope: ['user'] });
  const first = await thread.run('reserve tomorrow', { instructions: 'Business date: 2027-01-01.' });
  assert.equal(first.interrupt?.summary, '2027-01-02');
  t.mock.timers.tick(86400000);
  await thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
  assert.deepEqual(seen, ['2027-01-02']);
});
