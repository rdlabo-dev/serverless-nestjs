import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryBudgetStore, memoryThreadStore } from '@agent-inside/core';
import { testBudgetStore, testThreadStore } from '@agent-inside/core/testing';

function lockedMemoryThreadStore() {
  const base = memoryThreadStore();
  const tails = new Map();
  return {
    load: key => base.load(key),
    save: (key, snapshot) => base.save(key, snapshot),
    async withLock(key, work) {
      const prev = tails.get(key) ?? Promise.resolve();
      let release;
      const next = new Promise(resolve => {
        release = resolve;
      });
      const tail = prev.then(() => next);
      tails.set(key, tail);
      await prev;
      try {
        return await work();
      } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}

test('testThreadStore passes for memoryThreadStore and a locked ThreadStore', async () => {
  await testThreadStore(() => memoryThreadStore());
  await testThreadStore(() => lockedMemoryThreadStore(), { requireLock: true });
});

test('testThreadStore rejects missing withLock when requireLock is true', async () => {
  await assert.rejects(() => testThreadStore(() => memoryThreadStore(), { requireLock: true }), /withLock is required/);
});

test('testThreadStore catches non-exclusive locks and replayed callbacks', async () => {
  const base = memoryThreadStore();
  const overlapping = {
    load: key => base.load(key),
    save: (key, snapshot) => base.save(key, snapshot),
    withLock: (_key, work) => work(),
  };
  await assert.rejects(() => testThreadStore(overlapping), /serialize concurrent callers/);

  const locked = lockedMemoryThreadStore();
  const replaying = {
    load: key => locked.load(key),
    save: (key, snapshot) => locked.save(key, snapshot),
    async withLock(key, work) {
      return locked.withLock(key, async () => {
        try {
          return await work();
        } catch {
          return await work();
        }
      });
    },
  };
  await assert.rejects(() => testThreadStore(replaying), /never replay/);
});

test('testBudgetStore passes for memoryBudgetStore and catches lost concurrent updates', async () => {
  await testBudgetStore(() => memoryBudgetStore());

  const rows = new Map();
  const racy = {
    async update(key, change) {
      const current = structuredClone(rows.get(key) ?? { tokens: 0, usd: '0', unpriced: 0, holds: {} });
      await new Promise(resolve => setTimeout(resolve, 1));
      const result = change(current);
      rows.set(key, current);
      return result;
    },
  };
  await assert.rejects(() => testBudgetStore(racy), /lost increments/);
});

test('testThreadStore rejects stores that key by thread ID alone', async () => {
  const base = memoryThreadStore();
  await assert.rejects(
    testThreadStore({
      load: key => base.load(JSON.parse(key).at(-1)),
      save: (key, snapshot) => base.save(JSON.parse(key).at(-1), snapshot),
    }),
    /saving key B/,
  );
});

test('testThreadStore rejects locks that drop a waiting caller', async () => {
  let busy = false;
  await assert.rejects(
    testThreadStore({
      ...memoryThreadStore(),
      async withLock(_key, work) {
        if (busy) return;
        busy = true;
        try {
          return await work();
        } finally {
          busy = false;
        }
      },
    }),
    /exactly once/,
  );
});
