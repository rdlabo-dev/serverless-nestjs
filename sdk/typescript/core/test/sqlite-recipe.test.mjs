import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { testThreadStore } from '@agent-inside/core/testing';

function sqliteThreadStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_threads (
      storage_key TEXT PRIMARY KEY,
      snapshot    TEXT NOT NULL,
      updated_at  INTEGER NOT NULL
    )
  `);
  const selectStmt = db.prepare('SELECT snapshot FROM agent_threads WHERE storage_key = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO agent_threads (storage_key, snapshot, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(storage_key) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at
  `);
  const queues = new Map();

  return {
    async load(key) {
      const row = selectStmt.get(key);
      return row?.snapshot;
    },
    async save(key, snapshot) {
      upsertStmt.run(key, snapshot, Date.now());
    },
    withLock(key, work) {
      const previous = queues.get(key) ?? Promise.resolve();
      const run = previous.catch(() => {}).then(() => work());
      const tail = run
        .then(() => {}, () => {})
        .finally(() => {
          if (queues.get(key) === tail) queues.delete(key);
        });
      queues.set(key, tail);
      return run;
    },
  };
}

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
