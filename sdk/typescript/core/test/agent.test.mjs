import assert from 'node:assert/strict';
import test from 'node:test';
import { FinishReason, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { localProvider as provider } from '../../../../examples/typescript/support/local-provider.mjs';
import { tools } from '../../../../examples/typescript/support/inventory.mjs';

async function consume({ events, result }) {
  const log = [];
  for await (const event of events) log.push(event);
  const turn = await result;
  assert.equal(log[0].type, 'run.started');
  assert.equal(log.at(-1).type, 'run.completed');
  assert.equal(log.at(-1).result, turn);
  return turn;
}

test('threads rejects execution and run settings misplaced in storage', () => {
  const agent = createAgent({ model: aiSdk(provider), tools });
  const conversations = { load: assert.fail, save: assert.fail };
  for (const key of ['requireApproval', 'version', 'limits', 'budget', 'usage', 'modelHistory']) {
    assert.throws(() => agent.threads({ conversations, [key]: true }), new RegExp(key));
  }
  const inherited = Object.assign(Object.create({ requireApproval: true }), { conversations });
  assert.throws(() => agent.threads(inherited), /requireApproval/);
});

test('all four execution paths serialize through the same scoped history', async () => {
  const rows = new Map();
  const storage = {
    conversations: {
      async load(key) {
        return rows.get(key);
      },
      async save(key, state) {
        rows.set(key, state);
      },
    },
  };
  const agent = createAgent({ model: aiSdk(provider), tools }).threads(storage);
  assert.deepEqual(Object.keys(agent).sort(), ['handle', 'resumeThread', 'run', 'runStreamed', 'startThread']);
  const scope = ['tenant', 'owner'];
  const thread = agent.startThread({ scope });
  const threadId = thread.id;
  const options = { scope, threadId };
  const [first, next, third, last] = await Promise.all([
    thread.run('red'),
    consume(agent.runStreamed('blue', options)),
    agent.run('red', options),
    consume(agent.resumeThread(threadId, { scope }).runStreamed('blue')),
  ]);
  for (const turn of [first, next, third, last]) {
    assert.equal(turn.threadId, threadId);
    assert.equal(turn.finishReason, FinishReason.Completed);
    assert.equal('output' in turn, false);
    assert.ok(turn.usage.calls.length > 0 && turn.usage.totalTokens > 0);
    assert.ok(turn.trace.length > 0);
  }
  assert.equal(rows.size, 1);
  assert.deepEqual(JSON.parse([...rows.values()][0]).state.recent, [
    'blue',
    next.text,
    'red',
    third.text,
    'blue',
    last.text,
  ]);
  for (const settings of [{ ...options, scope: ['other'] }]) {
    const missing = await agent.run('red', settings);
    assert.equal(missing.errorCode, 'thread_not_found');
    assert.equal(missing.toResponse().status, 404);
    assert.equal(missing.usage.totalTokens, 0);
  }
  const body = await first.toResponse().json();
  assert.deepEqual(body, {
    data: { text: first.text, finishReason: 'completed' },
    meta: { threadId, usage: { totalTokens: first.usage.totalTokens } },
  });
});

test('a handle binds identity only, never permissions, services or a balance', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: ({ sku }, { context }) => ({ sku, count: context.count }),
  });
  const agent = createAgent({ model: aiSdk(provider), tools: { stock } });
  const thread = agent.startThread();
  const budget = { accountId: 'shop', limitTokens: 50000, usedTokens: 2 };
  const first = await thread.run('red', { budget, context: { count: 9 } });
  const next = await thread.run('red', { budget, context: { count: 7 } });
  assert.equal(first.text, 'red: 9 bottles');
  assert.equal(next.text, 'red: 7 bottles');
  const usedTokens = 2 + first.usage.totalTokens + next.usage.totalTokens;
  assert.deepEqual(next.budget, { limitTokens: 50000, usedTokens, remainingTokens: 50000 - usedTokens });
  const denied = await agent.run('red', { budget: { ...budget, limitTokens: usedTokens } });
  assert.equal(denied.finishReason, FinishReason.BudgetExceeded);
  assert.equal(denied.toResponse().status, 429);
});

test('cancellation during a read preserves billed work and never saves', async () => {
  const controller = new AbortController();
  const stock = tool({
    kind: ToolKind.Read,
    description: 'stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute() {
      controller.abort();
      return { count: 4 };
    },
  });
  const agent = createAgent({ model: aiSdk(provider), tools: { stock } });
  const turn = await consume(agent.runStreamed('red', { signal: controller.signal }));
  assert.equal(turn.finishReason, FinishReason.Cancelled);
  assert.equal('output' in turn, false);
  assert.ok(turn.usage.totalTokens > 0);
  assert.equal((await agent.resumeThread(turn.threadId).run('red')).errorCode, 'thread_not_found');
});

