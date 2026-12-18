import assert from 'node:assert/strict';
import test from 'node:test';
import { asTool, ToolKind, createBudget } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { z } from 'zod';
import { localProvider, skuProvider } from '../../../../examples/typescript/support/local-provider.mjs';

const task = { description: 'Ask the public inventory agent' };
const stock = tool({
  kind: ToolKind.Read,
  description: 'Stock',
  inputSchema: z.object({ sku: z.string() }),
  execute({ sku }, { context }) {
    assert.equal(context, undefined);
    return { sku, count: 12 };
  },
});
const child = createAgent({ model: aiSdk(localProvider), tools: { stock } });
function parent(delegate = child) {
  const provider = skuProvider('inventory', value => value.text);
  const model = provider.models.routine;
  const generate = model.doGenerate.bind(model);
  model.doGenerate = async request => {
    const result = await generate(request);
    const part = result.content[0];
    if (part.type === 'tool-call') part.input = JSON.stringify({ message: 'red' });
    return result;
  };
  return createAgent({ model: aiSdk(provider), tools: { inventory: asTool(delegate, task) } });
}

test('delegate a public question with isolated history, private context and one settlement', async () => {
  const events = [],
    settled = [];
  const result = await parent().run('question', {
    onEvent: event => events.push(event),
    budget: {
      maxTurnTokens: 200,
      async reserve() {
        return {
          settle(usage) {
            settled.push(usage);
          },
        };
      },
    },
    context: { secret: 'private' },
    threadId: null,
  });
  assert.equal(result.text, 'red: 12 bottles');
  const runs = events.filter(e => e.type === 'run.started');
  assert.equal(runs.length, 2);
  assert.equal(runs[1].rootRunId, runs[0].runId);
  assert.equal(runs[1].parentRunId, runs[0].runId);
  assert.equal(settled.length, 1);
  const entries = result.usage.entries;
  assert.deepEqual(settled[0].entries, entries);
  assert.equal(entries.length, new Set(entries.map(entry => entry.id)).size);
  assert.deepEqual(
    events.filter(e => e.type === 'usage.recorded').map(e => e.entry),
    entries,
  );
  assert.equal(
    result.usage.totalTokens,
    entries.reduce((n, e) => n + (e.unit === 'token' ? e.quantity : 0), 0),
  );
  assert.equal(
    result.usage.totalTokens,
    result.usage.calls.reduce((n, e) => n + e.tokens, 0),
  );
  assert.ok(entries.some(e => e.runId === runs[1].runId && e.source === 'stock'));
});

test('cannot expose a delegation as a standalone read or delegate transitively', () => {
  assert.throws(() => bindTools({ inventory: asTool(child, task) }), /parent run/);
  assert.throws(() => asTool(parent(), task), /stateless/);
  assert.throws(
    () => asTool(createAgent({ model: aiSdk(localProvider), tools: { stock }, budget: { limitTokens: 100 } }), task),
    /budget/,
  );
  assert.throws(() => asTool({ run: child.run }, task), /stateless/);
});

test('a child cannot spend a second dispatch reserved only once by the parent', async () => {
  const budget = createBudget({ limits: [{ metric: 'tool.dispatch', period: 'day', limit: 1, reserve: 1 }] });
  const result = await parent().run('red', { budget });
  assert.equal(result.finishReason, 'budget_exceeded');
  assert.equal(result.usage.entries.filter(e => e.metric === 'tool.dispatch').length, 1);
  assert.equal((await budget.reserve(1)).reply.status, 429);
});

test('a read marker cannot disguise a bound write', () => {
  const update = tool({
    kind: ToolKind.Action,
    description: 'Save',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'not_required',
    execute: () => assert.fail(),
  });
  for (const mixed of [
    { ...stock, ...update },
    { ...update, ...stock },
  ]) {
    const child = createAgent({ model: aiSdk(localProvider), tools: { stock: mixed } });
    assert.throws(() => asTool(child, task), /stateless/);
  }
});

for (const stage of ['classify', 'generate', 'review']) {
  test('cancel before child ' + stage + ' without fabricating charges or losing settlement', async () => {
    const controller = new AbortController();
    let snapshot;
    const budget = createBudget({
      limits: [
        { metric: 'tokens', period: 'day', limit: 100, reserve: 100 },
        { metric: 'cost', period: 'day', limit: 1, reserve: 1 },
      ],
      store: {
        async update(_, work) {
          const next = work(snapshot);
          snapshot = next.snapshot;
          return next.result;
        },
      },
    });
    const result = await parent().run('red', {
      budget,
      onEvent(e) {
        if (e.parentRunId && e.type === 'stage.started' && e.stage === stage) controller.abort();
      },
      signal: controller.signal,
    });
    assert.equal(result.finishReason, 'cancelled');
    const rows = Object.values(JSON.parse(snapshot).accounts);
    assert.ok(rows.every(row => !Object.keys(row.holds).length));
    assert.ok(result.usage.totalTokens > 0);
    assert.equal(Number(rows[0].used), result.usage.totalTokens);
    assert.equal(result.usage.calls.length, result.usage.entries.filter(e => e.unit === 'token').length);
  });
}

test('a child provider failure is distinct from a rejected parent tool', async () => {
  const provider = skuProvider('stock', () => 'answer');
  provider.models.routine.doGenerate = async () => {
    throw new Error('private');
  };
  const events = [];
  const result = await parent(createAgent({ model: aiSdk(provider), tools: { stock } })).run('red', {
    onEvent: e => events.push(e),
  });
  assert.equal(result.finishReason, 'error');
  assert.deepEqual(
    events.filter(e => e.type === 'tool.completed').map(e => e.status),
    ['failed'],
  );
  assert.equal(events.find(e => e.type === 'run.completed' && e.parentRunId).status, 'error');
  assert.doesNotMatch(JSON.stringify(events), /private/);
});
