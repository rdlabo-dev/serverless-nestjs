import { reviewedModel } from '../reviewed-model.mjs';
import { runInNewContext } from 'node:vm';
import { createAgent, tool } from '@agent-inside/core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { bindTools } from '@agent-inside/core/tools';
import { replay } from '../../eval/replay.mjs';
import { direct } from './direct.mjs';
import { compare } from './workers.mjs';

test('the paid path uses the specified gateway, preserves a rejection and charges every attempt', async () => {
  const requests = [];
  const rows = await compare(
    {
      async run(model, body, options) {
        requests.push([model, options.gateway.id]);
        if (body.questions)
          return {
            answers: { review: { type: 'choice', choice: 'retry', confidence: 1 } },
            usage: { input_tokens: 1, output_tokens: 1, cost: 0.002 },
          };
        return {
          status: 'completed',
          usage: { total_tokens: 10, cost: 0.001 },
          output: [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"123"}' }],
        };
      },
    },
    'qa',
    'test',
  );
  assert.equal(requests.length, 24 * 10);
  for (const [model, gateway] of requests) {
    assert.equal(gateway, 'qa');
    assert.ok(['openai/test', 'typesafe/jev-1.14.0'].includes(model));
  }
  for (const row of rows) {
    assert.equal(row.success, false);
    assert.equal(row.calls.length, 0);
    assert.equal(row.cost, 0.015);
    assert.equal(row.tokens, 60);
  }
});

test('missing provider usage is not a free success', async () => {
  const result = await direct({
    provider: replay({ next: () => ({ text: 'yes' }) }, true),
    tools: {},
    limits: { maxSteps: 1 },
    question: 'Ready?',
    signal: new AbortController().signal,
    routing: async () => ({ value: null, tokens: 0, usageStatus: 'unknown' }),
  });
  assert.equal(result.usage.totalTokens, null);
  const rows = await compare(
    {
      async run() {
        return {};
      },
    },
    'qa',
    'test',
  );
  for (const row of rows) {
    assert.equal(row.success, false);
    assert.equal(row.tokens, null);
    assert.equal(row.cost, null);
  }
});

