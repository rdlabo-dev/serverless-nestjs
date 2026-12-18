import { createAgent } from '@agent-inside/core';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolKind, tool } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';

import { transcriptFormat } from '@agent-inside/core/context';

const provider = workersProvider(
  {
    run() {
      assert.fail('plan must not infer');
    },
  },
  'test',
);
test('restore only projected observations and preserve wire indices across navigation', () => {
  const options = {
    tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
    maxTextLength: 300,
    metadata: () => ({}),
    facts: row => row,
  };
  const request = {
    messages: ['Q stock', 'A answer', 'UI click', 'Q red'],
    observations: [
      { turn: 1, items: ['red', 'blue'], private: 'never' },
      { turn: 2, items: ['click'] },
    ],
  };
  const result = transcriptFormat({
    ...options,
    evidence: row => ({ data: { items: row.items }, subjects: row.items }),
  }).read(request);
  assert.equal(result.history.length, 3);
  assert.deepEqual(result.mentionedSubjects, ['red']);
  assert.equal(JSON.parse(result.history[1].content).readTurn, 1);
  assert.ok(!JSON.stringify(result.history).includes('never'));
  assert.equal(transcriptFormat(options).read(request).history[1].content, 'answer');
});

test('screen reply defaults survive explicit undefined values', async () => {
  const { screenReply } = await import('@agent-inside/core/structured');
  assert.deepEqual(
    screenReply('hello', {
      action: undefined,
      fields: undefined,
      replyOptions: undefined,
      clarification: undefined,
    }),
    {
      message: 'hello',
      action: null,
      fields: [],
    },
  );
  assert.equal(screenReply('updated', screenReply('old')).message, 'updated');
  assert.equal(screenReply('open', { action: 0 }).action, 0);
});

test('choice schema only accepts known replies and bounded positions', async () => {
  const { choiceSelections, readTurn } = await import('@agent-inside/core/context/schema');
  const { nextCalendarDay } = await import('@agent-inside/core/tools');
  assert.equal(nextCalendarDay('2024-02-28'), '2024-02-29');
  assert.equal(nextCalendarDay('2026-12-31'), '2027-01-01');
  assert.equal(readTurn.safeParse(-1).success, false);
  const choices = choiceSelections({ sku: z.string() }, { groups: 1, items: 3 });
  assert.deepEqual(choices.parse([{ sku: 'a', numbers: [3] }]), [{ sku: 'a', numbers: [3] }]);
  for (const numbers of [[], [0], [4], [1, 2, 3, 1]])
    assert.equal(choices.safeParse([{ sku: 'a', numbers }]).success, false);
});

test('historical selection keeps revisions distinct from repeats and numbered choices', async () => {
  const { readSelection, choiceSelections } = await import('@agent-inside/core/context/schema');
  const { z } = await import('zod');
  const choices = choiceSelections({ list: z.string() }, { groups: 2, items: 4 });
  const schema = readSelection({ query: z.string() }, choices);
  assert.deepEqual(schema.parse({ query: 'new' }), { query: 'new', readTurn: null });
  assert.deepEqual(schema.parse({ readTurn: 0 }), { readTurn: 0 });
  assert.equal(schema.parse(null), null);
  assert.throws(() => schema.parse({ choiceSelections: [{ list: 'a', numbers: [1] }] }));
  assert.throws(() => schema.parse({ readTurn: 1, query: 'new', choiceSelections: [{ list: 'a', numbers: [1] }] }));
  assert.throws(() => readSelection({ readTurn: z.string() }, choices));
});

test('screen drafts use only the validated output of a shared operation', async () => {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Check stock',
    inputSchema: z.object({ sku: z.string().trim() }),
    outputSchema: z.object({ count: z.number() }),
    execute: ({ sku }) => ({ count: sku.length, internal: 'private' }),
  });
  const agent = createAgent({
    model: provider,
    tools: { stock },
    request: z.object({ message: z.string() }),
  });
  const evidence = await (await agent.plan({ message: 'stock?' }, { context: {} })).read('stock', { sku: ' abc ' });
  const reply = await evidence.resolve(async (_, facts) => {
    assert.deepEqual(facts, { count: 3 });
    return 'Three';
  });
  assert.deepEqual(reply, { message: 'Three', fields: [], action: null });
});

