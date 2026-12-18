import assert from 'node:assert/strict';
import { createAgent, memoryBudgetStore, memoryThreadStore, ToolKind, tool } from '@agent-inside/core';
import { createAgentClient } from '@agent-inside/core/client';
import { defineProvider } from '@agent-inside/core/provider';
import { testBudgetStore, testThreadStore } from '@agent-inside/core/testing';
import { z } from 'zod';

const reads = [];
const readStock = tool({
  kind: ToolKind.Read,
  description: 'Read stock level',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: async ({ sku }) => {
    reads.push(sku);
    return { sku, count: 7 };
  },
});

let called = false;
const model = defineProvider({
  models: 'smoke-model',
  capabilities: { 'smoke-model': { tools: true, maxOutputTokens: true } },
  decide: async (input) => {
    const answers = {};
    for (const [key, q] of Object.entries(input.questions)) {
      const choices = Object.keys(q.criteria ?? {});
      const choice = choices.includes('accept')
        ? 'accept'
        : choices.includes('routine')
          ? 'routine'
          : choices[0];
      answers[key] = { type: 'choice', choice, confidence: 1 };
    }
    return { answers, tokens: 1, inputTokens: 1, outputTokens: 0 };
  },
  generate: async () => {
    if (!called) {
      called = true;
      return {
        status: 'calls',
        calls: [{ name: 'readStock', args: { sku: 'red' }, id: 'c1' }],
        tokens: 2,
      };
    }
    return {
      status: 'calls',
      calls: [{ name: 'answer_question', args: { message: '7 red bottles in stock.' }, id: 'c2' }],
      tokens: 2,
    };
  },
});

const agent = createAgent({
  model,
  review: 'writes',
  tools: { readStock },
  storage: { conversations: memoryThreadStore() },
});

const stages = [];
const client = createAgentClient({
  endpoint: 'https://smoke.test/chat',
  fetch: async () => agent.runStreamed('How many red bottles?', { scope: ['smoke'] }).toResponse(),
});
const reply = await client.send('How many red bottles?', {
  onProgress: stage => stages.push(stage),
});
assert.equal(reply.data.text, '7 red bottles in stock.');
assert.deepEqual(reads, ['red']);
assert.ok(stages.includes('generate'), 'expected progress events over SSE');

await testThreadStore(() => memoryThreadStore());
await testBudgetStore(() => memoryBudgetStore());

const runtime = typeof Deno !== 'undefined' ? `deno ${Deno.version.deno}` : typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
console.log(`runtime-smoke OK (${runtime})`);
