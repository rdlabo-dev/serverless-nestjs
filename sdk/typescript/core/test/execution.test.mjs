import assert from 'node:assert/strict';
import test from 'node:test';
import { tool as sdkTool } from 'ai';
import { z } from 'zod';
import { ToolKind, tool } from '@agent-inside/core';
import { fixtureAgent as createAgent } from './runtime-fixture.mjs';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { actionSdk, lockedStore } from './action-fixture.mjs';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

for (const kind of ['direct', 'sdk'])
  test(kind + ' ephemeral data travels only to this model invocation', async () => {
    const store = lockedStore(),
      log = [],
      events = [];
    const sdk = actionSdk(log);
    sdk.jev = async q => {
      const r = await localProvider.jev(q);
      if (r.answers.read) r.answers.read.choice = 'other';
      return r;
    };
    sdk.models.routine.doGenerate = async ({ prompt }) => {
      log.push(prompt);
      return {
        content: [{ type: 'text', text: 'Done' }],
        finishReason: { unified: 'stop' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    };
    const agent = register(
      kind === 'direct' ? direct(log) : sdk,
      {
        stock: tool({
          kind: ToolKind.Read,
          inputSchema,
          description: 'read',
          execute: () => ({ unit: 'bottles' }),
        }),
      },
      store,
    );
    const thread = agent.startThread({ scope });
    const ephemeral = { screen: 'transient-42' };
    const running = thread.run('red', { onEvent: e => events.push(e), ephemeral, context: { secret: 'private-42' } });
    ephemeral.screen = 'changed-42';
    const turn = await running;
    assert.equal(turn.finishReason, 'completed');
    assert.match(JSON.stringify(log), /transient-42/);
    assert.doesNotMatch(JSON.stringify(log), /private-42|changed-42/);
    assert.doesNotMatch(JSON.stringify([[...store.rows.values()], events]), /transient-42/);
    log.length = 0;
    await thread.run('again');
    assert.doesNotMatch(JSON.stringify(log), /transient-42/);
    await assert.rejects(thread.run('red', { ephemeral: { bad: Infinity } }));
    await assert.rejects(thread.run('red', { ephemeral: { bad: '€'.repeat(6000) } }));
  });
const scope = ['tenant', 'user'];
const inputSchema = z.object({ sku: z.string() });
function register(provider, tools, conversations, options = {}) {
  return createAgent({
    provider,
    tools,
    storage: { conversations },
    execution: { version: '1', checkpoints: true },
    ...options,
  });
}
function checkpoint(store) {
  return Array.from(store.rows.values())[0].execution;
}
function rejectFinal(store) {
  const save = store.save;
  store.save = async (key, state) => {
    if (!JSON.parse(state).state.execution && !JSON.parse(state).state.interrupt) {
      store.save = save;
      throw Error('offline');
    }
    return save(key, state);
  };
}
function direct(log, hint = 'other', reviews) {
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  return workersProvider(
    {
      async run(_, body) {
        if (body.questions?.review) reviews?.push(body.state);
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice(hint) }
                : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        log.push(body);
        const read =
          !body.input.some(item => item.role === 'user' && item.content.includes('outputOmitted')) &&
          !JSON.stringify(body.input).includes('bottles');
        return {
          status: 'completed',
          output: [
            {
              type: 'function_call',
              name: read ? 'stock' : 'answer_question',
              arguments: JSON.stringify(read ? { sku: 'red' } : { message: '12 bottles' }),
            },
          ],
          usage: { total_tokens: 3 },
        };
      },
    },
    'gw',
  );
}
for (const kind of ['direct', 'sdk'])
  test(kind + ' recovers read evidence under the same owner without another lookup', async () => {
    let calls = 0;
    const store = lockedStore(),
      log = [];
    const tools = {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Read',
        inputSchema,
        execute() {
          calls++;
          return { sku: 'red', count: 12, unit: 'bottles' };
        },
      }),
    };
    const create = () => register(kind === 'direct' ? direct(log, 'stock') : localProvider, tools, store);
    rejectFinal(store);
    const thread = create().startThread({ scope });
    const first = await thread.run('red');
    assert.equal(first.errorCode, 'internal_error');
    const { runId, totalTokens } = checkpoint(store);
    assert.equal(first.runId, runId);
    assert.ok(totalTokens > 0);
    const reopen = create().resumeThread(thread.id, { scope });
    assert.equal((await reopen.run('replace')).errorCode, 'thread_conflict');
    assert.equal((await reopen.recover('other')).errorCode, 'thread_conflict');
    assert.equal(
      (
        await create()
          .resumeThread(thread.id, { scope: ['other'] })
          .recover(runId)
      ).errorCode,
      'thread_not_found',
    );
    const recovered = await reopen.recover(runId);
    assert.equal(recovered.runId, first.runId);
    assert.equal(recovered.finishReason, 'completed');
    assert.match(recovered.text, /12/);
    assert.equal(calls, 1);
    assert.equal(checkpoint(store), undefined);
    assert.equal((await reopen.recover(runId)).errorCode, 'thread_conflict');
  });
for (const kind of ['direct', 'sdk'])
  test(kind + ' keeps the same read evidence for follow-ups after recovery', async () => {
    async function run(recover) {
      const store = lockedStore(),
        log = [];
      const sdk = actionSdk([]);
      sdk.models.routine.doGenerate = async input => {
        log.push(input.prompt);
        return localProvider.models.routine.doGenerate(input);
      };
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Read stock',
        inputSchema,
        execute(args) {
          const { sku } = args;
          args.sku = 'blue';
          return { sku, count: 12, unit: 'bottles', id: 'inventory-42' };
        },
      });
      const agent = register(kind === 'direct' ? direct(log) : sdk, { stock }, store);
      const thread = agent.startThread({ scope });
      const first = await thread.run('red', recover ? { limits: { maxSteps: 1 } } : {});
      if (recover) assert.equal(first.finishReason, 'max_steps');
      const turn = recover ? await thread.recover(first.runId) : first;
      assert.equal(turn.finishReason, 'completed');
      assert.doesNotMatch(turn.text, /inventory-42/);
      const { history } = [...store.rows.values()][0];
      log.length = 0;
      await agent.resumeThread(thread.id, { scope }).run('What was its ID?');
      assert.match(JSON.stringify(log[0]), /inventory-42/);
      return history.observations;
    }
    const normal = await run(false);
    assert.equal(normal[0].tools[0].result.id, 'inventory-42');
    assert.equal(normal[0].tools[0].args.sku, 'red');
    assert.deepEqual(await run(true), normal);
  });
