# Store recipes

Agent Inside does not ship official adapter packages for every database. Instead,
`ThreadStore` is a three-method contract (`load`, `save`, and optional `withLock`)
verified by `testThreadStore()` and `testBudgetStore()` from
[`@agent-inside/core/testing`](conversations.md#persist-a-conversation).

Copy the recipe that matches your stack, adapt table or key names to your app,
and run the conformance suite against an isolated test instance.

## Rules every store must obey

1. **Key by the entire opaque `key` string.** Never parse or strip the scope prefix; a thread ID alone never authorizes access.
2. **Hold `withLock` for the full callback.** Keep exclusivity across `load`, model calls, tool calls, and `save`, and always release in `finally`.
3. **Never retry the `work` callback.** A retry can replay a side-effecting tool call that already succeeded.

## PostgreSQL (`pg`)

Uses a dedicated client connection per locked turn with a session-level advisory
lock (`pg_advisory_lock`) keyed by a 64-bit hash of the opaque key:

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

export function postgresThreadStore(pool: Pool): ThreadStore {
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
    async withLock(key, work) {
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
        return await work();
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]).catch(() => {});
        client.release();
      }
    },
  };
}
```

## SQLite (`node:sqlite` / `better-sqlite3`)

For single-process Node apps (CLI, desktop, single-container), serialize turns
per opaque key in-process and persist snapshots with `ON CONFLICT DO UPDATE`.
If multiple processes share the same SQLite file, coordinate `withLock` through
an external lock or a single writer service.

```ts
import type { DatabaseSync } from 'node:sqlite';
import type { ThreadStore } from '@agent-inside/core';

export function sqliteThreadStore(db: DatabaseSync): ThreadStore {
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
  const queues = new Map<string, Promise<unknown>>();

  return {
    async load(key) {
      const row = selectStmt.get(key) as { snapshot: string } | undefined;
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
```

## Cloudflare D1 (with Durable Object or lease lock)

D1 persists snapshots across Workers. Because Workers isolates run concurrently,
delegate `withLock` to a keyed Durable Object (or an exclusive lease service) so
two requests for the same thread never overlap:

```sql
CREATE TABLE IF NOT EXISTS agent_threads (
  storage_key TEXT PRIMARY KEY,
  snapshot    TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
```

```ts
import type { ThreadStore } from '@agent-inside/core';

type Locker = <T>(key: string, work: () => Promise<T>) => Promise<T>;

export function d1ThreadStore(db: D1Database, withLock?: Locker): ThreadStore {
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
    ...(withLock && { withLock }),
  };
}
```

## Redis (`ioredis`)

Stores snapshots with an optional TTL and acquires a token-checked `NX PX` lease
with renewal while `work()` runs. Waiters poll briefly until the lock frees or
times out; `work()` is still invoked at most once.

```ts
import type Redis from 'ioredis';
import type { ThreadStore } from '@agent-inside/core';

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

export function redisThreadStore(
  redis: Redis,
  { prefix = 'agent:thread:', ttlSeconds = 60 * 60 * 24 * 7, leaseMs = 30_000 } = {},
): ThreadStore {
  return {
    async load(key) {
      const value = await redis.get(prefix + key);
      return value ?? undefined;
    },
    async save(key, snapshot) {
      await redis.set(prefix + key, snapshot, 'EX', ttlSeconds);
    },
    async withLock(key, work) {
      const lockKey = `${prefix}lock:${key}`;
      const token = crypto.randomUUID();
      const deadline = Date.now() + leaseMs;
      while (true) {
        const ok = await redis.set(lockKey, token, 'PX', leaseMs, 'NX');
        if (ok === 'OK') break;
        if (Date.now() >= deadline) throw new Error('Timed out waiting for thread lock');
        await new Promise((r) => setTimeout(r, 25));
      }
      const timer = setInterval(() => {
        void redis.eval(RENEW_LUA, 1, lockKey, token, String(leaseMs)).catch(() => {});
      }, Math.floor(leaseMs / 3));
      try {
        return await work();
      } finally {
        clearInterval(timer);
        await redis.eval(RELEASE_LUA, 1, lockKey, token).catch(() => {});
      }
    },
  };
}
```

## Verify your store

Run the conformance helpers from `@agent-inside/core/testing` against an
isolated test instance before shipping:

```ts
import { testThreadStore, testBudgetStore } from '@agent-inside/core/testing';

await testThreadStore(() => createMyThreadStore(), { requireLock: true });
await testBudgetStore(() => createMyBudgetStore());
```
