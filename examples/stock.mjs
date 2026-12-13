import { createModelAssistant } from '@agent-inside/core/experimental/agent';
import { tool } from 'ai';
import { z } from 'zod';

export function stockAssistant(model, onUsage) {
  return createModelAssistant({
    model,
    onUsage,
    contextBytes: 8192,
    tools: {
      stock: {
        tool: tool({
          description: 'Read current bottle count by SKU',
          inputSchema: z.strictObject({ sku: z.string() }),
          execute: async ({ sku }) => ({ sku, count: sku === 'red' ? 12 : 0, internalId: 42 }),
        }),
        retain: ({ sku, count }) => ({ sku, count }),
        references: ({ internalId }) => internalId,
      },
    },
  });
}
