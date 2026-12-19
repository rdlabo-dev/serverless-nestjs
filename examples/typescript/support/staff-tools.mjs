import { z } from 'zod';
import { tool, ToolKind } from '@agent-inside/core';
import { lookup } from './inventory.mjs';

function canRead({ canReadInventory = false } = {}) {
  return canReadInventory;
}
export const tools = {
  stock: tool({ ...lookup, outputSchema: z.object({ sku: z.string(), count: z.number() }), enabled: canRead }),
  shortage: tool({
    enabled: canRead,
    kind: ToolKind.Read,
    description: 'How many more bottles are needed to reach 20?',
    inputSchema: lookup.inputSchema,
    async execute({ sku }, { context }) {
      const count = await context.inventory.count(sku);
      return { sku, missing: Math.max(0, 20 - count) };
    },
  }),
};
