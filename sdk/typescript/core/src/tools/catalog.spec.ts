import { ToolKind } from './define.js';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { bindTools } from './binding.js';
import { tool, type PortableRead } from './registry.js';
const context = { shop: 'east', allowed: true };
const inputSchema = z.strictObject({});
const base = { kind: ToolKind.Read as const, description: 'stock', inputSchema };
it('types stream consumers against the last yield and validates it before formatting', async () => {
  async function* execute(): AsyncGenerator<number> {
    yield 1;
    yield 12;
  }
  const read = tool({ ...base, execute });
  expectTypeOf(read).toMatchTypeOf<PortableRead<object, number | undefined>>();
  // @ts-expect-error The schema must accept the yielded value.
  tool({ ...base, execute, outputSchema: z.string() });
  const checked = tool({
    ...base,
    execute: async () => execute(),
    outputSchema: z.number().transform(String),
  });
  expectTypeOf(checked).toMatchTypeOf<PortableRead<object, string>>();
  const [operation] = bindTools({ checked });
  expect(await operation!.execute({}, { context })).toBe('12');
  tool({
    ...base,
    kind: ToolKind.Action,
    approval: 'not_required',
    execute,
    reply(value) {
      expectTypeOf(value).toEqualTypeOf<number | undefined>();
      return String(value);
    },
    toModelOutput(value) {
      expectTypeOf(value).toEqualTypeOf<number | undefined>();
      return { count: value ?? 0 };
    },
  });
});

it('accepts only an empty argument object when a schema is omitted', async () => {
  const execute = vi.fn(() => ['group']);
  const groups = tool({ kind: ToolKind.Read, description: 'List groups', execute });
  const [read] = bindTools({ groups });
  expect(read!.parameters).toMatchObject({ type: 'object', properties: {}, additionalProperties: false });
  await expect(read!.execute({ groupId: 'other' }, { context })).resolves.toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
  expect(await read!.execute({}, { context })).toEqual(['group']);
});