for (const reason of ['arguments', 'lookup'])
  test('restored read completes repair without a second lookup (' + reason + ')', async () => {
    const provider = actionSdk([]);
    const calls = [],
      choices = [];
    let recovering = false;
    provider.jev = async input => {
      const result = await localProvider.jev(input);
      if (recovering && choices.length === 1 && result.answers.review) result.answers.review.choice = reason;
      return result;
    };
    provider.models.routine.doGenerate = async ({ toolChoice }) => {
      const step = recovering ? choices.push(toolChoice?.type) : 0;
      const read = !step || step === 2 || (step === 1 && reason === 'arguments');
      const part = read
        ? {
            type: 'tool-call',
            toolName: 'stock',
            toolCallId: 'read' + step,
            input: JSON.stringify({ sku: step === 1 ? 'blue' : 'red' }),
          }
        : { type: 'text', text: '12 bottles' };
      return {
        content: [part],
        finishReason: { unified: read ? 'tool-calls' : 'stop' },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    };
    const stock = tool({
      kind: ToolKind.Read,
      inputSchema,
      description: 'Stock',
      execute({ sku }) {
        calls.push(sku);
        return { sku, count: 12 };
      },
    });
    const store = lockedStore();
    const thread = register(provider, { stock }, store).startThread({ scope });
    const first = await thread.run('red', { limits: { maxSteps: 1 } });
    assert.equal(checkpoint(store).facts.length, 1);
    recovering = true;
    const result = await thread.recover(first.runId);
    assert.equal(result.finishReason, 'completed');
    assert.equal(result.text, '12 bottles');
    assert.equal(choices.length, 3);
    const { history } = [...store.rows.values()][0];
    assert.equal(history.observations[0].tools.filter(t => t.result?.sku === 'red').length, 1);
    assert.deepEqual(calls, ['red']);
    assert.equal(checkpoint(store), undefined);
  });
for (const uncertain of [true, false])
  test('immediate write survives loss, uncertain=' + uncertain, async () => {
    let calls = 0;
    const store = lockedStore(),
      log = [];
    const tools = {
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'not_required',
        execute(_, ctx) {
          calls++;
          assert.ok(ctx.idempotencyKey);
          if (uncertain) throw Error('lost reply');
          return { secret: 'private' };
        },
      }),
    };
    if (!uncertain) rejectFinal(store);
    const thread = register(actionSdk(log), tools, store).startThread({ scope });
    const first = await thread.run('reserve');
    assert.equal(first.text, uncertain ? 'Action outcome unknown. Check before retrying.' : 'Action completed.');
    const row = checkpoint(store);
    assert.equal(await thread.discard(row.runId), false);
    assert.equal(row.write.state, uncertain ? 'claimed' : 'completed');
    assert.doesNotMatch(JSON.stringify(row), /private/);
    const before = log.length;
    if (!uncertain) {
      rejectFinal(store);
      const failed = await thread.recover(row.runId);
      assert.equal(failed.errorCode, 'internal_error');
      assert.equal(failed.text, 'Action completed.');
    }
    const turn = await thread.recover(row.runId);
    assert.equal(log.length, before);
    if (uncertain) assert.equal(turn.errorCode, 'thread_conflict');
    else assert.equal(turn.finishReason, 'completed');
    assert.equal(calls, 1);
  });

for (const mode of ['abort', 'expire'])
  test('release unexecuted claim on ' + mode, async t => {
    let calls = 0;
    const ctrl = new AbortController(),
      store = lockedStore(),
      save = store.save;
    const tools = {
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'not_required',
        execute: () => ++calls,
      }),
    };
    store.save = async (key, row) => {
      await save(key, row);
      if (JSON.parse(row).state.execution?.write?.state === 'claimed') {
        if (mode === 'abort') ctrl.abort();
        else t.mock.method(Date, 'now', () => JSON.parse(row).state.execution.expiresAt);
      }
    };
    const thread = register(actionSdk([]), tools, store).startThread({ scope });
    const result = await thread.run('reserve', { signal: ctrl.signal });
    assert.notEqual(result.finishReason, 'completed');
    assert.equal(calls, 0);
    assert.equal(checkpoint(store), undefined);
  });

test('direct recovery retains the aggregate output cap and clears stale approvals', async () => {
  const store = lockedStore(),
    log = [];
  const tools = {
    stock: tool({
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema,
      execute: () => ({ privatePayload: 'Z'.repeat(1400) }),
    }),
  };
  const grant = { limits: { maxToolOutputBytes: 128 } };
  const agent = register(direct(log), tools, store);
  const thread = agent.resumeThread(crypto.randomUUID(), { scope });
  const state = { access: JSON.stringify(['stock']), history: { messages: [] }, recent: [] };
  const load = store.load;
  store.load = async key => (await load(key)) ?? JSON.stringify({ schemaVersion: 1, state });
  state.interrupt = {
    state: 'pending',
    expiresAt: 1,
    interruptId: 'old',
    name: 'reserve',
    version: '1',
    previewJson: '1',
    summary: 'old',
    input: '{}',
    args: '{}',
  };
  rejectFinal(store);
  const first = await thread.run('red', grant);
  const id = first.trace[0].runId;
  assert.equal(checkpoint(store).runId, id);
  log.length = 0;
  const turn = await thread.recover(id, grant);
  assert.equal(turn.finishReason, 'completed');
  assert.match(JSON.stringify(log), /outputOmitted/);
  assert.doesNotMatch(JSON.stringify(log), /ZZZZ/);
});

