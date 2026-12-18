import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { repairs, reviewQuestion } from '../dist/loop/repair.js';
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
      [question, question, question],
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
    const question = 'Which quantity should I use?';
    const connection = replay(
      {
        next(input) {
          const names = input.tools?.map(tool => tool.name) ?? [];
          offered.push(names);
          if (names.includes('reserve'))
            return { name: 'reserve', args: { sku: offered.length === 1 ? 'red ' : 'red' } };
          return workers
            ? { name: 'ask_user', args: { message: question, options: [], clarification: 'none' } }
            : { text: offered.length === 3 ? 'malformed' : JSON.stringify({ question }) };
        },
        review(proposal, { questions }) {
          rubrics.push(questions.review);
          const name = proposal.calls?.[0].name;
          reviewed.push(name ?? 'answer');
          if (name === 'reserve') return 'retry';
          return !workers && reviewed.length === 3 ? 'clarify' : 'accept';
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
    const result = await agent.run(
      'Go ahead',
      workers ? {} : { output: z.strictObject({ question: z.string() }), limits: { maxSteps: 5 } },
    );
    assert.deepEqual(effects, []);
    assert.deepEqual(reviewed, ['reserve', 'reserve', ...(workers ? ['ask_user'] : ['answer', 'answer'])]);
    assert.deepEqual(offered[2], workers ? ['ask_user'] : []);
    for (const rubric of rubrics.slice(2)) assert.deepEqual(rubric, reviewQuestion('question'));
    assert.equal(result.finishReason, 'completed');
    assert.equal(workers ? result.text : result.output.question, question);
  });
}

test('corrected arguments do not turn an ordinary SDK reply retry into another clarification', async () => {
  const prompts = [];
  const steps = [
    { name: 'reserve', args: { sku: 'red' } },
    { name: 'reserve', args: { sku: 'blue' } },
    { text: 'Which?' },
    { text: 'Which size?' },
  ];
  const verdicts = ['arguments', 'clarify', 'retry', 'accept'];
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
  assert.equal(result.text, 'Which size?');
  assert.ok(prompts[3].includes(repairs.retry));
});
