import { tool, ToolKind } from '@agent-inside/core/tools';
import { z } from 'zod';

// Replace the fixture with a read scoped to the authenticated user.
const stock = new Map([
  ['red', 12],
  ['blue', 8],
]);

export const tools = {
  stock: tool({
    kind: ToolKind.Read,
    description: 'Read the current bottle count for a SKU',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: ({ sku }) => ({
      sku,
      count: stock.get(sku) ?? 0,
      date: new Date().toISOString().slice(0, 10),
    }),
  }),
};
