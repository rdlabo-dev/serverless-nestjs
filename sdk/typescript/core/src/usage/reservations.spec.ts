import { expect, it, vi } from 'vitest';
import { createReservationStore, type TokenHold } from './reservations.js';

it('releases at expiry even on denial and only charges a late receipt once', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const row = { tokens: 9, reservations: [] as TokenHold[] };
  const pending = new Set<string>();
  const store = createReservationStore<string>({
    holdTtlMs: 10,
    update: async (_, __, change) =>
      change(row, {
        async save(holds) {
          for (const hold of holds) pending.add(hold.id);
        },
        async take(id) {
          return pending.delete(id);
        },
      }),
  });
  try {
    const reserve = () => store.reserve('shop', 'jan', 100, 10);
    const hold = await reserve();
    if (hold.status !== 'reserved') throw Error('Expected a grant');
    now.mockReturnValue(9);
    expect(await reserve()).toEqual({ status: 'busy' });
    now.mockReturnValue(10);
    expect(await store.reserve('shop', 'jan', 1, 10, 'background')).toEqual({ status: 'busy' });
    expect(row.reservations).toEqual([]);
    expect(pending.has(hold.id)).toBe(true);
    row.reservations.push({ id: 'old', tokens: 100, expiresAt: 1 });
    expect((await reserve()).status).toBe('reserved');
    expect(row.reservations[0].id).toBe('old');
    expect(await store.settle('shop', 'jan', 'old', 0)).toEqual({ usedTokens: 9 });
    expect(() => store.settle('shop', 'jan', hold.id, NaN)).toThrow(RangeError);
    expect(await store.settle('shop', 'jan', hold.id, 3)).toEqual({ usedTokens: 12 });
    expect(await store.settle('shop', 'jan', hold.id, 3)).toBeUndefined();
    expect(await reserve()).toEqual({ status: 'limit' });
  } finally {
    now.mockRestore();
  }
});

it('needs only the account row to release capacity and settle once across restarts', async () => {
  const row = { tokens: 0, reservations: [] as TokenHold[] };
  function open() {
    return createReservationStore<string>({
      update: async (_, __, change) => change(row),
    });
  }
  const grant = await open().reserve('shop', 'jan', 10, 10);
  if (grant.status !== 'reserved') throw Error('Expected a grant');
  expect(grant).not.toHaveProperty('outcomes');
  row.reservations[0].expiresAt = 0;
  expect(await open().reserve('shop', 'jan', 10, 10)).toMatchObject({ status: 'reserved' });
  expect(await open().settle('shop', 'jan', grant.id, 7)).toEqual({ usedTokens: 7 });
  expect(await open().settle('shop', 'jan', grant.id, 7)).toBeUndefined();
  expect(row.reservations).toHaveLength(1);
});

it('merges routing samples once when the account opts in', async () => {
  const row = { tokens: 0, reservations: [] as TokenHold[], outcomes: null };
  const store = createReservationStore<string>({ update: async (_, __, change) => change(row) });
  const reserve = () => store.reserve('shop', 'jan', 1, 100);
  const delta = { small: { attempts: 1, accepted: 1, tokens: 8, cost: null } };
  for (const grant of [await reserve(), await reserve()]) {
    if (grant.status !== 'reserved') throw Error('Expected a grant');
    expect(grant.outcomes).toEqual({});
    await store.settle('shop', 'jan', grant.id, 8, delta);
    await store.settle('shop', 'jan', grant.id, 8, delta);
  }
  expect(await reserve()).toMatchObject({
    outcomes: { small: { attempts: 2, accepted: 2, tokens: 16, cost: null } },
  });
});