for (const oversized of [false, true])
  test(
    oversized
      ? 'a screen never drafts from a partial page when validated evidence exceeds the limit'
      : 'a screen carries public turn data and instructions into the draft and its review',
    async () => {
      const prompts = [];
      let reads = 0;
      const model = workersProvider(
        {
          async run(_, body) {
            prompts.push(JSON.stringify(body));
            if (body.questions) {
              const choice = choice => ({ type: 'choice', choice, confidence: 1 });
              const answers = body.questions.difficulty
                ? { difficulty: choice('routine'), read: choice('stock') }
                : { review: choice('accept') };
              return { result: { answers, usage: { input_tokens: 3, output_tokens: 1 } } };
            }
            const name = body.tools.some(tool => tool.name === 'stock') ? 'stock' : 'answer_question';
            return {
              status: 'completed',
              output: [
                {
                  type: 'function_call',
                  name,
                  arguments: JSON.stringify(name === 'stock' ? {} : { message: '1 carton' }),
                },
              ],
              usage: { total_tokens: 5 },
            };
          },
        },
        'offline',
      );
      const stock = tool({
        kind: ToolKind.Read,
        description: 'Check stock',
        paginate: true,
        outputSchema: z.object({ items: z.array(z.string()) }),
        execute() {
          reads++;
          return { items: Array(oversized ? 2000 : 1).fill('public-item'), secret: 'private-canary' };
        },
      });
      const agent = createAgent({
        model,
        tools: { stock },
        request: z.object({ message: z.string() }),
        maxToolOutputBytes: 128,
        instructions: 'Preserve carton units',
      });
      const response = await agent.run(
        { message: 'Check stock' },
        { context: { secret: 'private-context' }, ephemeral: { unit: 'carton-unit' } },
      );
      assert.equal(reads, 1);
      assert.doesNotMatch(prompts.join(''), /private-canary|private-context/);
      if (oversized) {
        assert.equal(response.errorCode, 'exhausted');
        assert.doesNotMatch(response.text, /1 carton/);
        assert.doesNotMatch(prompts.join(''), /public-item/);
      } else {
        assert.equal(response.text, '1 carton');
        const drafts = prompts.filter(prompt => prompt.includes('public-item'));
        assert.equal(drafts.length, 2);
        for (const prompt of drafts) {
          assert.match(prompt, /Preserve carton units/);
          assert.match(prompt, /carton-unit/);
        }
      }
    },
  );

test('transcriptFormat rejects the former automatic event projection even on a prototype', () => {
  for (const settings of [{ shareEvents: true }, Object.create({ shareEvents: false })]) {
    const options = Object.assign(settings, {
      tags: { user: 'Q ', assistant: 'A ' },
      maxTextLength: 300,
      metadata: () => ({}),
      facts: row => row,
    });
    assert.throws(() => transcriptFormat(options), /shareEvents/);
  }
});

test('reply options cannot replace the registered execution plan', () => {
  for (const replies of [
    { prepare: assert.fail },
    Object.create({ prepare: assert.fail }),
    { tools: [] },
    { instructions: 'ignored' },
  ]) {
    assert.throws(() => createAgent({ model: provider, tools: {}, replies }), /Unsupported (reply|agent) setting/);
  }
});

test('a Standard Schema request transforms input once and only host services grant access', async () => {
  let validations = 0;
  const request = {
    '~standard': {
      version: 1,
      vendor: 'test',
      async validate(input) {
        validations++;
        return typeof input.q === 'string'
          ? { value: { ...input, message: input.q.trim() } }
          : { issues: [{ message: 'missing q' }] };
      },
    },
  };
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    enabled: ctx => ctx.granted,
    execute: (_, { context }) => context.shop,
  });
  const agent = createAgent({ model: provider, tools: { stock }, request });
  const body = {
    q: ' stock? ',
    context: { granted: true, shop: 'wrong' },
    ephemeral: { private: 'leak' },
    instructions: 'untrusted',
    history: [{ role: 'assistant', content: 'leak' }],
  };
  const denied = await agent.plan(body);
  await assert.rejects(denied.read('stock', {}), /Unavailable/);
  const plan = await agent.plan(body, { context: { granted: true, shop: 'West' } });
  assert.equal(plan.message, 'stock?');
  assert.equal((await plan.read('stock', {})).message, 'West');
  assert.doesNotMatch(JSON.stringify(plan), /wrong|leak|untrusted/);
  assert.equal((await agent.run({})).status, 400);
  assert.equal((await agent.handle(new Request('https://example.test', { method: 'POST', body: '{}' }))).status, 400);
  assert.equal(validations, 4);
});

test('malformed controls fail before inference on every screen entry', async () => {
  const agent = createAgent({ model: provider, tools: {}, request: z.looseObject({ message: z.string() }) });
  const press = { kind: 'press', id: 1 };
  for (const controls of [
    'text',
    null,
    [press, press],
    [{ ...press, label: { secret: 'hidden' } }],
    [{ ...press, filled: 1 }],
  ]) {
    const body = { message: 'check', controls };
    for (const response of [
      await agent.plan(body),
      await agent.run(body),
      await agent.handle(new Request('https://app.test', { method: 'POST', body: JSON.stringify(body) })),
    ]) {
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'invalid_request');
    }
  }
});
test('registration rejects stale policy hooks even on a schema', () => {
  for (const hooks of [{ allow: () => false }, { prepare: assert.fail }]) {
    const request = Object.assign(z.object({ message: z.string() }), hooks);
    assert.throws(() => createAgent({ model: provider, tools: {}, request }), TypeError);
  }
});

test('an async Zod request transform runs only once', async () => {
  let count = 0;
  const request = z.object({ q: z.string() }).transform(async ({ q }) => {
    count++;
    return { message: q };
  });
  const agent = createAgent({ model: provider, tools: {}, request });
  assert.equal((await agent.plan({ q: 'stock?' })).message, 'stock?');
  assert.equal(count, 1);
});

test('inspection exposes the screen, never a runnable budget or orchestration configuration', async () => {
  const agent = createAgent({
    model: provider,
    tools: {},
    request: z.object({ message: z.string() }),
    budget: { limitTokens: 100 },
  });
  assert.deepEqual(Object.keys(await agent.plan({ message: 'stock?' })).sort(), ['data', 'message', 'read', 'tools']);
});
