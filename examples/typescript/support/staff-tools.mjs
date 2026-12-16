import { createToolCatalog, tool, definePermissions, ToolKind } from '@agent-inside/core/tools';
import { lookup } from './inventory.mjs';

export const Permission = { Read: 'inventory.read', Issue: 'tokens.issue' };
export const permissions = definePermissions(Permission);
export const tools = createToolCatalog({
  stock: { tool: tool(lookup), permissions: [Permission.Read] },
  shortage: {
    permissions: [Permission.Read],
    tool: tool({
      kind: ToolKind.Read,
      description: 'How many more bottles are needed to reach 20?',
      inputSchema: lookup.inputSchema,
      async execute({ sku }, { context }) {
        const count = await context.inventory.count(sku);
        return { sku, missing: Math.max(0, 20 - count) };
      },
    }),
  },
});
