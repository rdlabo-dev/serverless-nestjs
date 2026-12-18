import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

const inventory = new Map([
  ['red', 12],
  ['blue', 8],
]);
function canRead({ canReadInventory = false } = {}) {
  return canReadInventory;
}
const inputSchema = z.strictObject({ sku: z.string() });

// Simulated staff session, local data only.
export const auth = {
  session(user = 'alice') {
    return {
      scope: ['shop', user],
      async authorize() {
        return user === 'alice'
          ? { context: { canReadInventory: true }, accessVersion: '1', credentialVersion: '1' }
          : null;
      },
    };
  },
};

export const tools = {
  stock: tool({
    enabled: canRead,
    kind: ToolKind.Read,
    description: 'Read the current bottle count for a SKU',
    inputSchema,
    outputSchema: z.object({ sku: z.string(), count: z.int() }),
    execute: ({ sku }) => ({ sku, count: inventory.get(sku) ?? 0 }),
  }),
  shortage: tool({
    enabled: canRead,
    kind: ToolKind.Read,
    description: 'How many more bottles are needed to reach 20?',
    inputSchema,
    outputSchema: z.object({ sku: z.string(), missing: z.int() }),
    execute: ({ sku }) => ({ sku, missing: Math.max(0, 20 - (inventory.get(sku) ?? 0)) }),
  }),
};
