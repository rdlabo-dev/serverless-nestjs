import { readFile } from 'node:fs/promises';
import { Agent, initialize } from './dist/agent.mjs';

await initialize(await readFile(new URL('./dist/turn_probe_bg.wasm', import.meta.url)));

const inventory = new Map([['red', 12]]);
const agent = new Agent({
  tools: {
    stock: {
      parameters: {
        type: 'object',
        properties: { sku: { type: 'string' } },
        required: ['sku'],
        additionalProperties: false,
      },
      execute({ sku }) {
        return inventory.get(sku) ?? 0;
      },
    },
  },
  model({ review, evidence }) {
    if (review) return 'accept';
    if (evidence.length) return { text: `${evidence[0].result} bottles` };
    return { calls: [{ name: 'stock', args: { sku: 'red' } }] };
  },
});

console.log(await agent.run('How many red bottles remain?'));
