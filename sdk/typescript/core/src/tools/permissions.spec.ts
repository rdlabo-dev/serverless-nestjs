import { ToolKind } from './define.js';
import { expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { createToolCatalog, type ToolRegistration } from './permissions.js';
import { agentPermissions, definePermissions } from './access.js';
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

test('registration requires an unprotected tool and at least one permission', () => {
  // @ts-expect-error Every catalog entry needs a grant.
  expect(() => createToolCatalog({ stock: { tool: stock } })).toThrow(/permissions/);
  // @ts-expect-error Only nonempty permission tuples are valid.
  expect(() => createToolCatalog({ stock: { tool: stock, permissions: [] } })).toThrow(/permissions/);
  // @ts-expect-error Raw handlers cannot bypass tool registration.
  expect(() => createToolCatalog({ stock: { tool: {}, permissions: ['read'] } })).toThrow();
  const catalog = createToolCatalog({ stock: { tool: stock, permissions: ['read', 'cost'] } });
  // @ts-expect-error Wrapping an existing registration cannot weaken its policy.
  expect(() => createToolCatalog({ stock: { tool: catalog.stock, permissions: ['read'] } })).toThrow();
  expect(() => createToolCatalog({ stock: { tool: { ...stock }, permissions: ['read'] } })).toThrow();
});

test('registration preserves the read and snapshots all required grants', async () => {
  const names: [string, string] = ['read', 'cost'];
  const tools = createToolCatalog({ stock: { tool: stock, permissions: names } });
  expectTypeOf(tools.stock).toEqualTypeOf<PortableRead<Inventory, number, true, typeof inputSchema>>();
  names.pop();
  const auth = definePermissions({ Read: 'read', Cost: 'cost' });
  expect(auth).not.toHaveProperty('tool');
  expect(() => bindTools(tools, { auth: definePermissions({ Read: 'read' }) })).toThrow(/Unknown permission/);
  const visible = agentPermissions(tools, auth);
  const [operation] = bindTools(tools, { auth });
  const context = { stock: 3 };
  expect(visible(['read'])).toEqual([]);
  await expect(operation!.execute({}, { context, permissions: ['read'] })).rejects.toThrow(/permission/);
  expect(visible(['read', 'cost'])).toEqual(['stock']);
  expect(await operation!.execute({}, { context, permissions: ['read', 'cost'] })).toBe(3);
  expect(await bindTools({ stock })[0]!.execute({}, { context })).toBe(3);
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
  const policy = { permissions: ['write'], preview: { permissions: ['view'] } } as const;
  const reserve = {
    tool: action,
    permissions: policy.permissions,
    preview: policy.preview,
  } satisfies ToolRegistration;
  const catalog = createToolCatalog({ reserve, private: { tool: action, permissions: ['admin'] } });
  expectTypeOf<keyof typeof catalog>().toEqualTypeOf<'reserve' | 'private' | 'preview_reserve'>();
  expectTypeOf(catalog.preview_reserve).toEqualTypeOf<
    PortableRead<Inventory, Omit<import('./preview.js').ToolPreview, 'revision'>, true>
  >();
  const aliases = { reserve: catalog.preview_reserve, preview_reserve: catalog.preview_reserve };
  expect(bindTools(aliases).every(t => !t.describe)).toBe(true);
  // @ts-expect-error Only actions can publish a forecast.
  expect(() => createToolCatalog({ stock: { ...policy, tool: stock } })).toThrow();
  expect(() =>
    // @ts-expect-error A scope without a scoped catalog would be ignored.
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
