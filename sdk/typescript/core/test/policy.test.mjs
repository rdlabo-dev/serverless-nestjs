import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudget, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

const tokens = { metric: 'tokens', period: 'month', limit: 10, reserve: 5 };
const cost = { metric: 'cost', period: 'day', limit: 0.3, reserve: 0.2 };
const usage = { totalTokens: 3, cost: 0.1, calls: [] };

test('admission uses the same limits that passed registration', async () => {
  let reads = 0;
  const budget = createBudget({
    get limits() {
      return ++reads <= 2 ? [tokens] : [];
    },
  });
  const grant = await budget.reserve(5);
  await grant.settle({ ...usage, totalTokens: 10 });
  assert.equal((await budget.reserve(1)).reply?.status, 429);
  assert.equal(reads, 1);
});

test('budget settlement honors a metric supplied by a class getter', async () => {
  class DailyLimit {
    get metric() {
      return 'tokens';
    }
    period = 'day';
    limit = 1;
    reserve = 1;
  }
  const budget = createBudget({ limits: [new DailyLimit()] });
  const grant = await budget.reserve(1);
  await grant.settle({ totalTokens: 1, cost: 0, calls: [] });
  assert.equal((await budget.reserve(1)).reply?.status, 429);
});

test('one transaction reserves every period or none, and releases at most once', async () => {
  const budget = createBudget({ limits: [tokens, cost] });
  const [grant, denied] = await Promise.all([budget.reserve(5), budget.reserve(5)]);
  assert.equal(denied.reply.status, 429);
  await Promise.all([grant.settle(usage), grant.settle(usage)]);
  const next = await budget.reserve(5);
  await next.release();
  await next.settle(usage);
  assert.equal((await budget.reserve(5)).grantedTokens, 5);
});

test('expired grants settle against their original day and month, unknown costs block further admission', async () => {
  const date = new Date('2026-12-31T23:59:50Z');
  const budget = createBudget({ limits: [tokens, cost], now: () => date, holdTtlMs: 1000 });
  const first = await budget.reserve(5);
  date.setTime(date.getTime() + 2000);
  await (await budget.reserve(5)).release();
  date.setUTCFullYear(2027);
  await first.settle({ ...usage, cost: null });
  await (await budget.reserve(5)).release();
  date.setUTCFullYear(2026);
  assert.equal((await budget.reserve(5)).reply.status, 429);
});

test('a daily tool allowance is shared across agents and isolated by scope', async () => {
  let calls = 0;
  const rows = new Map();
  const store = {
    async update(key, work) {
      const { result, snapshot } = work(rows.get(key));
      rows.set(key, snapshot);
      return result;
    },
  };
  const stock = tool({
    kind: ToolKind.Read,
    description: 'stock',
    inputSchema: z.object({ sku: z.string() }),
    execute() {
      calls++;
      return { count: 12 };
    },
  });
  function run(scope) {
    return createAgent({
      model: aiSdk(localProvider),
      tools: { stock },
    }).run('red', {
      budget: createBudget({
        store,
        scope,
        limits: [{ metric: 'tool.dispatch', tool: 'stock', limit: 1, reserve: 1, period: 'day' }],
      }),
    });
  }
  assert.equal((await run('one')).finishReason, 'completed');
  assert.equal((await run('one')).finishReason, 'budget_exceeded');
  assert.equal((await run('two')).finishReason, 'completed');
  assert.equal(calls, 2);
});

import { actionSdk, lockedStore } from './action-fixture.mjs';
test('a second read cannot enable interrupts without an approval budget', () => {
  let interrupts = 0,
    checkpoints = 0;
  const reserve = tool({
    kind: ToolKind.Action,
    inputSchema: z.object({ sku: z.string() }),
    description: 'Reserve',
    approval: 'required',
    preview: () => ({ summary: 'Reserve', revision: 'one', changes: {} }),
    execute: assert.fail,
  });
  assert.throws(
    () =>
      createAgent({
        model: aiSdk(actionSdk([])),
        tools: { reserve },
      }).threads(
        { conversations: lockedStore() },
        {
          version: 'v1',
          get interrupts() {
            return ++interrupts > 1;
          },
          get checkpoints() {
            checkpoints++;
            return false;
          },
        },
      ),
    /Enable execution/,
  );
  assert.equal(interrupts, 1);
  assert.equal(checkpoints, 1);
});

