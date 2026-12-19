import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { replay } from '../../../../eval/replay.mjs';
import { tool } from '@agent-inside/core';
import { MockLanguageModelV3 } from 'ai/test';

// Script a plausible but incorrect first proposal. Only the reviewed
// interpretation may cross the business boundary.
for (const [question, mistake, expected, value] of [
  ['How many guests are booked?', 'bookings', 'guests', 6],
  ['What is the second item?', 'quantity2', 'position2', 'Merlot'],
  ['Do we have three bottles in stock?', 'subtract3', 'available3', true],
  ['Can I cancel?', 'cancel', 'cancellable', false],
]) {
  test(question + ' rejects the first interpretation before dispatch', async () => {
    const write = mistake === 'cancel' || mistake === 'subtract3';
    const model = new MockLanguageModelV3({ modelId: 'offline' });
    const provider = { models: { routine: model, reasoning: model, advanced: model } };
    const executed = [];
    const proposals = [mistake, expected];
    const reviews = [];
    model.doGenerate = async () => {
      const field = proposals.shift();
      const part = field
        ? {
            type: 'tool-call',
            toolCallId: field,
            toolName: write && field === mistake ? 'change' : 'lookup',
            input: JSON.stringify({ field }),
          }
        : { type: 'text', text: String(value) };
      return {
        content: [part],
        finishReason: { unified: field ? 'tool-calls' : 'stop' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    };
    const choice = choice => ({ type: 'choice', choice, confidence: 1 });
    provider.jev = async ({ questions, state }) => {
      if (questions.review) reviews.push(state);
      return {
        tokens: 1,
        answers: questions.difficulty
          ? { difficulty: choice('routine'), read: choice('other') }
          : {
              review: choice(
                state.proposal.calls?.[0].args.field === mistake ? (write ? 'lookup' : 'arguments') : 'accept',
              ),
            },
      };
    };
    const lookup = tool({
      kind: 'read',
      description: 'Read a field',
      inputSchema: z.strictObject({ field: write ? z.literal(expected) : z.enum([mistake, expected]) }),
      execute({ field }) {
        executed.push(field);
        return { value };
      },
    });
    const change = tool({
      kind: 'action',
      description: 'Apply a change',
      inputSchema: z.strictObject({ field: z.literal(mistake) }),
      approval: 'not_required',
      preview() {
        executed.push('preview');
        return { revision: '1', summary: 'Change', changes: {} };
      },
      execute() {
        executed.push('write');
      },
    });
    const result = await createAgent({
      model: aiSdk(provider),
      tools: write ? { lookup, change } : { lookup },
    }).run(question);
    assert.deepEqual(executed, [expected]);
    assert.equal(result.text, String(value));
    for (const { messages } of reviews) assert.ok(!JSON.stringify(messages).includes(question));
    assert.deepEqual(
      reviews.map(r => r.question),
      [question, question],
    );
    assert.deepEqual(
      reviews.slice(0, 2).map(r => r.proposal.calls[0].args.field),
      [mistake, expected],
    );
  });
}

for (const workers of [true, false]) {
  test((workers ? 'Workers' : 'SDK') + ' asks after two retries of the same validated action', async () => {
    const offered = [],
      reviewed = [],
      effects = [],
      rubrics = [];
    const connection = replay(
      {
        next(input) {
          const names = input.tools?.map(tool => tool.name) ?? [];
          offered.push(names);
          assert.ok(names.includes('reserve'));
          return { name: 'reserve', args: { sku: offered.length === 1 ? 'red ' : 'red' } };
        },
        review(proposal, { questions }) {
          rubrics.push(questions.review);
          reviewed.push(proposal.calls[0].name);
          return 'retry';
        },
      },
      workers,
    );
    const reserve = tool({
      kind: 'action',
      approval: 'required',
      description: 'Reserve an item',
      inputSchema: z.strictObject({ sku: z.string().trim() }),
      preview() {
        effects.push('preview');
        return { revision: '1', summary: 'Reserve', changes: {} };
      },
      execute() {
        effects.push('write');
      },
    });
    const agent = createAgent({
      model: workers ? connection : aiSdk(connection),
      tools: { reserve },
    });
    const result = await agent.run('Go ahead');
    assert.deepEqual(effects, []);
    assert.deepEqual(reviewed, ['reserve', 'reserve']);
    assert.equal(offered.length, 2);
    assert.equal(rubrics.length, 2);
    assert.equal(result.finishReason, 'completed');
    assert.equal(result.text, 'No action taken. Could you clarify your request?');
  });
}

test('corrected arguments allow a clarification without further review', async () => {
  const prompts = [];
  const steps = [
    { name: 'reserve', args: { sku: 'red' } },
    { name: 'reserve', args: { sku: 'blue' } },
    { text: 'Reserved blue.' },
  ];
  const verdicts = ['arguments', 'clarify'];
  const provider = replay({
    next(input) {
      prompts.push(input.prompt[0].content);
      return steps.shift();
    },
    review() {
      return verdicts.shift();
    },
  });
  const reserve = tool({
    kind: 'action',
    approval: 'required',
    description: 'Reserve an item',
    inputSchema: z.strictObject({ sku: z.string() }),
    preview: assert.fail,
    execute: assert.fail,
  });
  const result = await createAgent({ model: aiSdk(provider), tools: { reserve } }).run('Reserve blue');
  assert.equal(result.text, 'No action taken. Could you clarify your request?');
  assert.equal(prompts.length, 2);
});

for (const workers of [true, false]) {
  for (const [reason, args] of [
    ['missing', {}],
    ['type', { sku: 42 }],
    ['retry', { sku: 'red' }],
    ['blocked', { sku: 'red' }],
  ]) {
    test((workers ? 'Workers' : 'SDK') + ' preserves non-execution on typed reply after ' + reason, async () => {
      let generations = 0;
      const connection = replay(
        {
          next() {
            if (++generations === 1) return { name: 'reserve', args };
            const message = '{"result":"Reserved red."}';
            return workers ? { name: 'answer_question', args: { message } } : { text: message };
          },
          review() {
            return reason === 'blocked' ? 'blocked' : 'retry';
          },
        },
        workers,
      );
      const reserve = tool({
        kind: 'action',
        approval: 'required',
        description: 'Reserve',
        inputSchema: z.strictObject({ sku: z.string() }),
        preview: assert.fail,
        execute: assert.fail,
      });
      const agent = createAgent({ model: workers ? connection : aiSdk(connection), tools: { reserve } });
      const result = await agent.run('Reserve red', { output: z.strictObject({ result: z.string() }) });
      assert.equal(result.output, undefined);
      assert.ok(result.text.startsWith('No action taken.'), result.text);
      assert.equal(generations, reason === 'blocked' ? 1 : 2);
    });
  }
}
