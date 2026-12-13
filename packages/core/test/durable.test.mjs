import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { threadSnapshot as codec } from '@agent-inside/core';
const fixture = readFileSync(new URL('./snapshot.v1.json', import.meta.url), 'utf8');
test('portable snapshots preserve checkpoints, reject missing pairs, nonfinite numbers and conflicting receipts', () => {
  const state = codec.decode(fixture);
  assert.deepEqual(JSON.parse(codec.encode(state)), JSON.parse(fixture));
  assert.equal(codec.schema().properties.schemaVersion.const, 1);
  assert.throws(() => codec.decode(fixture.replace('schemaVersion', 'schema_version')));
  assert.throws(() => codec.decode(fixture.replace('Version":1', 'Version":2')));
  assert.throws(() => codec.encode({ ...state, recent: ['blue', '12'] }));
  const raw = fixture.replace('"sku"', '"__proto__":1,"sku"');
  assert.deepEqual(codec.decode(raw), JSON.parse(raw).state);
  const op = state.history.observations[0].tools[0];
  for (const result of [NaN, Infinity, undefined]) {
    op.result = result;
    assert.throws(() => codec.encode(state));
  }
  op.result = 12;
  state.execution = {
    version: '1',
    runId: 'id',
    expiresAt: 123,
    totalTokens: 3,
    message: 'red',
    facts: [],
    write: { name: 'reserve', key: 'key', state: 'claimed' },
  };
  state.interrupt = { interruptId: 'other', name: 'reserve', state: 'claimed', version: '1' };
  assert.throws(() => codec.encode(state));
  state.interrupt.interruptId = 'key';
  Object.defineProperty(state, 'toJSON', { value: () => ({ history: state.history, recent: state.recent }) });
  assert.deepEqual(codec.decode(codec.encode(state)), state);
});

import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { actionSdk, lockedStore } from './action-fixture.mjs';
import { z } from 'zod';
for (const resolution of ['approved', 'declined', 'expired', 'invalidated', 'save failed'])
  test('observe durable interrupt ' + resolution, async () => {
    const events = [];
    const { thread, store } = setup({
      onEvent: (e) => {
        if (e.type.startsWith('interrupt.')) {
          events.push(e);
          throw Error('audit offline');
        }
      },
    });
    const first = await thread.run('reserve');
    const state = [...store.rows.values()][0];
    if (resolution === 'expired') state.interrupt.expiresAt = 0;
    if (resolution === 'invalidated') state.interrupt.resourceVersion = 'changed';
    if (resolution === 'save failed')
      store.save = async () => {
        throw Error('offline');
      };
    const decision = { interruptId: first.interrupt.interruptId, approved: resolution !== 'declined' };
    const result = await thread.resume(decision);
    await thread.resume(decision);
    assert.deepEqual(
      events.map((e) => e.resolution),
      resolution === 'save failed' ? [undefined] : [undefined, resolution],
    );
    assert.equal(events[0].type, 'interrupt.created');
    assert.doesNotMatch(JSON.stringify(events), /interruptId|Reserve red|sku/);
    if (resolution === 'approved') assert.equal(result.finishReason, 'completed');
  });
const scope = ['tenant', 'member'];
function setup({ checkpoints = false, approval = true, onEvent, reconcile, execute } = {}) {
  const store = lockedStore(),
    log = [];
  const reserve = tool({
    kind: ToolKind.Action,
    inputSchema: z.object({ sku: z.string() }),
    description: 'Reserve',
    approve: () => (approval ? { summary: 'Reserve red', version: 'v1' } : true),
    execute: execute ?? (() => ({ ok: true })),
    ...(reconcile && { reconcile }),
  });
  const agent = createAgent({
    tools: { reserve },
    provider: actionSdk(log),
    execution: { interrupts: true, version: 'v1', checkpoints },
    storage: { conversations: store },
    onEvent,
  });
  const thread = agent.startThread({ scope });
  return { store, log, thread, agent };
}
for (const [approval, checkpoints] of [
  [true, true],
  [true, false],
  [false, true],
])
  for (const outcome of ['completed', 'not_executed']) {
    test('reconcile ' + JSON.stringify({ approval, checkpoints, outcome }), async () => {
      const keys = [],
        lookups = [];
      let status = 'unknown';
      const { agent, thread, store, log } = setup({
        approval,
        checkpoints,
        execute: (_, ctx) => {
          keys.push(ctx.idempotencyKey);
          throw Error('lost');
        },
        reconcile: ({ idempotencyKey }) => {
          lookups.push(idempotencyKey);
          return status;
        },
      });
      const first = await thread.run('reserve');
      const decision = approval ? { approved: true, interruptId: first.interrupt.interruptId } : null;
      if (approval) await thread.resume(decision);
      const saved = [...store.rows.values()][0];
      if (checkpoints) saved.execution.expiresAt = 0;
      const retry = () => {
        const t = agent.resumeThread(thread.id, { scope });
        return approval ? t.resume(decision) : t.recover(saved.execution.runId);
      };
      const count = log.length;
      assert.equal((await retry()).errorCode, 'thread_conflict');
      assert.equal((await thread.run('other')).errorCode, 'thread_conflict');
      status = outcome;
      const save = store.save;
      store.save = async () => {
        throw Error('offline');
      };
      assert.equal((await retry()).errorCode, 'internal_error');
      store.save = save;
      const [turn] = await Promise.all([retry(), retry()]);
      assert.match(turn.text, outcome === 'completed' ? /completed/ : /not executed/);
      assert.equal(log.length, count);
      assert.equal(keys.length, 1);
      assert.ok(keys[0]);
      assert.deepEqual(lookups, Array(3).fill(keys[0]));
    });
  }

test('old approval cannot resolve a newer request and duplicate submissions do no work', async () => {
  let writes = 0;
  const { store, thread, log } = setup({ execute: () => ++writes });
  const first = await thread.run('reserve');
  const stale = { interruptId: first.interrupt.interruptId, approved: true };
  await thread.resume({ ...stale, approved: false });
  const again = createAgent({
    provider: actionSdk(log),
    storage: { conversations: store },
    execution: { interrupts: true, version: 'v1' },
    tools: {
      reserve: tool({
        kind: ToolKind.Action,
        inputSchema: z.object({ sku: z.string() }),
        description: 'Reserve',
        approve: () => ({ summary: 'Reserve red', version: 'v1' }),
        execute: () => ++writes,
      }),
    },
  }).resumeThread(thread.id, { scope });
  const next = await again.run('reserve');
  const valid = { ...stale, interruptId: next.interrupt.interruptId };
  const calls = log.length;
  assert.equal((await again.resume(stale)).errorCode, 'invalid_request');
  assert.equal(writes, 0);
  await Promise.all([again.resume(valid), again.resume(valid)]);
  assert.equal(writes, 1);
  assert.equal(log.length, calls);
});
test('abandoning progress and a failing observer cannot discard a completed tool or charges', async () => {
  let writes = 0;
  const { thread, store } = setup({
    checkpoints: true,
    approval: false,
    onEvent: (e) => {
      if (e.type === 'tool.completed') throw Error('observer offline');
    },
    execute: () => ++writes,
  });
  const run = thread.runStreamed('reserve', { budget: { limitTokens: 10000 } });
  for await (const e of run.events) if (e.type === 'tool.started') break;
  const turn = await run.result;
  assert.equal(turn.finishReason, 'completed');
  assert.equal(writes, 1);
  assert.ok(turn.usage.totalTokens > 0);
  assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
  assert.equal([...store.rows.values()][0].recent.at(-1), turn.text);
});
