import { printEvent } from './support/trace.mjs';
// Real assistant, tools, history, routing and accounting. Only the model and
// Jev responses are scripted. The assertions keep the walkthrough honest.
import assert from 'node:assert/strict';
import { scriptedProvider } from './support/scripted-provider.mjs';
import { z } from 'zod';
import { ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';

const reads = [];
const script = scriptedProvider();
const { provider, prompts } = script;
let writes = 0;
const inputSchema = z.strictObject({ sku: z.string() });
const tools = {
  stock: tool({
    kind: ToolKind.Read,
    description: 'Check stock',
    inputSchema,
    execute({ sku }) {
      reads.push(sku);
      return { count: sku === 'red' ? 12 : 0 };
    },
  }),
  reserve: tool({
    kind: ToolKind.Action,
    description: 'Reserve a bottle',
    inputSchema,
    approval: 'required',
    preview: ({ sku }) => ({
      revision: '1',
      summary: `Reserve one ${sku} bottle?`,
      changes: { [sku]: { after: 1 } },
    }),
    execute: () => ++writes,
  }),
};

console.log('Offline demo • scripted model and reviewer • no API calls');
const thread = createAgent({ model: aiSdk(provider), tools }).startThread();
async function ask(question) {
  const turn = await thread.run(question, { onEvent: printEvent });
  const steps = turn.trace.flatMap(entry => {
    if (entry.stage === 'tool') return ['called ' + entry.name];
    if (entry.stage !== 'generate') return [];
    const verdict = entry.verdict === 'arguments' ? 'rejected arguments' : entry.verdict;
    return [entry.model + ' (' + verdict + ')'];
  });
  console.log(question);
  console.log(steps.join(' → '));
  console.log(turn.text, '·', turn.usage.totalTokens, 'tokens');
  return turn;
}

const first = await ask('How many red bottles are in stock?');
assert.deepEqual(reads, ['red']);
assert.equal(first.usage.totalTokens, 24);
assert.ok(JSON.stringify(prompts[2]).includes('"count":12'));
assert.deepEqual(script.proposed, ['blue', 'red']);
assert.equal(first.trace.find(entry => entry.stage === 'generate').verdict, 'arguments');
console.log('Rejected', script.proposed[0], 'before execution. Inventory reads:', reads.join(', '));
await ask('If we use six of those, how many remain?');
assert.ok(JSON.stringify(prompts[3]).includes(first.text));
const complex = await ask('How many cases of six cover an order for twelve bottles?');
assert.ok(complex.trace.some(e => e.stage === 'generate' && e.model === 'reasoning'));
const reservation = await ask('Reserve a red bottle.');
assert.equal(reservation.text, 'Confirmation required. No action taken.');
assert.equal(prompts.length, 6);
assert.equal(writes, 0);
console.log('Writes before confirmation:', writes);

const empty = createAgent({ model: aiSdk(provider), tools });
const before = prompts.length;
const decisionsBefore = script.decisions;
assert.equal(
  (await empty.run('Check stock.', { budget: { limitTokens: 10, usedTokens: 10 } })).toResponse().status,
  429,
);
assert.equal(prompts.length, before);
assert.equal(script.decisions, decisionsBefore);
console.log('\nBudget exhausted. HTTP 429 before classification.');