test('a parallel pair is reviewed in full before either read runs', async () => {
  const rows = await compare(
    {
      async run(_, body) {
        if (body.questions) {
          const choice = body.state.proposal.calls[0].name === 'active' ? 'accept' : 'blocked';
          return {
            answers: { review: { type: 'choice', choice, confidence: 1 } },
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        }
        if (!body.parallel_tool_calls || body.tools.length === 1) return {};
        return {
          status: 'completed',
          usage: { total_tokens: 10 },
          output: ['active', 'cancelled'].map(name => ({
            type: 'function_call',
            name,
            arguments: '{"day":0}',
          })),
        };
      },
    },
    'qa',
    'test',
    2,
  );
  for (const row of rows) {
    assert.deepEqual(
      row.events.slice(1, 3).map(e => e.verdict),
      ['accept', 'blocked'],
    );
    assert.deepEqual(row.calls, []);
  }
});

test('a QA budget error stops the run before any further calls', async () => {
  let attempts = 0;
  await assert.rejects(
    compare(
      {
        async run() {
          attempts++;
          throw Error('Evaluation budget reached');
        },
      },
      'qa',
      'test',
    ),
    /QA binding failed/,
  );
  assert.equal(attempts, 1);
});

test('a malformed day is still billed and never dispatched', async () => {
  const rows = await compare(
    {
      async run(_, body) {
        if (body.questions) return {};
        return {
          status: 'completed',
          usage: { total_tokens: 10, cost: 0.02 },
          output: [{ type: 'function_call', name: 'active', arguments: '{"day":42}' }],
        };
      },
    },
    'qa',
    'test',
  );
  for (const row of rows) {
    assert.equal(row.error, 'exhausted');
    assert.deepEqual(row.calls, []);
    assert.equal(row.tokens, 50);
    assert.equal(row.cost, 0.1);
  }
});

test('review sees the original provider call ID on both engines', async () => {
  const proposals = [];
  await compare(
    {
      async run(_, body) {
        if (body.questions) {
          proposals.push(body.state.proposal.calls[0]);
          return {};
        }
        return {
          status: 'completed',
          usage: { total_tokens: 10, cost: 0.02 },
          output: [{ type: 'function_call', call_id: 'x', name: 'active', arguments: '{"day":0}' }],
        };
      },
    },
    'qa',
    'test',
  );
  assert.equal(proposals.length, 24);
  for (const call of proposals) assert.deepEqual(call, { name: 'active', args: { day: 0 }, id: 'x' });
});

test('local metering can distinguish engines, conditions and tasks before any paid call', async () => {
  const seen = new Set();
  const rows = await compare(
    {
      startTurn({ id, engine, maxParallelReads }) {
        seen.add([id, engine, maxParallelReads].join('/'));
      },
      async run() {
        return {};
      },
    },
    'qa',
    'test',
    2,
  );
  assert.deepEqual(
    [...seen],
    rows.map(r => [r.id, r.engine, 2].join('/')),
  );
});

test('an inventory read carries its own fields and descriptions through review', async () => {
  const calls = [],
    reviews = [];
  let validations = 0;
  const stock = tool({
    kind: 'read',
    description: 'Inventory by SKU',
    inputSchema: z.strictObject({
      sku: z.string().trim().describe('Product code'),
      filter: z.strictObject({ aisle: z.int() }).describe('Warehouse filter'),
      available: z
        .boolean()
        .refine(() => ++validations === 1)
        .describe('Available now'),
    }),
    execute(args) {
      calls.push(args);
      return 8;
    },
  });
  const args = { sku: ' red ', available: true, filter: { aisle: 2 } };
  const provider = replay(
    {
      next: () => (calls.length ? { text: '8' } : { name: 'stock', args }),
      review(proposal, input) {
        reviews.push(input.state);
        return 'accept';
      },
    },
    true,
  );
  const result = await direct({
    provider,
    tools: { stock },
    instructions: 'Count stock.',
    limits: { maxSteps: 2, maxTokens: 12000 },
    question: 'Red?',
    signal: new AbortController().signal,
  });
  assert.equal(result.text, '8');
  assert.equal(validations, 1);
  assert.deepEqual(calls, [{ sku: 'red', available: true, filter: { aisle: 2 } }]);
  assert.deepEqual(reviews[0].proposal.calls[0].args, calls[0]);
  assert.deepEqual({ ...reviews[0].parameters }, { available: 'Available now', filter: 'Warehouse filter' });
});

test('a rejected batch can be corrected without reviewing or executing any part of it', async () => {
  const read = (name, day) => ({ type: 'function_call', name, arguments: JSON.stringify({ day }) });
  const active = read('active', 0),
    cancelled = read('cancelled', 0);
  function pair(id) {
    return [
      { ...active, call_id: 'x' },
      { ...cancelled, call_id: id },
    ];
  }
  let attempt;
  const rows = await compare(
    {
      startTurn() {
        attempt = 0;
      },
      async run(_, body) {
        if (body.questions)
          return {
            answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } },
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        const output = [
          [active, read('cancelled', 42)],
          [active, active],
          pair('x'),
          pair('y'),
          [
            {
              type: 'function_call',
              name: 'answer_question',
              arguments: JSON.stringify({ message: '{"active":3,"cancelled":1}' }),
            },
          ],
        ];
        return { status: 'completed', output: output[attempt++], usage: { total_tokens: 10 } };
      },
    },
    'qa',
    'test',
    2,
  );
  for (const row of rows.filter(r => r.id === 'N005')) {
    assert.equal(row.success, true, row.engine);
    assert.equal(row.tokens, 56);
    assert.deepEqual(
      row.events.map(e => e.stage),
      ['generate', 'generate', 'generate', 'generate', 'review', 'review', 'generate', 'review'],
    );
    assert.deepEqual(
      row.calls.map(c => c.name),
      ['active', 'cancelled'],
    );
    assert.deepEqual(
      row.events.slice(0, 3).map(e => e.rejection),
      ['invalid_arguments', 'multiple_calls', 'invalid_arguments'],
    );
  }
});

test('overflow reduces generation evidence across later reads but review retains originals', async () => {
  const reads = [],
    inputs = [],
    reviews = [];
  const raw = { count: 8, rows: ['赤'.repeat(1000)] };
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }) {
      reads.push(sku);
      return sku === 'red' ? raw : 3;
    },
  });
  const base = replay(
    {
      next: () =>
        reads.length < 2 ? { name: 'stock', args: { sku: reads.length ? 'white' : 'red' } } : { text: '11' },
      review(_, input) {
        reviews.push(input.state.observations ?? []);
        return 'accept';
      },
    },
    true,
  );
  const provider = Object.assign(
    models => {
      const client = base(models);
      return {
        ...client,
        transport(query) {
          inputs.push(query.input);
          if (inputs.length === 2) return { status: 'unavailable', reason: 'context_length_exceeded', tokens: 5 };
          return client.transport(query);
        },
      };
    },
    { models: base.models },
  );
  const result = await direct({
    provider,
    tools: { stock },
    instructions: 'Compare.',
    question: 'Total?',
    signal: new AbortController().signal,
    limits: { maxSteps: 4, maxTokens: 12000 },
  });
  assert.equal(result.text, '11');
  assert.deepEqual(reads, ['red', 'white']);
  const evidence = messages => JSON.parse(messages.at(-1).content).evidence;
  for (const input of inputs.slice(2)) assert.equal(evidence(input)[0].result.retainedFields.count, 8);
  assert.equal(evidence(inputs[3])[1].result, 3);
  assert.deepEqual(evidence(reviews.at(-1))[0].result, raw);
});