for (const approved of [true, false])
  test('checkpointed approval ends without inference: ' + approved, async () => {
    const store = lockedStore(),
      log = [];
    let writes = 0;
    const tools = {
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'required',
        preview: () => ({ summary: 'Confirm red', revision: '1', changes: {} }),
        execute() {
          writes++;
          return { privateId: 'hidden-id' };
        },
        reply: () => 'Red reserved.',
      }),
    };
    const agent = register(actionSdk(log), tools, store);
    const thread = agent.startThread({ scope });
    const first = await thread.run('reserve');
    assert.equal(first.finishReason, 'interrupted');
    const decision = { interruptId: first.interrupt.interruptId, approved };
    const runId = checkpoint(store).runId;
    assert.equal((await thread.recover(runId)).errorCode, 'thread_conflict');
    const before = log.length;
    const second = await agent.resumeThread(thread.id, { scope }).resume(decision);
    assert.equal(second.finishReason, 'completed');
    assert.equal(writes, approved ? 1 : 0);
    assert.equal(second.usage.totalTokens, 0);
    assert.equal(log.length, before);
    assert.doesNotMatch(JSON.stringify([second, log, [...store.rows.values()]]), /hidden-id/);
    assert.equal(second.text, approved ? 'Red reserved.' : 'Action declined. No action taken.');
    assert.deepEqual([...store.rows.values()][0].recent, ['reserve', second.text]);
    assert.equal(checkpoint(store), undefined);
    assert.equal((await thread.resume(decision)).usage.totalTokens, 0);
    assert.equal(writes, approved ? 1 : 0);
  });

test('a checkpoint cannot move its run budget to another worker account or drop it', async () => {
  const store = lockedStore(),
    log = [];
  let writes = 0;
  const tools = {
    reserve: tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema,
      approval: 'required',
      preview: () => ({ summary: 'red', revision: '1', changes: {} }),
      execute: () => ++writes,
    }),
  };
  const create = () => register(actionSdk(log), tools, store);
  const settings = accountId => (accountId ? { budget: { accountId, limitTokens: 50000 } } : {});
  const thread = create().startThread({ scope });
  const first = await thread.run('reserve', settings('a'));
  const decision = { interruptId: first.interrupt.interruptId, approved: true };
  for (const account of ['b', undefined]) {
    const other = create().resumeThread(thread.id, { scope });
    assert.equal((await other.resume(decision, settings(account))).errorCode, 'thread_conflict');
  }
  assert.equal(writes, 0);
  const failSave = store.save;
  store.save = async (key, row) => {
    if (!JSON.parse(row).state.execution) throw Error('offline');
    await failSave(key, row);
  };
  assert.equal((await thread.resume(decision, settings('a'))).errorCode, 'internal_error');
  assert.equal(writes, 1);
  const runId = checkpoint(store).runId;
  assert.equal(
    (await create().resumeThread(thread.id, { scope }).recover(runId, settings('b'))).errorCode,
    'thread_conflict',
  );
  store.save = failSave;
  assert.equal((await thread.recover(runId, settings('a'))).finishReason, 'completed');
  assert.equal(writes, 1);
});

function evidenceProvider(kind, log, reviews) {
  if (kind === 'direct') return direct(log, 'other', reviews);
  const provider = actionSdk(log);
  provider.models.routine.doGenerate = input => {
    log.push(input.prompt);
    return localProvider.models.routine.doGenerate(input);
  };
  provider.jev = input => {
    if (input.questions.review) reviews.push(input.state);
    return localProvider.jev(input);
  };
  return provider;
}

for (const kind of ['sdk', 'direct'])
  test(kind + ' compacts a large live read without losing its total or rerunning it', async () => {
    const log = [],
      reviews = [];
    let calls = 0;
    const tools = {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema,
        outputSchema: z.object({
          sku: z.string(),
          count: z.number(),
          unit: z.string(),
          rows: z.array(z.string()),
        }),
        execute() {
          calls++;
          return {
            sku: 'red',
            count: 12,
            unit: 'bottles',
            private: 'never-on-wire',
            rows: ['X'.repeat(11000)],
          };
        },
      }),
    };
    const provider = evidenceProvider(kind, log, reviews);
    const modelInputBytes = Object.fromEntries(
      Object.values(provider.models).map(m => [typeof m === 'string' ? m : m.modelId, 6500]),
    );
    const agent = createAgent({ provider, tools, modelInputBytes });
    const turn = await agent.run('red');
    assert.equal(turn.finishReason, 'completed');
    assert.equal(calls, 1);
    assert.match(JSON.stringify(log), /retainedFields/);
    assert.doesNotMatch(JSON.stringify(log), /XXXX/);
    assert.doesNotMatch(JSON.stringify([log, reviews]), /never-on-wire/);
    assert.ok(JSON.stringify(reviews.at(-1)).includes('XXXX'), 'review must retain the projected rows');
    assert.doesNotMatch(JSON.stringify(reviews), /retainedFields/);
    assert.match(turn.text, /12/);
  });

