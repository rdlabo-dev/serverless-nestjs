import { it, expect } from 'vitest';
import { Journal } from './checkpoint.js';
import { Observation } from './observation.js';

it('recovers the last matching read by nested object content while preserving array order', async () => {
  const args = { sku: 'red', filter: { a: 1, b: [1, 2] } };
  const facts = [12, 10].map((result) => ({ name: 'stock', args, result }));
  const journal = new Journal(
    { version: '1', ttlMs: 5000, reads: new Set(['stock']), writes: new Set() },
    { version: '1', runId: 'id', message: 'stock', expiresAt: Date.now() + 5000, totalTokens: 0, facts },
    async () => {},
  );
  expect(journal.evidence()).toEqual([facts[1]]);
  const observer = new Observation();
  observer.journal = journal;
  expect(
    await observer.dispatch(
      { name: 'stock', args: { filter: { b: [1, 2], a: 1 }, sku: 'red' } },
      undefined,
      async () => 99,
    ),
  ).toBe(10);
  expect(journal.lookup({ name: 'stock', args: { ...args, filter: { a: 1, b: [2, 1] } } })).toBeUndefined();
  expect(facts).toHaveLength(2);
});