test('correct figures cannot hide a question or a blocker', async () => {
  for (const name of ['ask_user', 'explain_blocker']) {
    let read;
    const rows = await compare(
      {
        startTurn() {
          read = false;
        },
        async run(_, body) {
          if (body.questions)
            return {
              answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } },
              usage: { input_tokens: 1, output_tokens: 1 },
            };
          const args = { message: '{"active":3}' };
          if (name === 'ask_user') Object.assign(args, { options: [], clarification: 'none' });
          const call = read ? { name, arguments: JSON.stringify(args) } : { name: 'active', arguments: '{"day":0}' };
          read = true;
          return {
            status: 'completed',
            output: [{ type: 'function_call', ...call }],
            usage: { total_tokens: 10 },
          };
        },
      },
      'qa',
      'test',
    );
    for (const row of rows.filter(r => r.id === 'N001')) {
      assert.equal(row.mismatch, false);
      assert.equal(row.success, false);
      assert.equal(row.unnecessaryQuestion, name === 'ask_user');
    }
  }
});

test('a transient failure preserves the rejected arguments for the correction', async () => {
  const reads = [],
    inputs = [],
    reviews = [],
    events = [];
  class SKU {
    constructor(value) {
      this.value = value;
      this.privateField = 'internal-only';
    }
    toJSON() {
      return this.value;
    }
  }
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string().transform(value => new SKU(value)) }),
    execute({ sku }) {
      reads.push(sku.value);
      return 8;
    },
  });
  const base = replay(
    {
      next: () =>
        reads.length ? { text: '8' } : { name: 'stock', args: { sku: inputs.length === 1 ? 'red' : 'white' } },
      review(proposal) {
        reviews.push(proposal);
        return proposal.calls?.[0].args.sku === 'red' ? 'arguments' : 'accept';
      },
    },
    true,
  );
  const provider = Object.assign(
    models => {
      const client = base(models);
      return {
        ...client,
        transport(query) {
          inputs.push(query.input);
          if (inputs.length === 2) return { status: 'unavailable', reason: 'transient', retryAfterMs: 0, tokens: 1 };
          return client.transport(query);
        },
      };
    },
    { models: base.models },
  );
  const result = await direct({
    provider,
    tools: { stock },
    instructions: 'Check stock.',
    question: 'White?',
    onEvent: event => events.push(event),
    signal: new AbortController().signal,
    limits: { maxSteps: 4, maxTokens: 12000 },
  });
  assert.equal(result.text, '8');
  assert.deepEqual(reads, ['white']);
  assert.deepEqual(JSON.parse(inputs[1].at(-1).content), { rejectedArguments: { sku: 'red' } });
  assert.deepEqual(inputs[2], inputs[1]);
  assert.ok(JSON.parse(inputs[3].at(-1).content).evidence);
  assert.ok(reviews.length);
  assert.ok(events.length);
  assert.doesNotMatch(JSON.stringify([inputs, reviews, events]), /internal-only|privateField/);
});

for (const engine of ['core', 'rust'])
  for (const mode of ['sync', 'async', 'cross-realm', 'copy']) {
    test(`${engine} handles parallel reads using a shared buffer (${mode})`, async () => {
      const shared = { count: 0 };
      const stock = tool({
        kind: 'read',
        description: 'Count stock',
        inputSchema: z.strictObject({ sku: z.string() }),
        execute({ sku }) {
          shared.count = sku === 'red' ? 1 : 2;
          if (mode === 'cross-realm') return runInNewContext('Promise.resolve(shared)', { shared });
          return mode === 'sync' ? shared : Promise.resolve(mode === 'copy' ? { ...shared } : shared);
        },
      });
      let evidence,
        first = true;
      const calls = ['red', 'blue'].map(sku => ({ name: 'stock', args: { sku } }));
      const provider = replay(
        {
          next() {
            if (!first) return { text: '3' };
            first = false;
            return { calls };
          },
          review(proposal, { state }) {
            if (proposal.answer) evidence = JSON.parse(state.observations.at(-1).content).evidence;
            return 'accept';
          },
        },
        true,
      );
      const options = {
        tools: { stock },
        instructions: 'Compare.',
        limits: { maxSteps: 2, maxTokens: 12000, maxParallelReads: 2 },
      };
      function run() {
        return engine === 'core'
          ? createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Total?', {
              limits: options.limits,
              instructions: options.instructions,
            })
          : direct({ ...options, provider, question: 'Total?', signal: new AbortController().signal });
      }
      if (mode === 'async' || mode === 'cross-realm') {
        if (engine === 'core') assert.equal((await run()).finishReason, 'error');
        else await assert.rejects(run, /parallel reads/i);
        assert.equal(evidence, undefined);
        return;
      }
      assert.equal((await run()).text, '3');
      assert.deepEqual(
        evidence.map(row => row.result.count),
        [1, 2],
        engine,
      );
    });
  }

