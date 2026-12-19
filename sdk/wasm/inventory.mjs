import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { Agent, initialize } from './dist/agent.mjs';

await initialize(await readFile(new URL('./dist/turn_probe_bg.wasm', import.meta.url)));

const database = new DatabaseSync(':memory:');
try {
  database.exec(`
    CREATE TABLE stock (shop TEXT, sku TEXT, quantity INTEGER, PRIMARY KEY (shop, sku));
    INSERT INTO stock VALUES ('station', 'red', 12), ('harbor', 'red', 99);
  `);
  const lookup = database.prepare('SELECT quantity FROM stock WHERE shop = ? AND sku = ?');
  const sell = database.prepare('UPDATE stock SET quantity = quantity - 1 WHERE shop = ? AND sku = ?');
  const session = { shop: 'station', canRead: true };
  let reads = 0;
  let revokeDuringReview = false;
  const agent = new Agent({
    authorize: () => session.canRead,
    tools: {
      stock: {
        parameters: {
          type: 'object',
          properties: { sku: { type: 'string' } },
          required: ['sku'],
          additionalProperties: false,
        },
        execute({ sku }) {
          reads++;
          const row = lookup.get(session.shop, sku);
          if (!row) throw new Error('Unknown SKU');
          return row.quantity;
        },
      },
    },
    model(input) {
      assert.doesNotMatch(JSON.stringify(input), /\bstation\b|\bharbor\b|\b99\b/);
      if (input.review) {
        if (revokeDuringReview) session.canRead = false;
        return 'accept';
      }
      if (input.evidence.length) return { text: `${input.evidence[0].result} bottles` };
      return { calls: [{ name: 'stock', args: { sku: 'red' } }] };
    },
  });

  const question = 'How many red bottles remain?';
  const before = await agent.run(question);
  assert.equal(reads, 1);
  sell.run(session.shop, 'red');
  const after = await agent.run(question);
  assert.deepEqual([before, after], ['12 bottles', '11 bottles']);
  assert.equal(reads, 2);

  // A model verdict cannot override a revoked membership.
  revokeDuringReview = true;
  await assert.rejects(agent.run(question), /forbidden/);
  assert.equal(reads, 2);
  assert.equal(lookup.get('harbor', 'red').quantity, 99);
  console.log(before, '→', after);
} finally {
  database.close();
}
