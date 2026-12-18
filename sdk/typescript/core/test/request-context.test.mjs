import { createAgent } from '@agent-inside/core';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolKind, tool } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';

import { transcriptFormat } from '@agent-inside/core/context';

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

        maxToolOutputBytes: 128,
        instructions: 'Preserve carton units',
      });
      const response = await agent.run('Check stock', {
        context: { secret: 'private-context' },
        ephemeral: { unit: 'carton-unit' },
      });
      assert.equal(reads, 1);
      assert.doesNotMatch(prompts.join(''), /private-canary|private-context/);
      if (oversized) {
        assert.equal(response.errorCode, 'exhausted');
        assert.doesNotMatch(response.text, /1 carton/);
        assert.doesNotMatch(prompts.join(''), /public-item/);
      } else {
        assert.equal(response.text, '1 carton');
        const drafts = prompts.filter(prompt => prompt.includes('public-item'));
        assert.ok(drafts.length >= 2);
        assert.ok(drafts.some(prompt => prompt.includes('review')));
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