test('a confirmed action does not resubmit large reads for generation', async () => {
  const store = lockedStore(),
    log = [];
  const provider = actionSdk(log);
  provider.jev = async input => {
    const reply = await localProvider.jev(input);
    if (reply.answers.read) reply.answers.read.choice = 'other';
    return reply;
  };
  const generate = provider.models.routine.doGenerate;
  let first = true;
  provider.models.routine.doGenerate = async input => {
    if (!first) return generate(input);
    first = false;
    return {
      content: [{ type: 'tool-call', toolCallId: 'lookup', toolName: 'stock', input: '{"sku":"red"}' }],
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    };
  };
  const agent = register(
    provider,
    {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema,
        execute: () => ({ count: 12, rows: ['Z'.repeat(11000)] }),
      }),
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'required',
        preview: () => ({ summary: 'red', revision: '1', changes: {} }),
        execute: () => true,
      }),
    },
    store,
    { modelInputBytes: { stock: 6500 } },
  );
  const thread = agent.startThread({ scope });
  const turn = await thread.run('reserve');
  assert.equal(turn.finishReason, 'interrupted');
  assert.equal(checkpoint(store).facts.length, 1);
  log.length = 0;
  const result = await thread.resume({ interruptId: turn.interrupt.interruptId, approved: true });
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(log, []);
  assert.equal(result.text, 'Action completed.');
  assert.doesNotMatch(JSON.stringify([...store.rows.values()]), /ZZZZ/);
});
for (const kind of ['sdk', 'direct'])
  test(kind + ' falls back to a complete omission notice when scalar fields exceed context', async () => {
    const log = [],
      reviews = [];
    const tools = {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema,
        execute: () => ({
          sku: 'red',
          count: 12,
          rows: ['X'.repeat(8250)],
          ...Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['meta' + i, 'a'.repeat(36)])),
        }),
      }),
    };
    const provider = evidenceProvider(kind, log, reviews);
    const modelInputBytes = Object.fromEntries(
      Object.values(provider.models).map(m => [typeof m === 'string' ? m : m.modelId, 6500]),
    );
    const turn = await createAgent({ provider, tools, modelInputBytes }).run('red');
    assert.equal(turn.finishReason, 'completed');
    assert.match(JSON.stringify(log), /outputOmitted/);
    assert.doesNotMatch(JSON.stringify(log), /meta111/);
    assert.ok(JSON.stringify(reviews.at(-1)).includes('meta111'), 'the reviewer retains public scalar fields');
  });

for (const stage of ['generate', 'review'])
  test('steering during ' + stage + ' discards the stale write before dispatch', async () => {
    const store = lockedStore(),
      log = [];
    let writes = 0;
    const tools = {
      reserve: tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'not_required',
        execute: () => ++writes,
      }),
    };
    let steered;
    const thread = register(actionSdk(log), tools, store).startThread({ scope });
    const execution = thread.runStreamed('reserve', {
      onEvent(event) {
        if (event.type === 'stage.started' && event.stage === stage && steered === undefined)
          steered = execution.steer('Only analyze, do not reserve');
      },
    });

    const turn = await execution.result;
    assert.equal(steered, true);
    assert.equal(writes, 0);
    assert.equal(turn.finishReason, 'completed');
    assert.equal(turn.usage.calls.filter(c => c.stage === 'generate').length, 2);
    const { question, messages } = log.at(-1).state;
    assert.equal(question, 'reserve\nOnly analyze, do not reserve');
    assert.doesNotMatch(JSON.stringify(messages), /Only analyze/);
    assert.match(store.rows.values().next().value.recent[0], /Only analyze/);
    assert.equal(execution.steer('too late'), false);
    assert.equal(execution.cancel(), false);
  });
test('direct steering during an active read becomes a user instruction on the next step', async () => {
  const log = [],
    reviews = [];
  let accepted;
  const tools = {
    stock: tool({
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema,
      execute() {
        accepted = execution.steer('Only French wines');
        return { unit: 'bottles' };
      },
    }),
  };
  const agent = createAgent({ provider: direct(log, 'stock', reviews), tools });
  const execution = agent.runStreamed('red');
  const turn = await execution.result;
  assert.equal(accepted, true);
  assert.equal(turn.finishReason, 'completed');
  assert.ok(log.at(-1).tools.some(t => t.name === 'stock'));
  assert.ok(log.at(-1).input.some(row => row.role === 'user' && row.content === 'Only French wines'));
  assert.equal(reviews.at(-1).question, 'red\nOnly French wines');
  assert.doesNotMatch(JSON.stringify(reviews.at(-1).messages), /Only French wines/);
});
test('an execution can cancel independently and rejects steering after write dispatch', async () => {
  let accepted;
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema,
    approval: 'not_required',
    execute() {
      accepted = execution.steer('late');
    },
  });
  const agent = createAgent({ provider: actionSdk([]), tools: { reserve } });
  const cancelled = agent.runStreamed('reserve');
  assert.equal(cancelled.cancel(), true);
  assert.equal((await cancelled.result).finishReason, 'cancelled');
  const execution = agent.runStreamed('reserve');
  assert.equal((await execution.result).finishReason, 'completed');
  assert.equal(accepted, false);
});

for (const kind of ['direct', 'sdk'])
  test(kind + ' recovery after failed final save respects an applied correction', async () => {
    const store = lockedStore(),
      log = [];
    const tools = {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema,
        execute() {
          assert.equal(execution.steer('Do not reserve'), true);
          return { sku: 'red', count: 12, unit: 'bottles' };
        },
      }),
    };
    const sdk = actionSdk(log);
    let first = true;
    const generate = sdk.models.routine.doGenerate;
    sdk.models.routine.doGenerate = async input => {
      if (first) {
        first = false;
        await generate(input);
        return localProvider.models.routine.doGenerate(input);
      }
      return generate(input);
    };
    const agent = register(kind === 'direct' ? direct(log) : sdk, tools, store);
    rejectFinal(store);
    const thread = agent.startThread({ scope });
    const execution = thread.runStreamed('red');
    assert.equal((await execution.result).errorCode, 'internal_error');
    const row = checkpoint(store);
    assert.match(row.message, /Do not reserve/);
    const recovered = await thread.recover(row.runId);
    assert.equal(recovered.finishReason, 'completed');
    assert.match(store.rows.values().next().value.recent[0], /Do not reserve/);
  });

