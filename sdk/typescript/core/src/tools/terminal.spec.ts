import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineTerminalTool } from './terminal.js';

const schema = z.object({ q: z.string(), limit: z.number().int().optional() });

it('defineTerminalTool emits a provider-neutral spec and executes validated input only', async () => {
  const run = vi.fn((args: z.output<typeof schema>) => `found:${args.q}`);
  const def = defineTerminalTool('lookup', 'Read records', schema, run);

  expect(def.name).toBe('lookup');
  expect(def.description).toBe('Read records');
  expect(def.parameters).toMatchObject({ type: 'object', properties: { q: { type: 'string' } } });
  expect(def.strict).toBe(false);
  expect(defineTerminalTool('explicit', 'Explicit strictness', schema, run, true).strict).toBe(true);

  expect(await def.execute!({ name: 'lookup', args: { q: 'a' } }, undefined)).toBe('found:a');
  expect(run).toHaveBeenCalledWith({ q: 'a' }, undefined);
  // Validation failure rejects the call for a retry instead of executing.
  expect(await def.execute!({ name: 'lookup', args: { q: 1 } }, undefined)).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
});

it('defineTerminalTool without a handler is a declaration only', () => {
  const declaration = defineTerminalTool('noop', 'Declared only', schema, undefined, false);
  expect(declaration).toMatchObject({ name: 'noop', strict: false });
  expect(declaration.execute).toBeUndefined();
});

it('rejects automatic pagination on a terminal reply', () => {
  const paged = {
    name: 'stock',
    description: 'Stock',
    inputSchema: schema,
    paginate: true,
    execute: () => 1,
  };
  // @ts-expect-error Only portable reads support automatic pagination.
  expect(() => defineTerminalTool(paged)).toThrow(/pagination/);
});