for (const engine of ['core', 'rust'])
  for (const maxParallelReads of [1, 2]) {
    test(`${engine} preserves reviewed arguments when a handler edits its input (limit ${maxParallelReads})`, async () => {
      const reads = [],
        reviewed = [];
      const stock = tool({
        kind: 'read',
        description: 'Count stock',
        inputSchema: z.strictObject({ sku: z.string().trim() }),
        execute(args) {
          const { sku } = args;
          reads.push(sku);
          args.sku = 'blue';
          return sku === 'red' ? 1 : 2;
        },
      });
      const [red, blue] = [' red ', 'blue'].map(sku => ({ name: 'stock', args: { sku } }));
      const steps = maxParallelReads === 1 ? [red, blue] : [{ calls: [red, blue] }];
      steps.push(red, { text: '3' });
      let evidence;
      const provider = replay(
        {
          next: () => steps.shift(),
          review(proposal, { state }) {
            if (proposal.answer) evidence = JSON.parse(state.observations.at(-1).content).evidence;
            else reviewed.push(proposal.calls[0].args.sku);
            return 'accept';
          },
        },
        true,
      );
      const options = {
        tools: { stock },
        instructions: 'Compare.',
        limits: { maxSteps: steps.length, maxTokens: 12000, maxParallelReads },
      };
      const result =
        engine === 'core'
          ? await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Total?', {
              limits: options.limits,
              instructions: options.instructions,
            })
          : await direct({ ...options, provider, question: 'Total?', signal: new AbortController().signal });
      assert.equal(result.text, '3');
      assert.deepEqual(reviewed, ['red', 'blue']);
      assert.deepEqual(reads, reviewed);
      assert.deepEqual(
        evidence.map(row => [row.args.sku, row.result]),
        [
          ['red', 1],
          ['blue', 2],
        ],
      );
    });
  }

test('a read receives the native instance produced by validation', async () => {
  class SKU {
    constructor(value) {
      this.value = value;
    }
    get() {
      return this.value;
    }
  }
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string().transform(value => new SKU(value)) }),
    execute: ({ sku }) => sku.get(),
  });
  assert.equal(await bindTools({ stock })[0].execute({ sku: 'red' }, { context: {} }), 'red');
});

test('retry preserves the reviewed question or blocker and its review criteria', async () => {
  for (const name of ['ask_user', 'explain_blocker']) {
    const traces = [];
    for (const engine of ['core', 'rust']) {
      const trace = { offered: [], reviews: [] };
      const provider = replay(
        {
          next(body) {
            trace.offered.push(body.tools.map(t => t.name));
            const args = { message: 'Which day?' };
            if (name === 'ask_user') Object.assign(args, { options: [], clarification: 'none' });
            return { name, args };
          },
          review(_, { questions }) {
            trace.reviews.push(questions.review);
            return trace.reviews.length === 1 ? 'retry' : 'accept';
          },
        },
        true,
      );
      const stock = tool({
        kind: 'read',
        description: 'Count stock',
        inputSchema: z.strictObject({}),
        execute() {
          throw Error('unexpected read');
        },
      });
      const options = {
        tools: { stock },
        instructions: 'Compare.',
        limits: { maxSteps: 2, maxTokens: 12000 },
      };
      const result =
        engine === 'core'
          ? await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Total?', {
              limits: options.limits,
              instructions: options.instructions,
            })
          : await direct({ ...options, provider, question: 'Total?', signal: new AbortController().signal });
      assert.equal(result.text, 'Which day?');
      assert.deepEqual(trace.offered[1], [name], engine);
      traces.push(trace);
    }
    assert.deepEqual(traces[1], traces[0]);
  }
});

