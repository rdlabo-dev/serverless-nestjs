import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
import type { DecisionProvider, StructuredTransport } from '@agent-inside/core/provider';

export function stockAssistant(
  models: Record<'routine' | 'reasoning' | 'advanced', string>,
  jev: DecisionProvider,
  transport: StructuredTransport,
  readStock: (sku: string) => Promise<number>,
) {
  const lookup = tool({
    kind: 'read',
    description: 'Look up stock by SKU.',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
  });

  return createAgent({
    models,
    model: { jev, transport },
    tools: { lookup },
    instructions: 'Check inventory using the requested SKU. Report the exact count.',
    replies: {
      unavailable: () => ({ message: 'Inventory is offline.' }),
      exhausted: () => ({ message: 'Which SKU should I check?' }),
    },
  });
}
