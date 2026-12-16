import { expect, expectTypeOf, it, vi } from 'vitest';
import { restore } from './conversation.js';
import { renderDialogue } from './dialogue.js';
import { transcriptFormat } from './format.js';
import { DuplicateObservationError, unpackTurns } from './history.js';

const format = transcriptFormat<{ role?: string }>({
  tags: { user: 'Q ', assistant: 'A ', events: ['UI '] },
  maxTextLength: 300,
  metadata: () => ({}),
  facts: (row) => row,
});

it('keeps repeated user text in order without event, reply or observation data', () => {
  const input = {
    messages: ['Q  red ', 'A blue', 'UI click', 'untagged', 'Q  red '],
    observations: [{ turn: 0, origin: { id: 'private', time: 1 } }],
  };
  for (const result of [format.inspect(input), format.read(input)]) {
    expectTypeOf(result.userTexts).toEqualTypeOf<readonly string[]>();
    expect(result.userTexts).toEqual([' red ', 'untagged', ' red ']);
    expect(Object.isFrozen(result.userTexts)).toBe(true);
  }
});

it.each([0, 1, 2, 3])('rejects duplicate observations at index %i before filtering or projection', (turn) => {
  const history = {
    messages: ['Q first', 'A answer', 'UI click', 'Q again'],
    observations: [
      { turn, role: 'first' },
      { turn, role: 'second' },
    ],
  };
  const project = vi.fn(() => undefined);
  for (const run of [
    () => format.inspect(history),
    () => format.read(history),
    () => format.dialogue(history, project),
    () => unpackTurns(history),
    () => renderDialogue(history, project),
    () => restore({ history, recent: [] }),
  ]) {
    expect(run).toThrow(DuplicateObservationError);
  }
  expect(project).not.toHaveBeenCalled();
});
