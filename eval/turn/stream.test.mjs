import { workersProvider } from '@agent-inside/core/cloudflare';
import { direct } from './direct.mjs';
import { fixture, instructions, tasks } from '../../eval/cases.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('stream announces an offered tool only, then cancellation prevents review and dispatch', async () => {
  const controller = new AbortController();
  const notices = [],
    calls = [],
    requests = [],
    progress = [];
  const provider = workersProvider(
    {
      async run(_, body) {
        requests.push(body);
        const item = { type: 'function_call', name: 'active', arguments: '{"day":0}' };
        const events = [
          { type: 'response.output_item.added', item: { ...item, name: 'unknown' } },
          { type: 'response.output_item.added', item },
          {
            type: 'response.completed',
            response: { status: 'completed', usage: { total_tokens: 9 }, output: [item] },
          },
        ];
        return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')).body;
      },
    },
    'qa',
  );
  await assert.rejects(
    direct({
      provider,
      tools: fixture(tasks[0], calls),
      instructions,
      question: tasks[0].question,
      limits: { maxSteps: 2, maxTokens: 12000, maxParallelReads: 1 },
      signal: controller.signal,
      onEvent(event) {
        progress.push(event);
      },
      async selected(...args) {
        notices.push(args);
        controller.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(notices, [['active']]);
  assert.deepEqual(
    progress.map(e => [e.type, e.status]),
    [
      ['run.started', undefined],
      ['stage.started', undefined],
      ['tool.selected', undefined],
      ['stage.completed', 'cancelled'],
      ['run.completed', 'cancelled'],
    ],
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].stream, true);
  assert.deepEqual(calls, []);
});

test('a running Workers read receives the signal and cancellation prevents another generation', async () => {
  const controller = new AbortController();
  const { tool } = await import('@agent-inside/core');
  const { z } = await import('zod');
  const { replay } = await import('../../eval/replay.mjs');
  const events = [];
  let received,
    generations = 0;
  const stock = tool({
    kind: 'read',
    description: 'Count stock',
    inputSchema: z.strictObject({}),
    execute(_, { abortSignal }) {
      received = abortSignal;
      controller.abort();
      return 1;
    },
  });
  const provider = replay(
    {
      next() {
        generations++;
        return { name: 'stock', args: {} };
      },
    },
    true,
  );
  await assert.rejects(
    direct({
      provider,
      tools: { stock },
      instructions,
      question: 'Stock?',
      limits: { maxSteps: 2 },
      signal: controller.signal,
      onEvent: e => events.push(e),
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(
    events.slice(-2).map(e => [e.type, e.status]),
    [
      ['tool.completed', 'cancelled'],
      ['run.completed', 'cancelled'],
    ],
  );
  assert.equal(received, controller.signal);
  assert.equal(generations, 1);
});

test('non-finite limits cannot become absent during JSON encoding', async () => {
  let calls = 0;
  const provider = workersProvider(
    {
      async run() {
        calls++;
        return {};
      },
    },
    'qa',
  );
  for (const key of ['maxParallelReads', 'maxTokens', 'maxSteps']) {
    for (const value of [NaN, Infinity, -Infinity]) {
      await assert.rejects(
        direct({
          provider,
          tools: {},
          instructions,
          question: 'Total?',
          limits: { maxSteps: 1, [key]: value },
          signal: new AbortController().signal,
        }),
        { code: 'invalid_limit' },
      );
    }
  }
  assert.equal(calls, 0);
});

test('a late selection cannot announce a read from an earlier generation', async () => {
  const notices = [],
    events = [],
    calls = [];
  let stale;
  function provider() {
    return {
      async transport(_, announce) {
        if (!stale) {
          stale = announce;
          await announce('active');
          return { status: 'calls', calls: [{ name: 'active', args: { day: 0 } }], tokens: 2 };
        }
        await stale('cancelled');
        return { status: 'calls', calls: [{ name: 'answer_question', args: { message: '3' } }], tokens: 1 };
      },
      async jev() {
        return { answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } }, tokens: 1 };
      },
    };
  }
  provider.models = { routine: 'demo' };
  const result = await direct({
    provider,
    tools: fixture(tasks[0], calls),
    instructions,
    question: tasks[0].question,
    limits: { maxSteps: 2 },
    signal: new AbortController().signal,
    selected: async name => notices.push(name),
    onEvent: event => events.push(event),
  });
  await stale('active');
  assert.deepEqual(notices, ['active']);
  assert.equal(result.text, '3');
  assert.deepEqual(
    events.map(e => e.sequence),
    events.map((_, i) => i + 1),
  );
  assert.deepEqual(
    events.map(e => e.type),
    [
      'run.started',
      'stage.started',
      'tool.selected',
      'stage.completed',
      'stage.started',
      'stage.completed',
      'tool.started',
      'tool.completed',
      'stage.started',
      'stage.completed',
      'stage.started',
      'stage.completed',
      'run.completed',
    ],
  );
  assert.doesNotMatch(JSON.stringify(events), /day|message|arguments|question/);
});

test('Rust drops stale notices in the next generation and seals a cancelled stream', async () => {
  const { Turn } = await import('./dist/turn_probe.js');
  const parameters = { type: 'object', properties: {}, additionalProperties: false };
  const turn = new Turn(2, JSON.stringify([{ name: 'stock', kind: 'read', parameters }]));
  try {
    turn.watch();
    const first = JSON.parse(turn.step('{"value":null}')).events.at(-1);
    const second = JSON.parse(turn.step('{"value":null,"rejection":"invalid_call"}')).events.at(-1);
    assert.equal(turn.selection(first.stepId, 'stock'), undefined);
    assert.equal(JSON.parse(turn.selection(second.stepId, 'stock')).name, 'stock');
    assert.equal(JSON.parse(turn.finish(true)).at(-1).status, 'cancelled');
    assert.equal(turn.selection(second.stepId, 'stock'), undefined);
    assert.deepEqual(JSON.parse(turn.finish(true)), []);
    assert.throws(() => turn.step('{"value":null}'), /closed turn/);
  } finally {
    turn.free();
  }
});

test('invalid limits prevent even a metered classifier from starting', async () => {
  let calls = 0;
  function routing() {
    calls++;
    return { value: null, tokens: 1, cost: 0.01 };
  }
  for (const overrides of [
    { maxParallelReads: 0 },
    { maxParallelReads: 2 ** 53 },
    { maxParallelReads: false },
    { maxTokens: 2 ** 53 },
    { maxSteps: true },
    { maxSteps: 2 ** 32 },
    { maxSteps: -1 },
    { maxSteps: 1.25 },
    { maxTokens: null },
  ]) {
    await assert.rejects(
      direct({
        provider: workersProvider(
          {
            async run() {
              throw Error('unexpected generation');
            },
          },
          'qa',
        ),
        tools: {},
        question: 'Ready?',
        routing,
        limits: { maxSteps: 1, ...overrides },
        signal: new AbortController().signal,
      }),
      { code: 'invalid_limit' },
    );
  }
  assert.equal(calls, 0);
});

test('zero generations skip classification, reservation and model calls', async () => {
  const result = await direct({
    provider: workersProvider({ run: assert.fail }, 'qa'),
    tools: {},
    instructions,
    question: 'Ready?',
    signal: new AbortController().signal,
    limits: { maxSteps: 0 },
    budget: { update: assert.fail },
    routing: assert.fail,
  });
  assert.equal(result.finishReason, 'max_steps');
  assert.equal(result.errorCode, 'exhausted');
});
