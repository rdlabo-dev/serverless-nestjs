import assert from 'node:assert/strict';
import { z } from 'zod';
import { memoryThreadStore, tool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { inventory, lookup } from '../support/inventory.mjs';
import { offlineProvider } from '../support/local-provider.mjs';

const question = 'How much red wine do we have? Suggest an order if below 20.';
const includeWhite = 'Include white wine too.';
const followUp = 'Place the proposed order.';
await journey(inventory.count('red'), 8);
await journey(15, 5);

async function journey(redCount, expected) {
  const orders = [];
  const order = tool({
    kind: ToolKind.Action,
    description: 'Order bottles for dinner service',
    inputSchema: z.strictObject({ sku: z.enum(['red', 'white']), bottles: z.int().positive() }),
    approval: 'required',
    preview: ({ sku, bottles }) => ({
      revision: String(orders.length),
      summary: `Order ${bottles} bottles of ${sku}?`,
      changes: { [sku]: { after: bottles } },
    }),
    execute(input, { expectedVersion }) {
      assert.equal(expectedVersion, String(orders.length));
      orders.push(input);
      return input;
    },
    reply: result => `Ordered ${result.bottles} bottles of ${result.sku}.`,
  });

  // Script only the model. Each step depends on what actually reached its prompt.
  function call(toolName, input) {
    return {
      type: 'tool-call',
      toolCallId: crypto.randomUUID(),
      toolName,
      input: JSON.stringify(input),
    };
  }
  let proposed;
  const provider = offlineProvider('other', prompt => {
    const instruction = prompt.findLast(row => row.role === 'user').content[0].text;
    if (instruction === question) return call('stock', { sku: 'red' });
    if (instruction === followUp) {
      const previous = prompt.findLast(row => row.role === 'assistant').content[0].text;
      assert.ok(previous.includes(proposal.text));
      assert.ok(proposed);
      return call('order', proposed);
    }
    assert.equal(instruction, includeWhite);
    const [red, white] = prompt.filter(row => row.role === 'tool').map(row => row.content[0].output.value);
    assert.equal(red.sku, 'red');
    if (!white) return call('stock', { sku: 'white' });
    assert.equal(white.sku, 'white');
    if (red.count < 20) proposed = { sku: red.sku, bottles: 20 - red.count };
    const suggestion = proposed ? `I suggest ordering ${proposed.bottles} red.` : 'No red needed.';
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
    model: aiSdk(provider),
    tools: { stock: tool(lookup), order },
    storage: { conversations },
    execution: { interrupts: true, version: 'dinner-v1' },
    onEvent(event) {
      if (event.type === 'tool.started' && event.name === 'stock' && accepted === undefined)
        accepted = run.steer(includeWhite);
    },
  });
  const thread = agent.startThread({ scope: ['restaurant', 'manager'] });
  const context = { inventory: { count: sku => (sku === 'white' ? 20 : redCount) } };
  const run = thread.runStreamed(question, { context });
  const proposal = await run.result;
  assert.equal(accepted, true);
  assert.equal(proposal.finishReason, 'completed');
  assert.equal(proposal.text, `${redCount} red, 20 white. I suggest ordering ${expected} red.`);
  assert.deepEqual(orders, []);
  console.log(proposal.text);

  const pending = await thread.run(followUp, { context });
  assert.equal(pending.finishReason, 'interrupted');
  assert.equal(pending.interrupt.summary, `Order ${expected} bottles of red?`);
  assert.deepEqual(orders, []);
  console.log(pending.interrupt.summary);
  const decision = { interruptId: pending.interrupt.interruptId, approved: true };
  const confirmed = await thread.resume(decision);
  assert.equal(confirmed.finishReason, 'completed');
  assert.equal(confirmed.text, `Ordered ${expected} bottles of red.`);
  assert.equal(confirmed.usage.totalTokens, 0);
  console.log(confirmed.text);
  const repeated = await thread.resume(decision);
  assert.equal(repeated.text, 'Action completed.');
  assert.equal(repeated.usage.totalTokens, 0);
  assert.deepEqual(orders, [{ sku: 'red', bottles: expected }]);
  console.log('Approval submitted twice. One simulated order recorded.');
}
