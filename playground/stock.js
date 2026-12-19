import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

const inventory = new Map([
  ['red', 12],
  ['blue', 8],
]);

export const tools = {
  stock: tool({
    enabled: true,
    kind: ToolKind.Read,
    description: 'Check wine inventory by SKU',
    inputSchema: z.object({ sku: z.string() }),
    outputSchema: z.object({ count: z.int().min(0) }),
    execute: ({ sku }) => ({ count: inventory.get(sku) ?? 0 }),
  }),
};