test('a step limit is distinguishable from a provider failure', async () => {
  const turn = await createAgent({ model: aiSdk(provider), tools }).run('red', { limits: { maxSteps: 1 } });
  assert.equal(turn.finishReason, FinishReason.MaxSteps);
  assert.equal(turn.toResponse().status, 422);
});

test('bounded memory evicts by last successful save and never silently restarts a thread', async () => {
  const { memoryThreadStore } = await import('@agent-inside/core');
  assert.throws(() => memoryThreadStore(0), RangeError);
  const agent = createAgent({ model: aiSdk(provider), tools }).threads({ conversations: memoryThreadStore(2) });
  const first = await agent.run('red', { scope: ['local'] });
  const second = await agent.run('blue', { scope: ['local'] });
  await agent.run('blue', { scope: ['local'], threadId: first.threadId });
  await agent.run('red', { scope: ['local'] });
  const missing = await agent.resumeThread(second.threadId, { scope: ['local'] }).run('red');
  assert.equal(missing.errorCode, 'thread_not_found');
  assert.equal(missing.usage.totalTokens, 0);
  assert.equal((await agent.run('red', { scope: ['local'], threadId: first.threadId })).finishReason, 'completed');
});

test('a fresh agent restores the file store only for the original owner and tool set', async t => {
  const { fileThreads } = await import('../../../../examples/typescript/file-threads.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'agent-inside-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async () =>
    createAgent({ model: aiSdk(provider), tools }).threads({ conversations: await fileThreads(directory) });
  const options = { scope: ['venue', 'staff'] };
  const first = await (await open()).run('red', options);
  const agent = await open();
  const { threadId } = first;
  assert.equal((await agent.run('blue', { ...options, scope: ['other'], threadId })).errorCode, 'thread_not_found');
  await assert.rejects(agent.run('blue', { ...options, allowedTools: [], threadId }), /allowedTools/);
  const next = await agent.run('blue', { ...options, threadId });
  assert.equal(next.finishReason, 'completed');
  assert.equal(next.threadId, threadId);
});

test('separate store instances lock the entire turn under the opaque conversation key', async () => {
  const rows = new Map(),
    locks = new Map();
  let acquired = 0;
  function connect() {
    let locked;
    const conversations = {
      async withLock(key, work) {
        const previous = locks.get(key) ?? Promise.resolve();
        let release;
        locks.set(
          key,
          new Promise(resolve => {
            release = resolve;
          }),
        );
        await previous;
        locked = key;
        acquired++;
        try {
          return await work();
        } finally {
          locked = undefined;
          release();
        }
      },
      async load(key) {
        assert.equal(JSON.parse(key).lock, locked);
        return rows.get(key);
      },
      async save(key, state) {
        assert.equal(JSON.parse(key).lock, locked);
        rows.set(key, state);
      },
    };
    return createAgent({ model: aiSdk(provider), tools }).threads({ conversations });
  }
  const a = connect(),
    b = connect(),
    scope = ['owner'];
  const first = await a.run('initial', { scope });
  const threadId = first.threadId;
  const [second, third] = await Promise.all([
    a.run('red', { threadId, scope }),
    b.resumeThread(threadId, { scope }).runStreamed('blue').result,
  ]);
  assert.equal(acquired, 3);
  assert.deepEqual(JSON.parse([...rows.values()][0]).state.recent, [
    'initial',
    first.text,
    'red',
    second.text,
    'blue',
    third.text,
  ]);
});

test('a lock failure cannot replay tools or discard billed usage', async () => {
  let saves = 0;
  const conversations = {
    async load() {},
    async save() {
      saves++;
    },
    async withLock(key, run) {
      await run();
      return run();
    },
  };
  const agent = createAgent({ model: aiSdk(provider), tools }).threads({ conversations });
  const turn = await agent.run('red', { scope: ['local'] });
  assert.equal(turn.errorCode, 'internal_error');
  assert.ok(turn.usage.totalTokens > 0);
  assert.equal(saves, 1);
});

test('a JSON-shaped explicit account cannot consume an owner balance, but named budgets share across handles', async () => {
  const { memoryBudgetStore } = await import('@agent-inside/core');
  const store = memoryBudgetStore();
  const agent = createAgent({ model: aiSdk(provider), tools });
  const limitTokens = 17;
  const scope = ['shop'];
  const budget = { store, limitTokens, accountId: JSON.stringify(scope) };
  const owner = await agent.run('red', { scope, budget: { store, limitTokens } });
  assert.equal(owner.budget.remainingTokens, 0);
  const named = await agent.run('red', { scope: ['other'], budget });
  assert.equal(named.finishReason, 'completed');
  const fixed = createAgent({ model: aiSdk(provider), tools });
  assert.equal((await fixed.run('red', { budget })).finishReason, 'budget_exceeded');
  for (const accountId of ['', null, 17])
    await assert.rejects(agent.run('red', { budget: { limitTokens, accountId } }), TypeError);
});

test('each direction requires complete metering across generation and decision calls', async () => {
  const partial = await createAgent({ model: aiSdk(provider), tools }).run('red');
  assert.equal(partial.usage.inputTokens, null);
  assert.equal(partial.usage.outputTokens, null);
  const metered = {
    ...provider,
    async jev(request) {
      return { ...(await provider.jev(request)), inputTokens: 1, outputTokens: 0 };
    },
  };
  const { usage } = await createAgent({ model: aiSdk(metered), tools }).run('red');
  assert.ok(usage.inputTokens > 0 && usage.outputTokens > 0);
  assert.equal(usage.inputTokens + usage.outputTokens, usage.totalTokens);
});

test('an explicit conversation store requires ownership before any read or write', async () => {
  let touched = 0;
  const conversations = {
    async load() {
      touched++;
    },
    async save() {
      touched++;
    },
  };
  const agent = createAgent({ model: aiSdk(provider), tools }).threads({ conversations });
  assert.throws(() => agent.startThread(), /scope/);
  assert.throws(() => agent.resumeThread('other'), /scope/);
  await assert.rejects(async () => agent.run('red'), /scope/);
  await assert.rejects(agent.runStreamed('red').result, /scope/);
  assert.equal(touched, 0);
});

test('a manual context change hides earlier results before the next generation', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    enabled: ctx => ctx.canRead,
    inputSchema: z.object({ sku: z.string() }),
    execute: () => ({ count: 17 }),
  });
  const agent = createAgent({ model: aiSdk(provider), tools: { stock } });
  const scope = ['venue', 'alice'];
  const first = await agent.run('red', { scope, context: { canRead: true } });
  assert.equal(first.finishReason, 'completed');
  const next = await agent.run('blue', { scope, threadId: first.threadId, context: { canRead: false } });
  assert.equal(next.errorCode, 'thread_not_found');
  assert.equal(next.usage.totalTokens, 0);
});