for (const kind of ['sdk', 'direct']) {
  for (const [label, values, expected] of [
    ['retry', ['red', 'blue'], 0],
    ['unavailable', ['red', 'blue'], 0],
    ['ordered', ['red', 'blue'], 2],
    ['previous', ['red', 'blue'], 1],
    ['failure', ['red', 'blue'], 2],
    ['ambiguous', ['red', 'blue'], 0],
    ['mixed', ['red', 'blue', 'white'], 0],
    ['invalid', ['red', 42], 0],
  ])
    test(kind + ' parallel reads ' + label, async () => {
      const log = [],
        started = [],
        done = [];
      const tools = {
        stock: tool({
          kind: ToolKind.Read,
          description: 'Stock',
          inputSchema,
          async execute({ sku }) {
            started.push(sku);
            if (label === 'failure' && sku === 'blue') throw Error('offline');
            if (sku === 'red') await new Promise(r => setTimeout(r, 15));
            done.push(sku);
            return { unit: 'bottles', color: sku + '-result', count: 1 };
          },
        }),
      };
      if (label === 'mixed')
        tools.reserve = tool({
          kind: ToolKind.Action,
          description: 'Reserve',
          inputSchema,
          approval: 'not_required',
          execute() {
            started.push('write');
            return { status: 'completed' };
          },
        });
      const id = i => 'id' + (label === 'ambiguous' ? 0 : i);
      const name = i => (label === 'mixed' && i === 2 ? 'reserve' : 'stock');
      const batch = () => (label === 'previous' && log.length === 1 ? ['red'] : values);
      const events = [];
      let reviews = 0;
      const rejected = label === 'retry' || label === 'unavailable';
      function reviewAnswers() {
        if (++reviews === 2 && rejected) return label === 'retry' ? { review: choice('retry') } : {};
        return { review: choice('accept') };
      }
      const sdk = actionSdk([]);
      sdk.jev = async ({ questions }) => ({
        tokens: 1,
        answers: questions.difficulty ? { difficulty: choice('routine'), read: choice('other') } : reviewAnswers(),
      });
      sdk.models.routine.doGenerate = async ({ prompt }) => {
        log.push(prompt);
        const first = log.length === 1 || (label === 'previous' && log.length === 2);
        return {
          content: first
            ? batch().map((sku, i) => ({
                type: 'tool-call',
                toolCallId: id(i),
                toolName: name(i),
                input: JSON.stringify({ sku }),
              }))
            : [{ type: 'text', text: 'Done' }],
          finishReason: { unified: first ? 'tool-calls' : 'stop' },
          usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
          warnings: [],
        };
      };
      const choice = choice => ({ type: 'choice', choice, confidence: 1 });
      const workers = workersProvider(
        {
          async run(_, body) {
            if (body.questions)
              return {
                result: {
                  answers: body.questions.difficulty
                    ? { difficulty: choice('routine'), read: choice('other') }
                    : reviewAnswers(),
                  usage: { input_tokens: 1, output_tokens: 1 },
                },
              };
            log.push(body.input);
            return {
              status: 'completed',
              output:
                log.length === 1 || (label === 'previous' && log.length === 2)
                  ? batch().map((sku, i) => ({
                      type: 'function_call',
                      call_id: id(i),
                      name: name(i),
                      arguments: JSON.stringify({ sku }),
                    }))
                  : [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"Done"}' }],
              usage: { total_tokens: 3 },
            };
          },
        },
        'gw',
      );
      const result = await register(kind === 'sdk' ? sdk : workers, tools, lockedStore()).run('Compare stock', {
        scope,
        limits: { maxParallelReads: label === 'mixed' ? 3 : 2, ...(rejected && { maxSteps: 1 }) },
        onEvent: event => events.push(event),
      });
      assert.equal(started.length, expected, JSON.stringify(result));

      if (label === 'mixed') assert.equal(result.finishReason, 'completed');
      if (label === 'ordered' || rejected) {
        const generation = result.trace.find(e => e.stage === 'generate');
        const verdict = label === 'ordered' ? 'accept' : label;
        assert.deepEqual(
          events.filter(e => e.type === 'review.completed' && e.targetStepId === generation.stepId).map(e => e.verdict),
          ['accept', verdict],
        );
        assert.equal(result.trace.filter(e => e.stage === 'review' && e.targetStepId === generation.stepId).length, 2);
        const aggregate = verdict === 'unavailable' ? undefined : verdict;
        assert.equal(generation.verdict, aggregate);
        assert.equal(result.usage.calls.find(e => e.stage === 'generate').verdict, aggregate);
      }
      if (label === 'previous') {
        assert.deepEqual(done, ['red']);
        assert.ok(log.length >= 2);
        return;
      }
      if (label === 'failure') {
        assert.deepEqual(done, ['red']);
        return;
      }
      if (expected) {
        assert.deepEqual(done, ['blue', 'red']);
        assert.equal(result.finishReason, 'completed');
        assert.doesNotMatch(JSON.stringify(log[1]), /previous step did not validate/);
        assert.match(JSON.stringify(log[1]), /red-result.*blue-result/);
      }
    });
}

for (const kind of ['sdk', 'direct'])
  test(kind + ' cancellation reaches an active read and completes observation once', async () => {
    const events = [];
    let aborted = false;
    const stock = tool({
      kind: ToolKind.Read,
      inputSchema,
      description: 'Stock',
      execute(_, ctx) {
        run.cancel();
        aborted = ctx.abortSignal?.aborted;
        return { unit: 'bottles' };
      },
    });
    const agent = createAgent({
      provider: kind === 'sdk' ? localProvider : direct([]),
      tools: { stock },
    });
    const run = agent.runStreamed('red', { budget: { limitTokens: 100000 }, onEvent: e => events.push(e) });

    const turn = await run.result;
    assert.equal(turn.finishReason, 'cancelled');
    assert.ok(turn.usage.totalTokens > 0);
    assert.equal(turn.budget.usedTokens, turn.usage.totalTokens);
    assert.deepEqual(
      events.filter(e => e.type === 'run.completed').map(e => e.totalTokens),
      [turn.usage.totalTokens],
    );
    assert.equal(aborted, true);
    assert.equal(events.filter(e => e.type === 'tool.completed').length, 1);
  });
