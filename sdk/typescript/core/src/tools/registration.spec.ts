import { ToolKind } from './define.js';
import { expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { createToolCatalog, type ToolRegistration } from './registration.js';

import { bindTools } from './binding.js';
import { tool, type PortableRead } from './registry.js';
import type { ToolContext } from '../types/tool.js';

type Inventory = { stock: number };
const inputSchema = z.object({});
const stock = tool({
  kind: ToolKind.Read,
  inputSchema,
  description: 'Stock',
  execute(_, { context }: ToolContext<Inventory>) {
    return context.stock;
  },
});

test('registration rejects obsolete and empty policies', () => {
  expect(() => createToolCatalog({ stock: { tool: stock, ...{ permissions: ['read'] } } })).toThrow();
  expect(() => createToolCatalog({ stock: { tool: stock, scopes: [] } })).toThrow();
});
test('scope metadata is snapshotted independently of application access', () => {
  const scopes = ['read'];
  const tools = createToolCatalog({ stock: { tool: stock, scopes } });
  scopes.pop();
  expect(bindTools(tools)[0]!.scopes).toEqual(['read']);
});
test('only explicitly published action previews add a typed read', () => {
  const action = tool({
    kind: ToolKind.Action,
    approval: 'required',
    description: 'Reserve',
    inputSchema,
    preview: (_, { context }: ToolContext<Inventory>) => ({
      revision: '1',
      summary: 'Reserve',
      changes: { stock: { before: context.stock } },
    }),
    execute() {},
  });
  const policy = { preview: { enabled: true } } as const;
  const conditional = createToolCatalog({ reserve: { tool: action, preview: { enabled: ctx => ctx.stock > 0 } } });
  expectTypeOf(conditional.preview_reserve).toEqualTypeOf<
    PortableRead<Inventory, Omit<import('./preview.js').ToolPreview, 'revision'>>
  >();
  // @ts-expect-error The preview receives the action context.
  createToolCatalog({ reserve: { tool: action, preview: { enabled: (ctx: { other: boolean }) => ctx.other } } });
  const reserve = {
    tool: action,

    preview: policy.preview,
  } satisfies ToolRegistration;
  const catalog = createToolCatalog({ reserve, private: { tool: action } });
  expectTypeOf<keyof typeof catalog>().toEqualTypeOf<'reserve' | 'private' | 'preview_reserve'>();
  expectTypeOf(catalog.preview_reserve).toEqualTypeOf<
    PortableRead<Inventory, Omit<import('./preview.js').ToolPreview, 'revision'>>
  >();
  const aliases = { reserve: catalog.preview_reserve, preview_reserve: catalog.preview_reserve };
  expect(bindTools(aliases).every(t => !t.describe)).toBe(true);
  // @ts-expect-error Only actions can publish a forecast.
  expect(() => createToolCatalog({ stock: { ...policy, tool: stock } })).toThrow();
  expect(() =>
    createToolCatalog({ reserve: { tool: action, ...policy, preview: { ...policy.preview, scopes: [] } } }),
  ).toThrow();
  const immediate = tool({
    kind: ToolKind.Action,
    approval: 'not_required',
    description: 'Write',
    inputSchema,
    execute() {},
  });
  expect(() => createToolCatalog({ write: { ...policy, tool: immediate } })).toThrow(/preview/);
});
