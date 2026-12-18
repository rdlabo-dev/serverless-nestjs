import { expect, test } from 'vitest';
import * as core from '../index.js';
import { bindTools, previewOf } from '../tools.js';
import { tool, ToolKind } from '../index.js';

test('tool maps need no string permissions or separate registration', () => {
  expect('createToolCatalog' in core).toBe(false);
  const read = { kind: ToolKind.Read, description: 'Read', execute: () => 1 } as const;
  // @ts-expect-error OAuth scopes do not belong on tool definitions.
  expect(() => tool({ ...read, ...{ scopes: ['obsolete'] } })).toThrow();
  expect(bindTools({ read: tool(read) })[0]).not.toHaveProperty('scopes');
});
test('preview and write can be named and enabled independently', async () => {
  const action = tool({
    kind: ToolKind.Action,
    description: 'Book',
    enabled: false,
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Book', changes: { guests: { after: 2 } } }),
    execute() {
      throw Error('unexpected');
    },
  });
  const [quote, write] = bindTools({ quote: previewOf(action, true), book: action });
  expect(quote.enabled({})).toBe(true);
  expect(write.enabled({})).toBe(false);
  expect(await quote.execute({}, { context: {} })).toEqual({ summary: 'Book', changes: { guests: { after: 2 } } });
  expect(quote.describe?.(new Set(['quote']))).not.toContain('book directly');
});