test('parallel calls sharing a frozen result keep their own IDs and one continuation', async () => {
  const shared = Object.freeze({ count: 12 });
  const sdk = actionSdk([]);
  sdk.jev = async q => {
    const result = await localProvider.jev(q);
    if (result.answers.read) result.answers.read.choice = 'other';
    return result;
  };
  const prompts = [];
  sdk.models.routine.doGenerate = async ({ prompt }) => {
    prompts.push(prompt);
    const first = prompts.length === 1;
    return {
      content: first
        ? ['red', 'blue', 'white'].map(sku => ({
            type: 'tool-call',
            toolName: 'stock',
            toolCallId: sku,
            input: JSON.stringify({ sku }),
          }))
        : [{ type: 'text', text: 'Done' }],
      finishReason: { unified: first ? 'tool-calls' : 'stop' },
      usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
      warnings: [],
    };
  };
  const stock = tool({ kind: ToolKind.Read, description: 'Stock', inputSchema, execute: () => shared });
  const result = await createAgent({ provider: sdk, tools: { stock } }).run('Compare', {
    limits: { maxParallelReads: 3 },
  });
  assert.equal(result.finishReason, 'completed');
  assert.equal(prompts.length, 2);
  assert.deepEqual(
    prompts[1].filter(m => m.role === 'tool').flatMap(m => m.content.map(c => c.toolCallId)),
    ['red', 'blue', 'white'],
  );
});

test('temporary model input never becomes portable tool context or replaces the latest question', async () => {
  let seen;
  const stock = tool({
    kind: ToolKind.Read,
    inputSchema,
    description: 'Stock',
    async execute({ sku }, request) {
      seen = request;
      return { sku, count: 12 };
    },
  });
  const result = await createAgent({ provider: localProvider, tools: { stock } }).run('red', {
    ephemeral: { screen: 'temporary-tag' },
  });
  assert.equal(result.text, 'red: 12 bottles');
  assert.ok(seen.toolCallId);
  assert.ok(!('messages' in seen));
  assert.doesNotMatch(JSON.stringify(seen), /temporary-tag/);
});

for (const kind of ['direct', 'sdk'])
  test(kind + ' drops summaries with deleted boundaries', async () => {
    const log = [];
    const messages = ['OLD-CANARY', 'answer', ...Array.from({ length: 18 }, (_, i) => 'recent' + i)];
    let state = {
      history: { messages },
      recent: messages.slice(-6),
      checkpoint: { through: '99', summary: 'deleted-private-summary' },
    };
    const sdk = actionSdk(log);
    const agent = createAgent({
      provider: kind === 'direct' ? direct(log) : sdk,
      storage: {
        conversations: {
          load: async () => JSON.stringify({ schemaVersion: 1, state }),
          async save(_, saved) {
            state = saved;
          },
        },
      },
      tools: {
        stock: tool({
          kind: ToolKind.Read,
          inputSchema,
          description: 'Stock',
          execute: () => ({ unit: 'bottles' }),
        }),
      },
    });
    const thread = agent.resumeThread(crypto.randomUUID(), { scope });
    for (const msg of ['red', 'blue']) {
      const result = await thread.run(msg);
      assert.notEqual(result.finishReason, 'completed');
      assert.equal(state.checkpoint.through, '99');
    }
    assert.equal(log.length, 0);
    assert.doesNotMatch(JSON.stringify(log), /deleted-private-summary|OLD-CANARY/);
  });

