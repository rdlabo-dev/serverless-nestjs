import assert from 'node:assert/strict';
import { z } from 'zod';
import { memoryThreadStore, tool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { inventory, lookup } from '../support/inventory.mjs';
import { offlineProvider } from '../support/local-provider.mjs';

const question = 'How much red wine do we have? Suggest an order if below 20.';
const includeWhite = 'Include white wine too.';
const followUp = 'Place the proposed order.';
const orders = [];
const order = tool({
  kind: ToolKind.Action,
  description: 'Order bottles for dinner service',
  inputSchema: z.strictObject({ sku: z.enum(['red', 'white']), bottles: z.int().positive() }),
  approve: ({ sku, bottles }) => ({ summary: `Order ${bottles} bottles of ${sku}?`, version: '1' }),
  execute(input) {
    orders.push(input);
    return 'Ordered.';
  },
});

// Script only the model. Each step depends on what actually reached its prompt.
const call = (toolName, input) => ({
  type: 'tool-call',
  toolCallId: crypto.randomUUID(),
  toolName,
  input: JSON.stringify(input),
});
const provider = offlineProvider('other', (prompt) => {
  const instruction = prompt.findLast((row) => row.role === 'user').content[0].text;
  if (instruction === question) return call('stock', { sku: 'red' });
  if (instruction === followUp) {
    const previous = prompt.findLast((row) => row.role === 'assistant').content[0].text;
    const [, bottles] = previous.match(/I suggest ordering (\d+) red/);
    return call('order', { sku: 'red', bottles: Number(bottles) });
  }
  assert.equal(instruction, includeWhite);
  const [red, white] = prompt.filter((row) => row.role === 'tool').map((row) => row.content[0].output.value);
  assert.equal(red.sku, 'red');
  if (!white) return call('stock', { sku: 'white' });
  assert.equal(white.sku, 'white');
  const suggestion = red.count < 20 ? `I suggest ordering ${20 - red.count} red.` : 'No red needed.';
  return { type: 'text', text: `${red.count} red, ${white.count} white. ${suggestion}` };
});

// Serialize approvals for this single-process fixture.
const conversations = memoryThreadStore();
let queue = Promise.resolve();
conversations.withLock = (_, work) => {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
};
let accepted;
const agent = createAgent({
  provider,
  tools: { stock: tool(lookup), order },
  storage: { conversations },
  execution: { interrupts: true, version: 'dinner-v1' },
  onEvent(event) {
    if (event.type === 'tool.started' && event.name === 'stock' && accepted === undefined)
      accepted = run.steer(includeWhite);
  },
});
const thread = agent.startThread({ scope: ['restaurant', 'manager'] });
const context = { inventory: { count: (sku) => sku === 'white' ? 20 : inventory.count(sku) } };
const run = thread.runStreamed(question, { context });
const proposal = await run.result;
assert.equal(accepted, true);
assert.equal(proposal.finishReason, 'completed');
assert.equal(proposal.text, '12 red, 20 white. I suggest ordering 8 red.');
assert.deepEqual(orders, []);
console.log(proposal.text);

const pending = await thread.run(followUp, { context });
assert.equal(pending.finishReason, 'interrupted');
assert.equal(pending.interrupt.summary, 'Order 8 bottles of red?');
assert.deepEqual(orders, []);
console.log(pending.interrupt.summary);
const decision = { interruptId: pending.interrupt.interruptId, approved: true };
assert.equal((await thread.resume(decision)).finishReason, 'completed');
await thread.resume(decision);
assert.deepEqual(orders, [{ sku: 'red', bottles: 8 }]);
console.log('Approval submitted twice. One simulated order recorded.');