test('Rust enforces the read limit even if a transport ignores it', async () => {
  const reads = [],
    rejections = [];
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }) {
      reads.push(sku);
      return 1;
    },
  });
  const base = replay({ next: () => ({ text: 'Done' }) }, true);
  const provider = Object.assign(
    models => {
      const client = base(models);
      let first = true;
      return {
        ...client,
        transport(query) {
          if (!first) return client.transport(query);
          first = false;
          return {
            status: 'calls',
            tokens: 1,
            calls: ['red', 'blue'].map(sku => ({ name: 'stock', args: { sku } })),
          };
        },
      };
    },
    { models: base.models },
  );
  const result = await direct({
    provider,
    tools: { stock },
    instructions: 'Compare.',
    question: 'Total?',
    limits: { maxSteps: 2, maxParallelReads: 1 },
    signal: new AbortController().signal,
    onRejected: reason => rejections.push(reason),
  });
  assert.equal(result.text, 'Done');
  assert.deepEqual(reads, []);
  assert.deepEqual(rejections, ['multiple_calls']);
});

test('agent evidence preserves the public JSON projection of native arguments', async () => {
  class SKU {
    constructor(value) {
      this.value = value;
      this.privateField = 'hidden';
    }
    toJSON() {
      return this.value;
    }
    get() {
      return this.value;
    }
  }
  for (const engine of ['core', 'rust']) {
    const messages = [],
      reviews = [],
      reads = [];
    const stock = tool({
      kind: 'read',
      description: 'Count stock',
      inputSchema: z.strictObject({ sku: z.string().transform(value => new SKU(value)) }),
      execute({ sku }) {
        reads.push(sku.get());
        return 1;
      },
    });
    const provider = replay(
      {
        next({ input }) {
          messages.push(input);
          return reads.length ? { text: '1' } : { name: 'stock', args: { sku: 'red' } };
        },
        review(proposal) {
          reviews.push(proposal);
          return 'accept';
        },
      },
      true,
    );
    const options = { tools: { stock }, instructions: 'Count.', limits: { maxSteps: 2 } };
    const result =
      engine === 'core'
        ? await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Total?', {
            limits: options.limits,
            instructions: options.instructions,
          })
        : await direct({ ...options, provider, question: 'Total?', signal: new AbortController().signal });
    assert.equal(result.text, '1');
    assert.deepEqual(reads, ['red']);
    assert.deepEqual(reviews[0].calls[0].args, { sku: 'red' });
    assert.deepEqual(JSON.parse(messages[1].at(-1).content).evidence[0].args, { sku: 'red' });
    assert.doesNotMatch(JSON.stringify([messages, reviews]), /privateField|hidden/);
  }
});

test('Workers and Rust use the same system messages without app instructions', async () => {
  const inputs = [];
  for (const engine of ['core', 'rust']) {
    const stock = tool({
      kind: 'read',
      description: 'Count stock',
      inputSchema: z.strictObject({}),
      execute: () => 1,
    });
    const provider = replay(
      {
        next(body) {
          inputs.push(body.input.filter(m => m.role === 'system'));
          return { text: 'Which day?' };
        },
      },
      true,
    );
    const options = { tools: { stock }, limits: { maxSteps: 1 } };
    if (engine === 'core')
      await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Total?', {
        limits: options.limits,
        instructions: options.instructions,
      });
    else await direct({ ...options, provider, question: 'Total?', signal: new AbortController().signal });
  }
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[1], inputs[0]);
});

test('a reply without reads uses the same proposal and instructions on both engines', async () => {
  const requests = [];
  for (const engine of ['core', 'rust']) {
    const provider = replay(
      {
        next() {
          return { text: 'Yes' };
        },
        review(_, input) {
          requests.push(input);
          return 'accept';
        },
      },
      true,
    );
    const options = { tools: {}, instructions: 'Reply briefly.', limits: { maxSteps: 1 } };
    if (engine === 'core')
      await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Ready?', {
        limits: options.limits,
        instructions: options.instructions,
      });
    else await direct({ ...options, provider, question: 'Ready?', signal: new AbortController().signal });
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
});