for (const kind of ['sdk', 'direct'])
  for (const reason of ['unavailable', 'invalid_arguments', 'multiple_calls', 'review_rejected', 'budget_exceeded']) {
    test(kind + ' private rejection ' + reason, async () => {
      const events = [];
      const proposals = Array.from({ length: reason === 'multiple_calls' ? 2 : 1 }, (_, i) => ({
        name: reason === 'unavailable' ? 'privateName' : 'stock',
        args: { sku: reason === 'invalid_arguments' ? 42 : 'privateSku' + i },
        id: 'id' + i,
      }));
      const choice = choice => ({ type: 'choice', choice, confidence: 1 });
      const answers = q =>
        q.difficulty
          ? { difficulty: choice('routine'), read: choice('other') }
          : { review: choice(reason === 'review_rejected' ? 'arguments' : 'accept') };
      const sdk = actionSdk([]);
      sdk.jev = async ({ questions }) => ({ tokens: 1, answers: answers(questions) });
      sdk.models.routine.doGenerate = async () => ({
        content: proposals.map(p => ({
          type: 'tool-call',
          toolName: p.name,
          toolCallId: p.id,
          input: JSON.stringify(p.args),
        })),
        finishReason: { unified: 'tool-calls' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      });
      const workers = workersProvider(
        {
          async run(_, body) {
            if (body.questions)
              return {
                result: { answers: answers(body.questions), usage: { input_tokens: 1, output_tokens: 1 } },
              };
            return {
              status: 'completed',
              output: proposals.map(p => ({
                type: 'function_call',
                name: p.name,
                call_id: p.id,
                arguments: JSON.stringify(p.args),
              })),
              usage: { total_tokens: 3 },
            };
          },
        },
        'gw',
      );
      let calls = 0;
      const stock = tool({ kind: ToolKind.Read, inputSchema, description: 'stock', execute: () => ++calls });
      const agent = createAgent({
        provider: kind === 'sdk' ? sdk : workers,
        tools: { stock },
      });
      const stream = agent.runStreamed('red', {
        onEvent: e => events.push(e),
        limits: { maxSteps: 1, ...(reason === 'budget_exceeded' && { maxTokens: 4 }) },
      });
      const observed = await Array.fromAsync(stream.events);
      const turn = await stream.result;
      assert.equal(calls, 0);
      assert.ok(turn.usage.totalTokens >= 4);
      assert.deepEqual(
        events.filter(e => e.type === 'tool.rejected').map(e => e.reason),
        [reason],
      );
      assert.ok(!observed.some(e => e.type === 'tool.rejected'));
      assert.doesNotMatch(JSON.stringify(events), /privateName|privateSku/);
    });
  }

test('failed usage and retry success are each counted once', async () => {
  let attempts = 0;
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  const provider = workersProvider(
    {
      async run(_, body) {
        if (body.questions)
          return {
            result: {
              answers: body.questions.difficulty ? { difficulty: choice('routine') } : { review: choice('accept') },
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
        if (!attempts++)
          return {
            status: 503,
            headers: { 'retry-after': '0' },
            error: { code: 'server_error' },
            usage: { total_tokens: 500, cost: 0.005 },
          };
        return {
          status: 'completed',
          output: [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"ok"}' }],
          usage: { total_tokens: 300, cost: 0.003 },
        };
      },
    },
    'gw',
  );
  const result = await createAgent({ provider }).run('test', { budget: { limitTokens: 5000 } });
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(
    result.usage.calls.filter(c => c.stage === 'generate').map(c => [c.tokens, c.cost]),
    [
      [500, 0.005],
      [300, 0.003],
    ],
  );
  assert.equal(result.usage.totalTokens, 804);
  assert.equal(result.budget.usedTokens, 804);
});

for (const target of ['generation', 'decision', 'workers'])
  test('meters failures from ' + target, async () => {
    async function fail() {
      throw Object.assign(Error('offline'), {
        usage: target === 'generation' ? { input_tokens: 130 } : { input_tokens: 500, output_tokens: 10, cost: 0.02 },
      });
    }
    const sdk = actionSdk([]);
    if (target === 'generation') sdk.models.routine.doGenerate = fail;
    else sdk.jev = fail;
    const provider = target === 'workers' ? workersProvider({ run: fail }, 'gateway') : sdk;
    const result = await createAgent({
      provider,

      tools: { stock: tool({ kind: ToolKind.Read, inputSchema, description: 'Stock', execute: () => 1 }) },
    }).run('red', { limits: { maxTokens: 100 } });
    assert.equal(result.usage.calls.at(-1)?.tokens, target === 'generation' ? 130 : 510);
    if (target !== 'generation') assert.equal(result.usage.calls.length, 1);
  });

test('discard only the exact authorized read checkpoint after cancellation', async () => {
  const store = lockedStore();
  const controller = new AbortController();
  const save = store.save;
  store.save = async (key, state) => {
    await save(key, state);
    if (JSON.parse(state).state.execution) controller.abort();
  };
  const agent = register(
    direct([]),
    {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Stock',
        inputSchema,
        execute: () => ({ unit: 'bottles' }),
      }),
    },
    store,
  );
  const thread = agent.startThread({ scope });
  const turn = await thread.run('red', { signal: controller.signal });
  assert.equal(turn.finishReason, 'cancelled');
  assert.equal(checkpoint(store).runId, turn.runId);
  const cancelled = await thread.recover(turn.runId, { signal: AbortSignal.abort() });
  assert.equal(cancelled.runId, turn.runId);
  for (const key of ['threadId', 'scope', 'permissions', 'principal', 'context'])
    await assert.rejects(thread.discard(turn.runId, { [key]: 'other' }), TypeError);
  assert.equal(await thread.discard('wrong'), false);
  assert.equal(await agent.resumeThread(thread.id, { scope: ['other'] }).discard(turn.runId), false);
  assert.equal(await thread.discard(turn.runId), true);
  assert.equal(await thread.discard(turn.runId), false);
  assert.equal((await thread.recover(turn.runId)).errorCode, 'thread_conflict');
  assert.equal((await thread.run('red')).finishReason, 'completed');
});

test('an explicit interrupt override cannot disable required approval', async () => {
  const store = lockedStore();
  let calls = 0;
  const options = {
    provider: actionSdk([]),
    storage: { conversations: store },
    tools: {
      reserve: tool({
        kind: ToolKind.Action,
        inputSchema,
        description: 'Reserve',
        approval: 'required',
        preview: () => ({ summary: 'red', revision: '1', changes: {} }),
        execute: () => ++calls,
      }),
    },
  };
  let reads = 0;
  await assert.rejects(
    createAgent({
      ...options,
      execution: {
        version: '1',
        get checkpoints() {
          reads++;
          return true;
        },
      },
    }).run('reserve', { scope, budget: { maxTurnTokens: 100, async reserve() {} } }),
    /identifiable/,
  );
  assert.equal(reads, 1);
  for (const execution of [
    { version: '1', interrupts: false, checkpoints: false },
    { version: '1', checkpoints: true, interrupts: 1 },
  ])
    assert.throws(() => createAgent({ ...options, execution }), TypeError);
  assert.throws(() => createAgent({ ...options, interrupts: { version: '1' } }), TypeError);
  assert.throws(
    () =>
      createAgent({
        ...options,
        execution: { version: '1', checkpoints: true, interrupts: false },
      }),
    /Unsupported execution setting: interrupts/,
  );
  assert.equal(calls, 0);
  assert.equal(store.rows.size, 0);
});

test('closed streams and rejected observers do not lose charges after final storage failure', async () => {
  const store = lockedStore();
  rejectFinal(store);
  const agent = register(
    direct([]),
    {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Read',
        inputSchema,
        execute: () => ({ unit: 'bottles' }),
      }),
    },
    store,
  );
  const thread = agent.startThread({ scope });
  const stream = thread.runStreamed('red', {
    async onEvent() {
      throw Error('offline');
    },
    budget: { limitTokens: 5000 },
  });
  for await (const event of stream.events) {
    if (event.type === 'tool.completed') break;
  }
  const result = await stream.result;
  assert.equal(result.errorCode, 'internal_error');
  assert.ok(result.usage.totalTokens > 0);
  assert.equal(result.budget.usedTokens, result.usage.totalTokens);
  assert.equal(checkpoint(store).runId, result.runId);
  assert.equal(await thread.discard(result.runId, { budget: { limitTokens: 5000 } }), true);
});

