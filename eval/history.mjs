import assert from 'node:assert/strict';
import { MockLanguageModelV3 } from 'ai/test';
import { threadSnapshot } from '../sdk/typescript/core/dist/context/snapshot.js';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { localProvider } from '../examples/typescript/support/local-provider.mjs';
import { lookup } from '../examples/typescript/support/inventory.mjs';

// Hold the result size and summary constant to isolate storage growth.
const model = new MockLanguageModelV3({
  modelId: 'local',
  async doGenerate(request) {
    const result = await localProvider.models.routine.doGenerate(request);
    if (JSON.stringify(request.prompt).includes('Update a handoff')) {
      result.content = [{ type: 'text', text: 'Stock checked.' }];
      result.finishReason = { unified: 'stop' };
    }
    return result;
  },
});
const provider = { ...localProvider, models: { routine: model, reasoning: model, advanced: model } };
const tools = {
  stock: tool({ ...lookup, execute: ({ sku }) => ({ sku, count: 12, large: 'x'.repeat(1000) }) }),
};
let wire;
const conversations = {
  async load() {
    return wire;
  },
  async save(_, state) {
    wire = state;
  },
};
function build() {
  return createAgent({ model: aiSdk(provider), tools, storage: { conversations } });
}
let thread = build().startThread({ scope: ['local'] });
const rows = [];
for (let turns = 1; turns <= 100; turns++) {
  const turn = await thread.run('red');
  assert.equal(turn.text, 'red: 12 bottles');
  if (![1, 10, 40, 100].includes(turns)) continue;
  const start = performance.now();
  const state = threadSnapshot.decode(wire);
  const decodeMs = performance.now() - start;
  const { history, recent, pending = [], checkpoint } = state;
  assert.equal(history.messages.length, turns * 2);
  assert.equal(history.observations.length, turns);
  assert.equal(history.observations[0].tools[0].result.count, 12);
  assert.deepEqual(history.messages.slice(-(recent.length + pending.length)), [...pending, ...recent]);
  if (turns >= 40) assert.ok(checkpoint);
  const bytes = Buffer.byteLength(wire);
  const repeatedBytes = Buffer.byteLength(JSON.stringify([...pending, ...recent])) - 2;
  rows.push({
    turns,
    bytes,
    repeatedBytes,
    percent: +((100 * repeatedBytes) / bytes).toFixed(2),
    through: checkpoint?.through,
    decodeMs: +decodeMs.toFixed(2),
  });
  thread = build().resumeThread(turn.threadId, { scope: ['local'] });
}
console.table(rows);
