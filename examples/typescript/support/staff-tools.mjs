import { z } from 'zod';
import { createToolCatalog, tool, ToolKind } from '@agent-inside/core';
import { lookup } from './inventory.mjs';

export const Scope = { Read: 'inventory.read', Issue: 'tokens.issue' };

function canRead({ canReadInventory = false } = {}) {
  return canReadInventory;
}
export const tools = createToolCatalog({
  stock: {
    tool: tool({ ...lookup, outputSchema: z.object({ sku: z.string(), count: z.number() }), enabled: canRead }),
    scopes: [Scope.Read],
  },
  shortage: {
    scopes: [Scope.Read],
    tool: tool({
      enabled: canRead,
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