for (const [usage, expected, status] of [
  [{ inputTokens: { total: 12 }, outputTokens: {} }, 12, 'unknown'],
  [{ inputTokens: {}, outputTokens: { total: 7 } }, 7, 'unknown'],
  [{ inputTokens: { total: 0 }, outputTokens: { total: 0 } }, 0, 'reported'],
  [{ inputTokens: { total: 12 }, outputTokens: {}, raw: { total_tokens: 15 } }, 15, 'reported'],
])
  test('SDK reports ' + status + ' when counting ' + expected + ' tokens', async () => {
    const provider = actionSdk([]);
    provider.models.routine.doGenerate = async () => ({
      content: [{ type: 'text', text: 'ok' }],
      finishReason: { unified: 'stop' },
      usage,
      warnings: [],
    });
    const result = await createAgent({ provider }).run('test');
    const entry = result.usage.calls.find(c => c.stage === 'generate');
    assert.equal(entry.tokens, expected);
    assert.equal(entry.usageStatus, status);
    assert.equal(entry.costStatus, 'unknown');
  });

test('threads expose only configured execution methods and reject incompatible output before storage', async () => {
  const tools = {
    reserve: tool({
      kind: ToolKind.Action,
      inputSchema,
      description: 'reserve',
      approval: 'required',
      preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
      execute: () => 1,
    }),
  };
  for (const [interrupts, checkpoints] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    let loads = 0;
    const conversations = {
      ...lockedStore(),
      async load() {
        loads++;
      },
    };
    const agent = createAgent({
      provider: localProvider,
      tools: interrupts
        ? tools
        : { stock: tool({ kind: ToolKind.Read, inputSchema, description: 'stock', execute: () => 1 }) },
      storage: { conversations },
      ...((interrupts || checkpoints) && { execution: { version: '1', checkpoints } }),
    });
    const thread = agent.startThread({ scope: ['owner'] });
    assert.equal('resume' in thread, interrupts);
    assert.equal('recover' in thread, checkpoints);
    assert.equal('discard' in thread, checkpoints);
    if (checkpoints) await assert.rejects(thread.run('test', { output: z.object({ n: z.number() }) }), /text turn/);
    assert.equal(loads, 0);
  }
});

test('a checkpoint claim preserves the host receipt for the approved invocation only', async () => {
  const { approvedAction } = await import('@agent-inside/core/tools');
  const keys = [];
  let approval;
  const reserve = tool({
    kind: ToolKind.Action,
    inputSchema,
    description: 'Reserve',
    ...approvedAction(
      async (_, request) => {
        approval = request;
        return 'host-receipt';
      },
      async (_, key) => {
        keys.push(key);
      },
    ),
  });
  const agent = register(actionSdk([]), { reserve }, lockedStore());
  await agent.startThread({ scope }).run('reserve');
  assert.deepEqual(keys, ['host-receipt']);
  assert.equal('idempotencyKey' in approval, false);
});

test('a mutating validator cannot alter the original command during approval', async () => {
  const store = lockedStore();
  const written = [];
  const schema = {
    '~standard': {
      ...inputSchema['~standard'],
      vendor: 'test',
      validate(input) {
        input.sku += '-validated';
        return { value: input };
      },
    },
  };
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: schema,
    approval: 'required',
    preview: () => ({ summary: 'Confirm red', revision: '1', changes: {} }),
    execute: args => written.push(args.sku),
  });
  const agent = register(actionSdk([]), { reserve }, store);
  const thread = agent.startThread({ scope });
  const first = await thread.run('reserve');
  const result = await agent.resumeThread(thread.id, { scope }).resume({
    interruptId: first.interrupt.interruptId,
    approved: true,
  });
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(written, ['red-validated']);
});

test('an SDK provider tool prevents replay of a transient generation failure', async () => {
  const provider = actionSdk([]);
  const attempts = [];
  provider.models.routine.doGenerate = async ({ tools }) => {
    attempts.push(tools.map(tool => tool.type));
    throw Object.assign(new Error('unavailable'), {
      statusCode: 503,
      responseHeaders: { 'retry-after': '0' },
    });
  };
  const search = sdkTool({ type: 'provider', id: 'sample.search', args: {}, inputSchema: z.object({}) });
  const result = await createAgent({ provider, tools: { search } }).run('search', { scope: ['owner'] });
  assert.equal(result.errorCode, 'unavailable');
  assert.deepEqual(attempts, [['provider']]);
});

test('after revocation only the owner may discard a read checkpoint, without restoring its history', async () => {
  const store = lockedStore();
  const controller = new AbortController();
  const save = store.save;
  store.save = async (key, data) => {
    await save(key, data);
    if (JSON.parse(data).state.execution) controller.abort();
  };
  const log = [];
  const agent = register(
    direct(log),
    {
      stock: tool({
        kind: ToolKind.Read,
        inputSchema,
        description: 'Stock',
        enabled: ctx => ctx.canRead,
        execute: () => ({ unit: 'bottles' }),
      }),
    },
    store,
  );
  const thread = agent.startThread({ scope });
  const turn = await thread.run('red', { context: { canRead: true }, signal: controller.signal });
  assert.equal(turn.finishReason, 'cancelled');
  const denied = { context: { canRead: false } };
  const before = log.length;
  assert.equal((await thread.recover(turn.runId, denied)).errorCode, 'thread_not_found');
  assert.equal(await agent.resumeThread(thread.id, { scope: ['other'] }).discard(turn.runId, denied), false);
  assert.equal(await thread.discard(turn.runId, denied), true);
  assert.equal(await thread.discard(turn.runId, denied), false);
  assert.equal((await thread.run('repeat', denied)).errorCode, 'thread_not_found');
  assert.equal(log.length, before);
});