test('rejected steps add recovery guidance with or without a read catalog', async () => {
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({}),
    execute: () => 1,
  });
  for (const [tools, reason] of [
    [{}, 'retry'],
    [{ stock }, 'clarify'],
    [{ stock }, 'blocked'],
    [{}, 'invalid'],
  ]) {
    const traces = [];
    for (const engine of ['core', 'rust']) {
      const trace = { inputs: [], reviews: [] };
      const provider = replay(
        {
          next(body) {
            trace.inputs.push(body.input);
            if (trace.inputs.length === 1) return reason === 'invalid' ? { calls: [] } : { text: 'Draft' };
            if (reason === 'clarify')
              return {
                name: 'ask_user',
                args: { message: 'Which day?', options: [], clarification: 'none' },
              };
            if (reason === 'blocked') return { name: 'explain_blocker', args: { message: 'Unavailable' } };
            return { text: 'Done' };
          },
          review(_, input) {
            trace.reviews.push(input);
            return trace.inputs.length === 1 ? reason : 'accept';
          },
        },
        true,
      );
      const options = { tools, instructions: 'Be brief.', limits: { maxSteps: 2 } };
      const result =
        engine === 'core'
          ? await createAgent({ model: reviewedModel(provider), tools: options.tools }).run('Ready?', {
              limits: options.limits,
              instructions: options.instructions,
            })
          : await direct({ ...options, provider, question: 'Ready?', signal: new AbortController().signal });
      assert.ok(result.text);
      assert.equal(trace.inputs.length, 2);
      traces.push(trace);
    }
    assert.deepEqual(traces[1], traces[0], reason);
  }
});

test('optional filters, nullable dates and nested enum arrays survive correction', async () => {
  const seen = [],
    reviewed = [],
    rejected = [];
  const count = tool({
    kind: 'read',
    description: 'Count reservations',
    inputSchema: z.strictObject({
      filters: z.array(z.strictObject({ state: z.enum(['active', 'pending']), day: z.number().int().nullable() })),
      note: z.string().trim().optional(),
    }),
    execute(args) {
      seen.push(args);
      return 1;
    },
  });
  const first = { name: 'count', args: { filters: [{ state: 'active', day: null }] } };
  const second = state => ({ name: 'count', args: { filters: [{ state, day: 0 }], note: ' lunch ' } });
  const steps = [{ calls: [first, second('other')] }, { calls: [first, second('pending')] }, { text: '2' }];
  const provider = replay(
    {
      next: () => steps.shift(),
      review(proposal) {
        if (proposal.calls) reviewed.push(proposal.calls[0].args);
        return 'accept';
      },
    },
    true,
  );
  const result = await direct({
    provider,
    tools: { count },
    question: 'Total?',
    limits: { maxSteps: 3, maxParallelReads: 2 },
    signal: new AbortController().signal,
    onRejected: (reason, detail) => rejected.push([reason, detail]),
  });
  assert.equal(result.text, '2');
  assert.deepEqual(rejected, [['invalid_arguments', 'invalid_call']]);
  assert.deepEqual(seen, [first.args, { filters: [{ state: 'pending', day: 0 }], note: 'lunch' }]);
  assert.deepEqual(reviewed, seen);
});

test('a restarted page replaces only its query in generation and review', async () => {
  const inputs = [],
    reviews = [];
  const pages = tool({
    kind: 'read',
    description: 'Page',
    inputSchema: z.strictObject({ sku: z.string(), cursor: z.string() }),
    execute({ sku, cursor }) {
      return { text: cursor ? 'fresh' : sku, nextCursor: cursor ? null : 'a', restarted: !!cursor };
    },
  });
  const steps = [
    { calls: ['stale', 'other'].map(sku => ({ name: 'pages', args: { sku, cursor: '' } })) },
    { name: 'pages', args: { sku: 'stale', cursor: 'a' } },
    { text: 'fresh' },
  ];
  const provider = replay(
    {
      next(body) {
        inputs.push(body.input);
        return steps.shift();
      },
      review(_, { state }) {
        reviews.push(state.observations ?? []);
        return 'accept';
      },
    },
    true,
  );
  await direct({
    provider,
    tools: { pages },
    question: 'Pages?',
    signal: new AbortController().signal,
    limits: { maxSteps: 3, maxParallelReads: 2 },
  });
  for (const messages of [inputs.at(-1), reviews.at(-1)])
    assert.deepEqual(
      JSON.parse(messages.at(-1).content).evidence.map(row => row.result.text),
      ['other', 'fresh'],
    );
});

test('a correction during review discards the answer and permits a fresh read', async () => {
  let count = 0,
    pending;
  const inputs = [];
  const stock = tool({
    kind: 'read',
    description: 'Count',
    inputSchema: z.strictObject({}),
    execute: () => ++count,
  });
  const read = { name: 'stock', args: {} };
  const steps = [read, { text: '1' }, read, { text: '2' }];
  const provider = replay(
    {
      next(body) {
        inputs.push(body.input);
        return steps.shift();
      },
      review(p) {
        if (p.answer === '1') pending = 'Check again';
        return 'accept';
      },
    },
    true,
  );
  const result = await direct({
    provider,
    tools: { stock },
    question: 'Stock?',
    signal: new AbortController().signal,
    limits: { maxSteps: 4 },
    steering: {
      peek: () => pending,
      ack(text) {
        assert.equal(text, pending);
        pending = undefined;
      },
    },
  });
  assert.equal(result.text, '2');
  assert.equal(pending, undefined);
  assert.deepEqual(
    inputs[2].filter(m => m.role === 'user'),
    [{ role: 'user', content: 'Stock?\nCheck again' }],
  );
});

