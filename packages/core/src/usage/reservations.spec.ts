import { expect, it, vi } from 'vitest';
import { createReservationStore, type TokenHold } from './reservations.js';

it('releases at expiry even on denial and only charges a late receipt once', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const row = { tokens: 9, reservations: [] as TokenHold[] };
  const pending = new Set<string>();
  const store = createReservationStore<string>({
    holdTtlMs: 10,
    update: async (_, __, change) => change(row, {
      async save(holds) { for (const hold of holds) pending.add(hold.id); },
      async take(id) { return pending.delete(id); },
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
