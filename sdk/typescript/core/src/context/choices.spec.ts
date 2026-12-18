import { expect, it } from 'vitest';
import { matchChoices, resolveChoices } from './choices.js';
import { taggedDialogue } from './format.js';

const groups = [
  { id: 'a', values: [{ id: 10 }, { id: 20 }] },
  { id: 'b', values: [{ id: 30 }] },
];
function offer(group: (typeof groups)[number]) {
  return { key: group.id, items: group.values };
}

it('preserves the original records, selection order and remaining offers', () => {
  const result = resolveChoices(groups, [{ key: 'a', numbers: [2, 1, 2] }], offer);
  expect(result).toEqual({
    resolved: [{ group: groups[0], items: [{ id: 20 }, { id: 10 }] }],
    pending: [groups[1]],
  });
  expect(result?.resolved[0]?.items[0]).toBe(groups[0]?.values[1]);
  expect(groups[0]?.values[0]?.id).toBe(10);
});

it('rejects ambiguous, repeated and invalid selections atomically', () => {
  const first = { key: 'a', numbers: [1] };
  const sparse = [{ id: 'a', values: new Array<{ id: number }>(2) }];
  expect(resolveChoices(sparse, [first], offer)).toBeUndefined();
  expect(resolveChoices([...groups, ...groups], [first], offer)).toBeUndefined();
  expect(resolveChoices(groups, [first, first], offer)).toBeUndefined();
  expect(resolveChoices(groups, [{ key: 'missing', numbers: [1] }], offer)).toBeUndefined();
  for (const numbers of [[], [0], [-1], [2], [1.5], [NaN], [Infinity]]) {
    expect(resolveChoices(groups, [first, { key: 'b', numbers }], offer)).toBeUndefined();
  }
});

it('never substitutes the latest reply for a missing explicit turn', () => {
  const format = taggedDialogue({ user: 'U ', assistant: 'A ', events: ['UI '] });
  const history = format.inspect({
    messages: ['U first', 'A list', 'U next', 'A answer', 'UI click', 'U again'],
    observations: [
      { turn: 1, id: 'list' },
      { turn: 3, id: 'answer' },
      { turn: 4, id: 'ignored' },
    ],
  });
  expect(history.replyAt(null)).toEqual({ id: 'answer' });
  expect(history.replyAt(1)).toEqual({ id: 'list' });
  expect(history.replyAt(4)).toBeUndefined();
  expect(history.replyAt(99)).toBeUndefined();
});

it('matches complete labels independently per list and rejects ambiguous or partial matches', () => {
  const items = (key: string) => (key === 'a' ? ['Red', 'Red Large'] : ['Red Large', 'Red']);
  expect(matchChoices(['a', 'b'], ['Red Large'], items)).toEqual([
    { key: 'a', numbers: [2] },
    { key: 'b', numbers: [1] },
  ]);
  expect(matchChoices(['a', 'b'], ['Red'], key => (key === 'a' ? items(key) : []))).toBeUndefined();
  expect(matchChoices(['a'], ['Red'], () => ['Red', 'Red'])).toBeUndefined();
  expect(matchChoices(['a'], ['Large'], items)).toBeUndefined();
});
