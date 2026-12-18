import { historyKey, threadKey } from '../dist/conversation/thread-store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { threadSnapshot as codec } from '../dist/context/snapshot.js';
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
  op.result = [{ stock: 12, note: undefined }];
  const restored = codec.decode(codec.encode(state));
  assert.deepEqual(restored.history.observations[0].tools[0].result, [{ stock: 12 }]);
  assert.ok(Object.hasOwn(op.result[0], 'note'));
  for (const result of [NaN, Infinity, undefined, [undefined], { stock: Infinity }]) {
    op.result = result;
    assert.throws(() => codec.encode(state));
  }
  op.result = Object.defineProperty({ secret: 1 }, 'toJSON', { value: () => ({}) });
  assert.throws(() => codec.encode(state), /toJSON/);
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

import { memoryBudgetStore, ToolKind, tool } from '@agent-inside/core';
import { createAgent } from './runtime-fixture.mjs';
import { actionSdk, lockedStore } from './action-fixture.mjs';
import { z } from 'zod';
for (const resolution of ['approved', 'declined', 'expired', 'invalidated', 'save failed'])
  test('observe durable interrupt ' + resolution, async () => {
    const events = [];
    const { thread, store } = setup({
      onEvent(e) {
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
      events.map(e => e.resolution),
      resolution === 'save failed' ? [undefined] : [undefined, resolution],
    );
    assert.equal(events[0].type, 'interrupt.created');
    assert.doesNotMatch(JSON.stringify(events), /interruptId|Reserve red|sku/);
    if (resolution === 'approved') assert.equal(result.finishReason, 'completed');
  });
test('display the same action title during execution and approval without changing its identity', async () => {
  const events = [];
  const { thread, store } = setup({ title: 'Wine reservation', onEvent: event => events.push(event) });
  const { interrupt } = await thread.run('reserve');
  assert.equal(interrupt.title, 'Wine reservation');
  assert.equal(interrupt.summary, 'Reserve red');
  assert.equal([...store.rows.values()][0].interrupt.name, 'reserve');
  for (const type of ['tool.started', 'tool.completed']) {
    const event = events.find(e => e.type === type);
    assert.equal(event.name, 'reserve');
    assert.equal(event.title, interrupt.title);
  }
});

const scope = ['tenant', 'member'];
function setup({ title, recentCount, checkpoints = false, approval = true, onEvent, reconcile, execute } = {}) {
  const store = lockedStore(),
    log = [];
  const reserve = tool({
    kind: ToolKind.Action,
    title,
    inputSchema: z.object({ sku: z.string() }),
    description: 'Reserve',
    approval: approval ? 'required' : 'not_required',
    preview: () => ({ summary: 'Reserve red', revision: 'v1', changes: {} }),
    execute: execute ?? (() => ({ ok: true })),
    ...(reconcile && { reconcile }),
  });
  const agent = createAgent({
    tools: { reserve },
    provider: actionSdk(log),
    recentCount,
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
        recentCount: 0,
        checkpoints,
        execute(_, ctx) {
          keys.push(ctx.idempotencyKey);
          throw Error('lost');
        },
        reconcile({ idempotencyKey }) {
          lookups.push(idempotencyKey);
          return status;
        },
      });
      const first = await thread.run('reserve');
      const decision = approval ? { approved: true, interruptId: first.interrupt.interruptId } : null;
      if (approval) await thread.resume(decision);
      const saved = [...store.rows.values()][0];
      if (checkpoints) saved.execution.expiresAt = 0;
      function retry() {
        const t = agent.resumeThread(thread.id, { scope });
        return approval ? t.resume(decision) : t.recover(saved.execution.runId);
      }
      const count = log.length;
      assert.equal((await retry()).errorCode, 'thread_conflict');
      // Native callback results must not gain authority through JS key coercion.
      status = ['completed'];
      assert.equal((await retry()).errorCode, 'thread_conflict');
      assert.equal((await thread.run('other')).errorCode, 'thread_conflict');
      status = outcome;
      const save = store.save;
      store.save = async () => {
        throw Error('offline');
      };
      const failed = await retry();
      assert.equal(failed.errorCode, 'internal_error');
      assert.match(failed.text, outcome === 'completed' ? /completed/ : /not executed/);
      store.save = save;
      const [turn] = await Promise.all([retry(), retry()]);
      assert.match(turn.text, outcome === 'completed' ? /completed/ : /not executed/);
      assert.equal(log.length, count);
      assert.deepEqual([...store.rows.values()][0].recent, []);
      assert.equal(keys.length, 1);
      assert.ok(keys[0]);
      assert.deepEqual(lookups, Array(4).fill(keys[0]));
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
        approval: 'required',
        preview: () => ({ summary: 'Reserve red', revision: 'v1', changes: {} }),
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
    onEvent(e) {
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

test('snapshot wire fixtures have stable versions, indices and argument encoding', () => {
  const cases = JSON.parse(readFileSync(new URL('./snapshot-cases.v1.json', import.meta.url), 'utf8'));
  for (const { name, state, valid } of cases) {
    const data = JSON.stringify({ schemaVersion: 1, state });
    if (valid) assert.deepEqual(JSON.parse(codec.encode(codec.decode(data))).state, state, name);
    else assert.throws(() => codec.decode(data), undefined, name);
  }
});

for (const route of ['sdk', 'workers'])
  test(route + ' keeps user corrections through two compactions and a restart', async () => {
    const store = lockedStore(),
      threadId = crypto.randomUUID();
    const messages = [
      'France only',
      'Initial '.repeat(60),
      'Correction: Italy only',
      'Corrected '.repeat(60),
      'later',
      'reply',
      'other',
      'answer',
      'recent',
      'value',
    ];
    await store.save(
      historyKey(threadKey(threadId, ['local']), []),
      codec.encode({
        history: { messages, observations: [{ turn: 1, references: [{ id: 'internal-7' }] }] },
        recent: messages.slice(-6),
      }),
    );
    const seen = [],
      models = [];
    const choice = choice => ({ type: 'choice', choice, confidence: 1 });
    function decide({ questions }) {
      return {
        answers: questions.difficulty
          ? { difficulty: choice('routine') }
          : {
              review: choice('accept'),
              ...Object.fromEntries(
                Object.keys(questions)
                  .filter(k => k.startsWith('retain_'))
                  .map(k => [k, choice('keep')]),
              ),
            },
        tokens: 1,
      };
    }
    const sdk = actionSdk([]);
    sdk.jev = async input => decide(input);
    sdk.models.routine.doGenerate = async ({ prompt }) => {
      seen.push(prompt);
      return {
        content: [{ type: 'text', text: 'Updated' }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    };
    const { workersProvider } = await import('@agent-inside/core/cloudflare');
    const workers = workersProvider(
      {
        async run(_, body) {
          if (body.questions)
            return {
              result: { answers: decide(body).answers, usage: { input_tokens: 1, output_tokens: 1 } },
            };
          seen.push(body.input);
          const compact = body.tools.some(t => t.name === 'save_summary');
          return {
            status: 'completed',
            usage: { total_tokens: 2 },
            output: [
              {
                type: 'function_call',
                name: compact ? 'save_summary' : 'answer_question',
                arguments: JSON.stringify(compact ? { summary: 'Updated' } : { message: 'Updated' }),
              },
            ],
          };
        },
      },
      'gw',
    );
    for (let i = 0; i < 2; i++) {
      const agent = createAgent({
        provider: route === 'sdk' ? sdk : workers,
        compaction: {
          turns: 1,
          countTokens(s, m) {
            models.push(m);
            return s.length;
          },
        },
        storage: { conversations: store },
      });
      const turn = await agent.run('continue ' + i, { scope: ['local'], threadId });
      assert.equal(turn.finishReason, 'completed');
      const entry = turn.trace.find(t => t.stage === 'compact');
      assert.equal(entry.compaction.accepted, true);
      assert.ok(entry.compaction.beforeTokens > entry.compaction.afterTokens);
      assert.doesNotMatch(JSON.stringify(turn.trace), /Italy|internal-7/);
    }
    assert.equal(models.length, 4);
    const state = codec.decode(await store.load(historyKey(threadKey(threadId, ['local']), [])));
    assert.deepEqual(state.checkpoint.constraints.slice(0, 2), ['France only', 'Correction: Italy only']);
    assert.deepEqual(state.history.observations.find(r => r.turn === 1).references, [{ id: 'internal-7' }]);
    assert.match(JSON.stringify(seen.at(-1)), /Italy only/);
    assert.doesNotMatch(JSON.stringify(seen), /internal-7/);
  });

test('snapshot v1 JSON Schema changes require an explicit contract review', () => {
  const frozen = JSON.parse(
    readFileSync(new URL('../../../../test/fixtures/thread-snapshot.v1.schema.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(codec.schema(), frozen);
});

test('transcript projections reject a tokenizer with no model binding', async () => {
  const { openTranscript } = await import('@agent-inside/core/context');
  assert.throws(() => openTranscript([], { project: () => '', compaction: { countTokens: () => 1 } }), /countTokens/);
});

for (const recentCount of [0, 2, undefined])
  for (const approved of [true, false]) {
    test('display window survives confirmation ' + JSON.stringify({ recentCount, approved }), async () => {
      const { thread, store } = setup({ recentCount });
      const first = await thread.run('reserve');
      const recent = () => [...store.rows.values()][0].recent;
      assert.equal(recent().length, Math.min(2, recentCount ?? 6));
      await thread.resume({ interruptId: first.interrupt.interruptId, approved });
      assert.equal(recent().length, Math.min(4, recentCount ?? 6));
      assert.equal([...store.rows.values()][0].history.messages.length, 4);
    });
  }

test('recover looks up the business receipt after a committed action loses its response', async () => {
  const { approvedAction } = await import('@agent-inside/core/tools');
  const writes = [],
    lookups = [];
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    ...approvedAction(
      async () => 'receipt-1',
      async (_, key, request) => {
        writes.push([key, request.idempotencyKey]);
        throw Error('response lost');
      },
    ),
    async reconcile({ idempotencyKey }) {
      lookups.push(idempotencyKey);
      return writes.some(([key]) => key === idempotencyKey) ? 'completed' : 'unknown';
    },
  });
  const store = lockedStore();
  const budget = { accountId: 'shop', limitTokens: 50000, store: memoryBudgetStore() };
  function connect(startup) {
    return createAgent({
      provider: actionSdk([]),
      tools: { reserve },
      execution: { version: '1', checkpoints: true },
      storage: { conversations: store },
      budget: startup,
    });
  }
  const first = await connect(budget).run('reserve', { scope });
  const thread = connect().resumeThread(first.threadId, { scope });
  for (const other of [
    undefined,
    { ...budget, accountId: 'other' },
    { accountId: 'shop', monthlyTokens: 50000, store: budget.store },
  ]) {
    assert.equal((await thread.recover(first.runId, { budget: other })).errorCode, 'thread_conflict');
  }
  assert.deepEqual(lookups, []);
  assert.equal(writes.length, 1);
  const resumed = await thread.recover(first.runId, { budget });
  assert.equal(resumed.finishReason, 'completed');
  assert.deepEqual(writes, [['receipt-1', 'receipt-1']]);
  assert.deepEqual(lookups, ['receipt-1']);
});

test('a v1 pending action survives a change in schema field order', async () => {
  const store = lockedStore();
  const writes = [];
  function connect(shape) {
    const reserve = tool({
      kind: 'action',
      description: 'Reserve',
      inputSchema: z.object(shape),
      approval: 'required',
      preview: () => ({ summary: 'Reserve red', revision: '1', changes: {} }),
      execute: input => writes.push(input),
    });
    return createAgent({
      provider: actionSdk([]),
      tools: { reserve },
      execution: { version: '1', interrupts: true },
      storage: { conversations: store },
    });
  }
  const sku = z.string(),
    qty = z.number().default(2);
  const first = await connect({ sku, qty }).run('reserve', { scope });
  const row = [...store.rows.values()][0];
  assert.equal(row.interrupt.args, '{"sku":"red","qty":2}');
  const thread = connect({ qty, sku }).resumeThread(first.threadId, { scope });
  await thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
  assert.deepEqual(writes, [{ sku: 'red', qty: 2 }]);
});

test('reject misplaced transcripts, misspelled settings and unrecoverable reservations at registration', () => {
  const provider = actionSdk([]);
  const tools = {
    stock: tool({ kind: ToolKind.Read, description: 'stock', inputSchema: z.object({}), execute: () => 1 }),
  };
  const execution = { version: 'v1', checkpoints: true };
  const options = { provider, tools, execution, storage: { conversations: lockedStore() } };
  assert.throws(() => createAgent({ provider, transcript: {} }), /request schema/);
  assert.throws(() => createAgent({ provider, limits: { maxTokens: 100, maxStep: 1 } }), /maxStep/);
  assert.throws(() => createAgent({ ...options, execution: { ...execution, ttl: 1 } }), /ttl/);
  const budget = {
    maxTurnTokens: 100,
    maxOutputTokens: 30,
    async reserve() {
      throw Error('unused');
    },
  };
  assert.throws(() => createAgent({ ...options, budget }), /identifiable token allowance/);
});

test('an omitted projection drops the whole exchange while retaining host references', async () => {
  const store = lockedStore();
  const reserve = {
    tool: tool({
      kind: 'read',
      description: 'Read reservation',
      inputSchema: z.object({ sku: z.string() }),
      execute: async () => 'private-result',
    }),
    retain: () => undefined,
    references: () => 'host-only',
  };
  const agent = createAgent({
    provider: actionSdk([]),
    tools: { reserve },
    storage: { conversations: store },
  });
  const turn = await agent.run('reserve', { scope: ['shop'] });
  assert.equal(turn.finishReason, 'completed');
  const [state] = store.rows.values();
  const saved = state.history.observations.at(-1);
  assert.equal(saved.tools, undefined);
  assert.deepEqual(saved.references, [{ name: 'reserve', value: 'host-only' }]);
  assert.doesNotMatch(JSON.stringify(state), /private-result/);
});

for (const checkpoints of [false, true])
  test('dates use the same UTC representation in model and history, checkpoints=' + checkpoints, async () => {
    const store = lockedStore();
    const log = [];
    const when = new Date(0);
    const reserve = tool({
      kind: ToolKind.Read,
      inputSchema: z.object({ sku: z.string() }),
      description: 'stock',
      execute: () => [{ when, note: undefined }],
    });
    const agent = createAgent({
      provider: actionSdk(log),
      tools: { reserve },
      storage: { conversations: store },
      ...(checkpoints && { execution: { version: '1', checkpoints } }),
    });
    const turn = await agent.run('stock', { scope: ['shop'] });
    assert.equal(turn.finishReason, 'completed');
    assert.match(JSON.stringify(log), /1970-01-01T00:00:00.000Z/);
    const [state] = store.rows.values();
    assert.deepEqual(state.history.observations.at(-1).tools[0].result, [{ when: when.toISOString() }]);
  });

for (const completed of [true, false]) {
  test('cancelling a dispatched approval preserves its outcome, completed=' + completed, async () => {
    const controller = new AbortController();
    let writes = 0;
    const { thread } = setup({
      checkpoints: true,
      execute() {
        writes++;
        controller.abort();
        if (!completed) throw Error('lost receipt');
      },
    });
    const { interrupt } = await thread.run('reserve');
    const decision = { approved: true, interruptId: interrupt.interruptId };
    const result = await thread.resume(decision, { signal: controller.signal });
    assert.equal(result.finishReason, 'cancelled');
    assert.equal(result.text, completed ? 'Action completed.' : 'Action outcome unknown. Check before retrying.');
    assert.equal((await result.toResponse().json()).message, result.text);
    assert.equal((await thread.resume(decision)).text, result.text);
    assert.equal(writes, 1);
  });
}

test('recovery does not coerce a malformed write state to completed', async () => {
  const { prepareTurn } = await import('../dist/agent/transition.js');
  const execution = {
    checkpoints: { version: 'v1', writes: new Set(['reserve']) },
    finishWrite: () => assert.fail('invalid receipt was acknowledged'),
  };
  const row = {
    runId: 'id',
    version: 'v1',
    expiresAt: Date.now() + 60000,
    message: 'reserve',
    write: { name: 'reserve', state: ['completed'] },
  };
  const result = await prepareTurn(
    'thread',
    { kind: 'recover', runId: 'id' },
    { key: 'key', state: { execution: row } },
    {},
    execution,
    {},
    async () => true,
  );
  assert.equal(result.errorCode, 'thread_conflict');
});

test('a cheaper quote needs fresh consent and cannot replace the original spending limit', async () => {
  let price = 19500,
    writes = 0,
    blocked = 0;
  const limit = 20000; // Loaded from the original request by the host.
  const reserve = tool({
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'required',
    preview() {
      if (price > limit) {
        blocked++;
        throw Error('Over budget');
      }
      return { revision: String(price), summary: 'Reserve', changes: { totalJPY: { after: price } } };
    },
    execute() {
      writes++;
    },
  });
  const agent = createAgent({
    provider: actionSdk([]),
    tools: { reserve },
    execution: { interrupts: true, version: 'v1' },
    storage: { conversations: lockedStore() },
  });
  const thread = agent.startThread({ scope });
  const first = await thread.run('Reserve up to 20000 JPY');
  const approve = turn => thread.resume({ interruptId: turn.interrupt.interruptId, approved: true });
  price = 18000;
  const next = await approve(first);
  assert.notEqual(first.interrupt.interruptId, next.interrupt.interruptId);
  assert.equal(next.interrupt.changes.totalJPY.after, 18000);
  assert.equal((await approve(first)).errorCode, 'invalid_request');
  price = 20500;
  const stopped = await approve(next);
  assert.equal(stopped.interrupt, undefined);
  assert.deepEqual([blocked, writes], [1, 0]);
});

test('snapshot encoding rejects a recent list whose iterator hides an inconsistent storage order', () => {
  class LatestFirst extends Array {
    *[Symbol.iterator]() {
      for (let i = this.length - 1; i >= 0; i--) yield this[i];
    }
  }
  const history = { messages: ['question', 'answer'] };
  const recent = new LatestFirst('answer', 'question');
  assert.throws(() => codec.encode({ history, recent }), /Inconsistent thread snapshot/);
});
