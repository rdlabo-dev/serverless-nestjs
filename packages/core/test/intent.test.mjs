import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent } from '@agent-inside/core/ai-sdk';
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
    const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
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
    const result = await createAgent({ provider, tools: write ? { lookup, change } : { lookup } }).run(question);
    assert.deepEqual(executed, [expected]);
    assert.equal(result.text, String(value));
    for (const { messages } of reviews) assert.ok(!JSON.stringify(messages).includes(question));
    assert.deepEqual(
      reviews.map((r) => r.question),
      [question, question, question],
    );
    assert.deepEqual(
      reviews.slice(0, 2).map((r) => r.proposal.calls[0].args.field),
      [mistake, expected],
    );
  });
}
