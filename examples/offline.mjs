// Real assistant, tools, history, routing and accounting. Only the model and
// Jev responses are scripted. The assertions keep the walkthrough honest.
import assert from 'node:assert/strict';
import { scriptedProvider } from './scripted-provider.mjs';
import { z } from 'zod';
import { createAgent, tool, ToolKind } from '@agent-inside/core';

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
    approve: () => false,
    execute: () => ++writes,
  }),
};

console.log('Offline demo • scripted model and reviewer • no API calls');
const thread = createAgent({ provider, tools }).startThread();
async function ask(question) {
  const turn = await thread.run(question);
  const trace = turn.trace.flatMap((event) => {
    if (event.stage === 'generate') {
      const verdict = event.verdict === 'arguments' ? 'rejected arguments' : event.verdict;
      return [event.model + ' (' + verdict + ')'];
    }
    if (event.stage === 'tool') return ['called ' + event.name];
    return [];
  });
  console.log('\n' + question + '\n' + trace.join(' → '));
  console.log(turn.text, '·', turn.usage.totalTokens, 'tokens');
  return turn;
}

const first = await ask('How many red bottles are in stock?');
assert.deepEqual(reads, ['red']);
assert.equal(first.usage.totalTokens, 25);
assert.ok(JSON.stringify(prompts[2]).includes('"count":12'));
console.log('Rejected blue before execution. Inventory reads:', reads.join(', '));
await ask('If we use six of those, how many remain?');
assert.ok(JSON.stringify(prompts[3]).includes(first.text));
const complex = await ask('How many cases of six cover an order for twelve bottles?');
assert.ok(complex.trace.some((e) => e.stage === 'generate' && e.model === 'reasoning'));
await ask('Reserve a red bottle.');
assert.ok(JSON.stringify(prompts[6]).includes('confirmation_required'));
assert.equal(writes, 0);
console.log('Writes before confirmation:', writes);

const empty = createAgent({ provider, tools, budget: { limitTokens: 10, usedTokens: 10 } });
const before = prompts.length;
const decisionsBefore = script.decisions;
assert.equal((await empty.run('Check stock.')).toResponse().status, 429);
assert.equal(prompts.length, before);
assert.equal(script.decisions, decisionsBefore);
console.log('\nBudget exhausted. HTTP 429 before classification.');
