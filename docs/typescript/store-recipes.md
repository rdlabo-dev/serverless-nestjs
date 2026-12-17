# Persist a conversation

## SQLite in one Node.js isolate

Copy [sqlite-threads.mjs](../../examples/typescript/sqlite-threads.mjs).
Create the store once and reuse it as `storage.conversations` across your
agents. Its queue lives in one instance. A second instance, worker thread
or process opening the same database bypasses that queue.

```js
import { DatabaseSync } from 'node:sqlite';
import { sqliteThreadStore } from './sqlite-threads.mjs';

const conversations = sqliteThreadStore(new DatabaseSync('threads.db'));
```

The [conformance test](../../sdk/typescript/core/test/sqlite-recipe.test.mjs)
exercises this exact implementation against an isolated in-memory database,
including failure recovery and approval retries.

## Shared storage

The following examples handle persistence. Supply your application's
`withLock` to serialize all writers across instances. Use the entire opaque
key for both storage and locking. Keep ownership from load through model
and tool calls until the final save settles. Always release on failure.
Never retry the callback, which may already have changed a booking.

If you cannot guarantee exclusive access, route turns to one serialized
owner per key. A lease that expires mid-turn lets a stale writer overwrite
a newer snapshot. Enforce idempotency and version checks in the business
service as well.

## PostgreSQL

Use a pool for the statements below. Avoid holding a connection from
that same pool while waiting for the callback to acquire another one.
A pool of one would deadlock.

```sql
CREATE TABLE IF NOT EXISTS agent_threads (
  storage_key TEXT PRIMARY KEY,
  snapshot    TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

```ts
import type { Pool } from 'pg';
import type { ThreadStore } from '@agent-inside/core';

export function postgresThreadStore(pool: Pool, withLock: Required<ThreadStore>['withLock']): ThreadStore {
  return {
    async load(key) {
      const { rows } = await pool.query<{ snapshot: string }>(
        'SELECT snapshot FROM agent_threads WHERE storage_key = $1',
        [key],
      );
      return rows[0]?.snapshot;
    },
    async save(key, snapshot) {
      await pool.query(
        `INSERT INTO agent_threads (storage_key, snapshot, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (storage_key)
         DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = NOW()`,
        [key, snapshot],
      );
    },
    withLock,
  };
}
```

## Cloudflare D1

Run the turn inside the owner responsible for serializing the key, for
example a Durable Object with a per-key queue. An isolate-local queue in
each front-end Worker cannot coordinate the others.

```sql
CREATE TABLE IF NOT EXISTS agent_threads (
  storage_key TEXT PRIMARY KEY,
  snapshot    TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
```

```ts
import type { ThreadStore } from '@agent-inside/core';

export function d1ThreadStore(db: D1Database, withLock: Required<ThreadStore>['withLock']): ThreadStore {
  return {
    async load(key) {
      const row = await db
        .prepare('SELECT snapshot FROM agent_threads WHERE storage_key = ?1')
        .bind(key)
        .first<{ snapshot: string }>();
      return row?.snapshot;
    },
    async save(key, snapshot) {
      await db
        .prepare(
          `INSERT INTO agent_threads (storage_key, snapshot, updated_at)
           VALUES (?1, ?2, ?3)
           ON CONFLICT(storage_key) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at`,
        )
        .bind(key, snapshot, Date.now())
        .run();
    },
    withLock,
  };
}
```

## Redis

Use a separate namespace for snapshots. Keep records at least as long as
pending decisions and recovery receipts can be needed. An expiring Redis
key by itself cannot provide the lock contract.

```ts
import type { Redis } from 'ioredis';
import type { ThreadStore } from '@agent-inside/core';

export function redisThreadStore(redis: Redis, withLock: Required<ThreadStore>['withLock']): ThreadStore {
  return {
    async load(key) {
      return (await redis.get('agent:thread:' + key)) ?? undefined;
    },
    async save(key, snapshot) {
      await redis.set('agent:thread:' + key, snapshot);
    },
    withLock,
  };
}
```

Run [store conformance checks](conversations.md#persist-a-conversation)
on a disposable database. Separately start two independent clients for
the same key and verify that the second loads the first client's committed
snapshot. Repeat with the first client failing during a turn.
