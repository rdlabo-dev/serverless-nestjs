import { expect, it } from 'vitest';
import { taggedDialogue } from './format.js';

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
