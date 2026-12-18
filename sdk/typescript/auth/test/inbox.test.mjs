import test from 'node:test';
import assert from 'node:assert/strict';
import { actionInbox } from '../dist/approvals.js';

test('expired receipts are replaced and a failed insert cannot masquerade as pending', async () => {
  let row = { approved: true, expiresAt: 0, id: 'old', owner: 'a', audience: 'shop' };
  const inbox = actionInbox(
    {
      async get() {
        return row;
      },
      async insert(_, owner, value) {
        if (!row || row.expiresAt > Date.now()) return false;
        row = value;
        return true;
      },
      async remove(_, id) {
        if (row?.id !== id) return false;
        row = undefined;
        return true;
      },
    },
    'a',
    'shop',
    'client',
    'binding',
  );
  const call = () => inbox('change', { qty: 2 });
  assert.equal(await call(), undefined);
  assert.notEqual(row.id, 'old');
  assert.equal(row.approved, false);
  row.approved = true;
  const key = row.id;
  assert.equal(await call(), key);
  await assert.rejects(call(), /persist approval/);
});

test('non-JSON arguments never reach the approval store', async () => {
  let reads = 0;
  const inbox = actionInbox(
    {
      async get() {
        reads++;
      },
    },
    'alice',
    'shop',
    'client',
    'binding',
  );
  class Batch extends Array {}
  for (const value of [new Batch('red'), new Set(['red']), new Date(), undefined, NaN, -0, Array(1).concat(2)])
    await assert.rejects(inbox('reserve', { value }), /JSON/);
  assert.equal(reads, 0);
});