test('the output budget uses actual Workers JSON bytes, including long decimal notation', async () => {
  const raw = Array(900).fill(1e20);
  const stock = tool({
    kind: 'read',
    description: 'Count',
    inputSchema: z.strictObject({}),
    execute: () => raw,
  });
  const inputs = [],
    reviews = [];
  const provider = replay(
    {
      next(body) {
        inputs.push(body.input);
        return inputs.length === 1 ? { name: 'stock', args: {} } : { text: 'Incomplete' };
      },
      review(_, { state }) {
        reviews.push(state.observations ?? []);
        return 'accept';
      },
    },
    true,
  );
  await direct({
    provider,
    tools: { stock },
    question: 'Stock?',
    signal: new AbortController().signal,
    limits: { maxSteps: 2 },
  });
  for (const messages of [inputs.at(-1), reviews.at(-1)]) {
    const result = JSON.parse(messages.at(-1).content).evidence[0].result;
    assert.equal(result.outputOmitted, true);
    assert.equal(result.originalBytes, 19801);
  }
});

test('a correction at the step or token cap prevents completion and remains queued', async () => {
  for (const [limits, stop] of [
    [{ maxSteps: 1 }, 'max_steps'],
    [{ maxSteps: 2, maxTokens: 69 }, 'budget_exceeded'],
  ]) {
    const queue = [];
    const steering = { peek: () => queue[0], ack: () => queue.shift() };
    const provider = replay(
      {
        next: () => ({ text: 'stale' }),
        review() {
          queue.push('Correction');
          return 'accept';
        },
      },
      true,
    );
    const result = await direct({
      provider,
      tools: {},
      question: 'Stock?',
      signal: new AbortController().signal,
      limits,
      steering,
    });
    assert.equal(result.finishReason, stop);
    assert.equal(result.text, undefined);
    assert.deepEqual(queue, ['Correction']);
  }
});

test('a rejected parallel buffer never reaches checkpoints or recovery evidence', async () => {
  const { lockedStore } = await import('../../sdk/typescript/core/test/action-fixture.mjs');
  const conversations = lockedStore();
  const saved = [];
  const save = conversations.save;
  conversations.save = async (key, value) => {
    const { execution } = JSON.parse(value).state;
    if (execution) saved.push(execution.facts);
    await save(key, value);
  };
  const shared = { count: 0 };
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    async execute({ sku }) {
      if (sku === 'green') return { count: 3 };
      shared.count = sku === 'red' ? 1 : 2;
      return shared;
    },
  });
  const call = sku => ({ name: 'stock', args: { sku } });
  const steps = [call('green'), { calls: [call('red'), call('blue')] }];
  let recovered;
  const provider = replay(
    {
      next(body) {
        if (steps.length) return steps.shift();
        recovered = JSON.parse(body.input.at(-1).content).evidence;
        return { text: 'Only green is verified.' };
      },
    },
    true,
  );
  const agent = createAgent({ model: reviewedModel(provider), tools: { stock } }).threads(
    { conversations },
    { version: '1', checkpoints: true },
  );
  const thread = agent.startThread({ scope: ['user'] });
  assert.equal(
    (
      await thread.run('Total?', {
        instructions: 'Compare.',
        limits: { maxSteps: 4, maxParallelReads: 2, maxTokens: 12000 },
      })
    ).finishReason,
    'error',
  );
  const { execution } = [...conversations.rows.values()][0];
  assert.equal((await thread.recover(execution.runId)).finishReason, 'completed');
  const expected = [{ ...call('green'), result: { count: 3 } }];
  assert.deepEqual(recovered, expected);
  assert.deepEqual(execution.facts, expected);
  for (const facts of saved) assert.ok(facts.every(fact => fact.args.sku === 'green'));
});

test('the standalone Workers binding rejects disabled reads', async () => {
  const secret = tool({
    kind: 'read',
    enabled: false,
    description: 'Private',
    inputSchema: z.object({}),
    execute: assert.fail,
  });
  {
    const tools = { secret };
    await assert.rejects(
      direct({
        provider: replay({ next: assert.fail }, true),
        tools,
        limits: { maxSteps: 1 },
        question: 'Stock?',
        signal: new AbortController().signal,
      }),
      /unsupported_tool/,
    );
  }
});