test('a fixed catalog change also isolates history without any enabled predicates', async () => {
  const rows = new Map();
  const storage = { conversations: { load: async k => rows.get(k), save: async (k, v) => rows.set(k, v) } };
  const scope = ['shop', 'user'];
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.object({ sku: z.string() }),
    execute: () => ({ count: 17 }),
  });
  const open = tools => createAgent({ model: aiSdk(provider), tools }).threads(storage);
  const { threadId } = await open({ stock }).run('red', { scope });
  const turn = await open({}).run('again', { scope, threadId });
  assert.equal(turn.errorCode, 'thread_not_found');
  assert.equal(turn.usage.totalTokens, 0);
});

test('a single AI SDK model skips difficulty-only inference and still reviews the answer', async () => {
  const { MockLanguageModelV3 } = await import('ai/test');
  const model = new MockLanguageModelV3({
    modelId: 'only',
    async doGenerate({ responseFormat }) {
      const text = responseFormat?.schema?.properties?.difficulty
        ? '{"difficulty":{"choice":"routine","confidence":1}}'
        : responseFormat?.schema
          ? '{"review":"accept"}'
          : 'Hello';
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  const single = aiSdk(model);
  const wrapped = { ...single, jev: single.jev.bind(single) };
  for (const [connection, stages] of [
    [single, ['generate', 'review']],
    [wrapped, ['generate', 'review']],
    [aiSdk(wrapped), ['classify', 'generate', 'review']],
  ]) {
    const result = await createAgent({ model: connection }).run('Hello');
    assert.equal(result.finishReason, 'completed');
    assert.deepEqual(
      result.usage.calls.map(call => call.stage),
      stages,
    );
  }
});

test('a portable read can be named other', () => {
  const other = tool({ kind: ToolKind.Read, description: 'Other items', execute: () => 1 });
  createAgent({ model: aiSdk(provider), tools: { other } });
});

test('locked threads expose resume only for catalogs with actions', async () => {
  const { lockedStore } = await import('./action-fixture.mjs');
  const storage = { conversations: lockedStore() };
  const owner = { scope: ['owner'] };
  const model = aiSdk(provider);
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Book',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    execute: assert.fail,
  });
  const agent = createAgent({ model, tools: { reserve } });
  for (const settings of [{ version: 'v1' }, { version: 'v1', checkpoints: true }])
    assert.equal(typeof agent.threads(storage, settings).startThread(owner).resume, 'function');
  const read = createAgent({
    model,
    tools: { stock: tool({ kind: ToolKind.Read, description: 'Stock', execute: () => 1 }) },
  });
  assert.equal(read.threads(storage, { version: 'v1', checkpoints: true }).startThread(owner).resume, undefined);
  assert.throws(() => read.threads(storage, { version: 'v1' }), /checkpoints/);
});
