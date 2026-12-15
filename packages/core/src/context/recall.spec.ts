import { expect, it } from 'vitest';
import { recallTurns } from './recall.js';

it('filters roots and orphan replies before ranking, then expands only direct subjects', () => {
  const rows = [
    { id: 'a', text: 'wine', keys: ['red', 'white'] },
    { id: 'b', text: 'different', keys: ['white'] },
    { id: 'c', text: 'wine', keys: ['red'] },
    { id: 'orphan', replyTo: 'a', text: 'wine sale', keys: [] },
    { id: 'excluded', text: 'wine sale', keys: [] },
    { id: 'child', replyTo: 'excluded', text: 'wine sale', keys: [] },
    { id: 'recent', text: 'latest', keys: [] },
  ];
  const seen: string[] = [];
  const result = recallTurns(rows, 'wine sale', {
    activeBudget: 1,
    startsTurn: (row) => !row.replyTo,
    include: (row) => row.id !== 'excluded',
    belongs: (row, root) => row.replyTo === root.id,
    searchable: (row) => {
      seen.push(row.id);
      return row.text;
    },
    subjects: (row) => row.keys,
    project: (row, archived) => (archived ? 'past ' + row.id : row.id),
  });
  expect(seen).toEqual(['a', 'b', 'c']);
  expect(result).toEqual({ archived: ['past a', 'past c'], recent: ['recent'] });
});

it.each([
  ['zh', 'chá', 'chá'],
  ['ko', '쌀', '쌀'],
  ['tr', 'IŞIK', 'ışık'],
  ['fr', 'CAFÉ', 'cafe\u0301'],
  ['th', 'กาแฟ', 'กาแฟ'],
  ['en', 'a', 'a'],
])('recalls words using %s boundaries and casing', (locale, question, expected) => {
  const result = recallTurns([expected, 'cake', 'latest'], question, {
    locale,
    activeBudget: 1,
    startsTurn: () => true,
    searchable: (row) => row,
    project: (row) => row,
  });
  expect(result.archived).toEqual([expected]);
});
