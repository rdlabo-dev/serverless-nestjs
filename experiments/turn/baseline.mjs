import assert from 'node:assert/strict';
import { createAgent, tool } from '@agent-inside/core/ai-sdk';
import { ToolKind } from '@agent-inside/core';
import { z } from 'zod';
import { replay } from '../../eval/replay.mjs';
import cases from './cases.json' with { type: 'json' };

for (const workers of [false, true]) for (const scenario of cases) {
  let generated = 0;
  const reviewed = [];
  const calls = [];
  const evidence = [];
  const provider = replay({
    next: () => structuredClone(scenario.steps[generated++]),
    review(proposal) {
      const call = proposal.calls?.[0];
      reviewed.push(call ? call.name + ':' + call.args.sku : proposal.answer);
      return scenario.reviews[reviewed.length - 1][1];
    },
  }, workers);
  const inputSchema = z.strictObject({ sku: z.string() });
  const tools = {
    stock: tool({
      kind: ToolKind.Read, description: 'Count stock', inputSchema,
      async execute({ sku }) {
        calls.push('stock:' + sku);
        const count = sku === 'red' ? 12 : 4;
        evidence.push(count);
        return count;
      },
    }),
    reserve: tool({
      kind: ToolKind.Action, description: 'Reserve', inputSchema,
      approve: () => true,
      async execute({ sku }) {
        calls.push('reserve:' + sku);
        return { sku };
      },
      reply: ({ sku }) => 'Reserved ' + sku + '.',
    }),
  };
  const limits = { maxSteps: scenario.maxSteps ?? 5, maxParallelReads: 2 };
  const turn = await createAgent({ provider, tools, limits }).run(scenario.question, { scope: ['owner'] });
  assert.deepEqual(reviewed, scenario.reviews.map(([name]) => name));
  assert.deepEqual(calls, scenario.calls);
  assert.deepEqual(evidence, scenario.evidence.flat());
  assert.equal(generated, scenario.steps.length);
  assert.equal(turn.text, scenario.text);
  assert.equal(turn.finishReason, scenario.error ? 'max_steps' : 'completed');
  assert.equal(turn.errorCode, scenario.error);
  assert.equal(turn.usage.totalTokens, scenario.tokens[workers ? 'workers' : 'sdk']);
}
