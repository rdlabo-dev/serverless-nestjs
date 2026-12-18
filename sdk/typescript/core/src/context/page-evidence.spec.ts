import { expect, it } from 'vitest';
import { prepareDialogue } from '../conversation/store.js';

it('does not bring superseded pages back on the next turn or erase other queries', () => {
  const old = {
    name: 'stock',
    args: { type: 'red', cursor: null },
    result: { text: 'STALE', nextCursor: 'a', restarted: false },
  };
  const other = { ...old, args: { type: 'white' }, result: { ...old.result, text: 'OTHER' } };
  const fresh = {
    ...old,
    args: { cursor: 'a', type: 'red' },
    result: { text: 'FRESH', nextCursor: null, restarted: true },
  };
  const journal = [old, other, fresh];
  const saved = prepareDialogue(undefined, 'stock', 6).next('ok', undefined, journal);
  const next = JSON.stringify(prepareDialogue(saved, 'again', 6));
  expect(next).not.toContain('STALE');
  expect(next).toContain('FRESH');
  expect(next).toContain('OTHER');
  expect(journal).toHaveLength(3);
});
