import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { testThreadStore } from '@agent-inside/core/testing';

import { sqliteThreadStore } from '../../../../examples/typescript/sqlite-threads.mjs';

test('documented SQLite ThreadStore recipe passes testThreadStore conformance', async () => {
  const dbs = [];
  try {
    await testThreadStore(
      () => {
        const db = new DatabaseSync(':memory:');
        dbs.push(db);
        return sqliteThreadStore(db);
      },
      { requireLock: true },
    );
  } finally {
    for (const db of dbs) db.close();
  }
});
