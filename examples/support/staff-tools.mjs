import { definePermissions, ToolKind } from '@agent-inside/core/tools';
import { lookup } from './inventory.mjs';

export const Permission = { Read: 'inventory.read', Issue: 'tokens.issue' };
export const permissions = definePermissions(Permission);
export const tools = {
  stock: permissions.tool({ ...lookup, permissions: [Permission.Read] }),
  shortage: permissions.tool({
    kind: ToolKind.Read,
    permissions: [Permission.Read],
    description: 'How many more bottles are needed to reach 20?',
    inputSchema: lookup.inputSchema,
    async execute({ sku }, { context }) {
      const count = await context.inventory.count(sku);
      return { sku, missing: Math.max(0, 20 - count) };
    },
  }),
};
