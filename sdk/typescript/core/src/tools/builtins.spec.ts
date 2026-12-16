import { expect, expectTypeOf, it } from 'vitest';
import { currentSelection, previousRead } from './builtins.js';
import { prepareReads } from '../request/policies.js';
import { formatReply } from './rendering.js';
import { bindTools } from './registry.js';

it('only exposes the current display name from the calling request', async () => {
  const [read] = bindTools({ selected: currentSelection((ctx: { name: string | null }) => ctx.name) });
  const context = { name: 'East', secret: 'private' };
  expect(await read!.execute({}, { context })).toEqual({ name: 'East' });
  expect(await read!.execute({}, { context: { name: null } })).toEqual({ name: null });
  expect(await read!.execute({ name: 'Other' }, { context })).toBeUndefined();
});
it('projects only the exact turn from the current history', async () => {
  const context = {
    rows: new Map([
      [0, { count: 1, secret: 'private' }],
      [3, { count: 2, secret: 'private' }],
    ]),
  };
  const [read] = bindTools({
    recall: previousRead({
      description: 'Explain a past count',
      history: (ctx: typeof context) => ctx.rows,
      project: (row) => row?.count ?? 'Unavailable',
    }),
  });
  const run = (readTurn: number | null) => read!.execute({ readTurn }, { context });
  expect(await run(0)).toBe(1);
  expect(await run(3)).toBe(2);
  expect(await run(null)).toBe('Unavailable');
  expect(await run(2)).toBe('Unavailable');
  expect(await run(-1)).toBeUndefined();
  expect(await read!.execute({ readTurn: 3 }, { context: { rows: new Map() } })).toBe('Unavailable');
});

it('formats the resolved value of an asynchronous projection', async () => {
  const context = { rows: new Map([[0, 12]]) };
  const recall = previousRead({
    description: 'Recall count',
    history: (ctx: typeof context) => ctx.rows,
    project: async (row) => ({ count: row ?? 0 }),
  });
  const reply = (message: string) => ({ message });
  const formatted = formatReply(recall, (value) => {
    expectTypeOf(value).toEqualTypeOf<{ count: number }>();
    return reply(String(value.count));
  });
  const [read] = await prepareReads({ tools: { recall: formatted }, reply })(context);
  expect(await read!.execute({ name: 'recall', args: { readTurn: 0 } }, {})).toEqual(reply('12'));
});