test('direct Workers binds a reservation to its preview, claim and business receipt', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE booking (guests INTEGER, revision TEXT, receipt TEXT UNIQUE); INSERT INTO booking VALUES (2,'v1',NULL)",
  );
  let claimed,
    approved,
    writes = 0,
    lookups = 0,
    generations = 0,
    allowed = true;
  const reserve = tool({
    kind: 'action',
    description: 'Change booking',
    inputSchema: z.strictObject({ guests: z.number().int() }),
    approval: 'required',
    preview: ({ guests }) => ({
      revision: db.prepare('SELECT revision FROM booking').get().revision,
      summary: 'Change booking',
      changes: { guests: { before: 2, after: guests } },
    }),
    execute({ guests }, { expectedVersion, idempotencyKey }) {
      writes++;
      db.prepare("UPDATE booking SET guests=?, revision='v3', receipt=? WHERE revision=? AND receipt IS NULL").run(
        guests,
        idempotencyKey,
        expectedVersion,
      );
      throw Error('Lost reply');
    },
    reconcile({ idempotencyKey }) {
      lookups++;
      return db.prepare('SELECT 1 FROM booking WHERE receipt=?').get(idempotencyKey) ? 'completed' : 'unknown';
    },
  });
  const provider = replay(
    {
      next() {
        generations++;
        return { name: 'reserve', args: { guests: 4 } };
      },
    },
    true,
  );
  const journal = {
    operation: 'booking/123',
    version: '1',
    saved: null,
    authorize: () => allowed,
    approve: () => approved && { approved, valid: true, authorized: true, revision: approved.previewResult.revision },
    claim(record) {
      if (claimed) return false;
      claimed = record;
      return { claimed, valid: true, authorized: true, revision: claimed.previewResult.revision };
    },
  };
  function run(saved, overrides) {
    return direct({
      provider,
      tools: { reserve },
      question: 'Update booking',
      limits: { maxSteps: 2 },
      signal: new AbortController().signal,
      journal: { ...journal, saved, ...overrides },
    });
  }
  const first = await run(null);
  assert.equal(first.errorCode, 'confirmation_required');
  approved = first.pending;
  db.exec("UPDATE booking SET revision='v2'");
  const changed = await run(approved);
  assert.equal(changed.errorCode, 'confirmation_required');
  assert.equal(changed.pending.previewResult.revision, 'v2');
  assert.equal(claimed, undefined);
  approved = changed.pending;
  assert.equal((await run(approved, { version: '2' })).errorCode, 'thread_conflict');
  assert.equal((await run(approved, { operation: 'another' })).errorCode, 'thread_conflict');
  assert.equal(writes, 0);
  await assert.rejects(run(approved), /Lost reply/);
  assert.equal(db.prepare('SELECT guests FROM booking WHERE receipt=?').get(journal.operation).guests, 4);
  assert.equal((await run(approved)).errorCode, 'confirmation_required');
  allowed = false;
  assert.equal((await run(claimed)).errorCode, 'forbidden');
  assert.equal(lookups, 0);
  allowed = true;
  assert.equal((await run(claimed)).text, 'Action completed.');
  assert.deepEqual([generations, writes, lookups], [1, 1, 1]);
});

test('Workers rejects corrupt claims and closes a revoked dispatch with its usage intact', async () => {
  let calls = 0,
    allowed = true;
  const events = [];
  const reserve = tool({
    kind: 'action',
    description: 'Reserve',
    inputSchema: z.object({ sku: z.string() }),
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    execute() {
      calls++;
    },
  });
  const options = {
    provider: replay({ next: () => ({ name: 'reserve', args: { sku: 'red' } }) }, true),
    tools: { reserve },
    question: 'Reserve',
    limits: { maxSteps: 1 },
    signal: new AbortController().signal,
    onEvent: e => events.push(e),
  };
  const facts = { valid: true, authorized: true, revision: '1' };
  const journal = {
    operation: 'r1',
    version: '1',
    saved: null,
    authorize: () => allowed,
    approve: approved => ({ approved, ...facts }),
    claim(claimed) {
      allowed = false;
      return { claimed, ...facts };
    },
  };
  for (const saved of [undefined, new Date(NaN), { operation: undefined }])
    await assert.rejects(direct({ ...options, journal: { ...journal, saved } }));
  assert.deepEqual(events, []);
  const result = await direct({ ...options, journal });
  assert.equal(result.errorCode, 'forbidden');
  assert.deepEqual(result.usage, { totalTokens: 69, inputTokens: null, outputTokens: null, cost: null });
  assert.equal(calls, 0);
  assert.deepEqual(
    events.slice(-2).map(e => [e.type, e.status]),
    [
      ['tool.completed', 'failed'],
      ['run.completed', 'failed'],
    ],
  );
});
