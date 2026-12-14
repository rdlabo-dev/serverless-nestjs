import test from 'node:test';
import assert from 'node:assert/strict';
import { createMysqlWorkspaceStore } from '@agent-inside/auth/mysql';

test('only a duplicate insert represents an existing workspace record', async () => {
  const duplicate = Object.assign(new Error('duplicate key'), { code: 'ER_DUP_ENTRY' });
  const unavailable = new Error('connection lost');
  let failure = duplicate;
  const store = createMysqlWorkspaceStore({
    sql: (parts) => parts[0].trim(),
    table: 'records',
    transaction: (work) =>
      work(async (query) => {
        if (query.startsWith('INSERT')) throw failure;
        return [{ affectedRows: 0 }, undefined];
      }),
  });
  const insert = () => store.insert('action:key', 'owner', { id: 'item', expiresAt: Date.now() + 60000 });
  assert.equal(await insert(), false);
  failure = new Error('driver wrapper', { cause: duplicate });
  assert.equal(await insert(), false);
  failure = unavailable;
  await assert.rejects(insert, (error) => error === unavailable);
});

test('approval uses the database flag and requires a mutation header', async () => {
  const store = createMysqlWorkspaceStore({
    sql: (parts) => parts[0].trim(),
    table: 'records',
    execute: async (query) =>
      query.startsWith('SELECT') ? [[{ data: '{"approved":false}', approved: 1 }], []] : [undefined, []],
  });
  assert.deepEqual(await store.get('action:key'), { approved: true });
  await assert.rejects(store.approve('owner', 'item'), TypeError);
});
