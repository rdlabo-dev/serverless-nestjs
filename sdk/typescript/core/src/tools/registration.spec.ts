import { expect, test } from 'vitest';
import * as core from '../index.js';
import { bindTools } from '../tools.js';
import { tool, ToolKind } from '../index.js';

test('tool maps need no string permissions or separate registration', () => {
  expect('createToolCatalog' in core).toBe(false);
  const read = { kind: ToolKind.Read, description: 'Read', execute: () => 1 } as const;
  // @ts-expect-error OAuth scopes do not belong on tool definitions.
  expect(() => tool({ ...read, ...{ scopes: ['obsolete'] } })).toThrow();
  const unexpected = { ...read, permission: 'ignored' };
  // @ts-expect-error Unknown settings must also fail through variables.
  expect(() => tool(unexpected)).toThrow(/permission/);
  expect(bindTools({ read: tool(read) })[0]).not.toHaveProperty('scopes');
});
test('only omitted approval opts into chat consultation', async () => {
  const options = {
    kind: ToolKind.Action,
    description: 'Book',
    enabled: true,
    preview: () => ({ revision: 'private', summary: 'Book', changes: {} }),
    execute() {
      throw Error('unexpected write');
    },
  } as const;
  const book = tool(options);
  const prefix = 'a'.repeat(56);
  expect(() => core.createAgent({ model: {} as never, tools: { [prefix + 'a']: book, [prefix + 'b']: book } })).toThrow(
    /Duplicate tool/,
  );
  const [action] = bindTools({ book });
  expect(await action.execute({}, { context: {} })).toMatchObject({ status: 'confirmation_required' });
  expect(() => tool({ ...options, approval: undefined } as never)).toThrow(/approval/);
  expect(() => core.createAgent({ model: {} as never, tools: { book, preview_book: book } })).toThrow(/Duplicate tool/);
});