for (const limit of [1, 2]) {
  test('confirmation consumes an independent tool dispatch, daily cap ' + limit, async () => {
    let writes = 0;
    const reserve = tool({
      kind: ToolKind.Action,
      inputSchema: z.object({ sku: z.string() }),
      description: 'Reserve',
      approval: 'required',
      preview: () => ({ summary: 'Reserve', revision: 'one', changes: {} }),
      execute() {
        writes++;
        return { ok: true };
      },
    });
    const budget = createBudget({ limits: [{ metric: 'tool.dispatch', period: 'day', limit, reserve: 1 }] });
    const storage = { conversations: lockedStore() };
    const agent = () =>
      createAgent({ model: aiSdk(actionSdk([])), tools: { reserve } }).threads(storage, {
        version: 'v1',
        interrupts: true,
      });
    const scope = ['one'];
    await assert.rejects(
      agent().run('Reserve', {
        scope,
        budget: {
          maxTurnTokens: budget.maxTurnTokens,
          maxOutputTokens: budget.maxOutputTokens,
          async reserve(n) {
            const g = await budget.reserve(n);
            return { grantedTokens: g.grantedTokens, settle: g.settle };
          },
        },
      }),
      /budget.approval/,
    );
    const thread = agent().startThread({ scope });
    const first = await thread.run('Reserve', { budget });
    assert.equal(first.finishReason, 'interrupted');
    const decision = { approved: true, interruptId: first.interrupt.interruptId };
    // An earlier release stored just the revision in resourceVersion. A
    // foreign worker must leave both the record and dispatch balance alone.
    const row = [...storage.conversations.rows.values()][0];
    const current = row.interrupt;
    row.interrupt = { ...current, resourceVersion: 'one' };
    delete row.interrupt.previewVersion;
    const original = structuredClone(row);
    const foreign = await agent().resumeThread(thread.id, { scope }).resume(decision, { budget });
    assert.equal(foreign.errorCode, 'thread_conflict');
    assert.deepEqual([...storage.conversations.rows.values()], [original]);
    assert.equal(writes, 0);
    assert.equal(current.previewVersion, 1);
    // Support preview snapshots written before the explicit marker.
    if (limit === 2) delete current.previewVersion;
    row.interrupt = current;
    for (const replacement of [undefined, createBudget({ scope: 'other', limits: [tokens] })]) {
      const wrong = await agent().resumeThread(thread.id, { scope }).resume(decision, { budget: replacement });
      assert.equal(wrong.errorCode, 'thread_conflict');
      assert.equal(writes, 0);
    }
    const restored = agent().resumeThread(thread.id, {
      scope,
    });
    const result = await restored.resume(decision, { budget: { ...budget, reserve: n => budget.reserve(n) } });
    assert.equal(result.finishReason, limit === 1 ? 'budget_exceeded' : 'completed');
    assert.equal((await budget.reserve(1)).reply.status, 429);
    await thread.resume(decision, { budget });
    assert.equal(writes, limit - 1);
  });
}

test('missing settlement data never acts like an explicit release', async () => {
  const budget = createBudget({ limits: [cost] });
  const grant = await budget.reserve(1);
  await assert.rejects(grant.settle(undefined), /Invalid/);
  assert.equal((await budget.reserve(1)).reply.status, 429);
});

test('invalid dispatch grants settle unused holds before returning an error', async () => {
  const budget = createBudget({ limits: [{ metric: 'tool.dispatch', period: 'day', limit: 1, reserve: 1 }] });
  const agent = createAgent({
    model: aiSdk(actionSdk([])),
  });
  const broken = {
    ...budget,
    async reserve(n) {
      const { admitTool, ...grant } = await budget.reserve(n);
      return grant;
    },
  };
  assert.equal((await agent.run('stock', { budget: broken })).errorCode, 'internal_error');
  assert.equal((await budget.reserve(1)).grantedTokens, 1);
});
