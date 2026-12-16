import { z } from 'zod';
import { tool } from '@agent-inside/core';
import { createStructuredAgent } from '@agent-inside/core/structured';
import type { JevDecision, StructuredTransport } from '@agent-inside/core/experimental/structured';

export function stockAssistant(
  models: Record<'routine' | 'reasoning' | 'advanced', string>,
  jev: JevDecision,
  transport: StructuredTransport,
  readStock: (sku: string) => Promise<number>,
) {
  const lookup = tool({
    kind: 'read',
    description: 'Look up stock by SKU.',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
  });

  return createStructuredAgent({
    models,
    provider: { jev, transport },
    tools: { lookup },
    instructions: 'Check inventory using the requested SKU. Report the exact count.',
    unavailable: () => ({ message: 'Inventory is offline.' }),
    exhausted: () => ({ message: 'Which SKU should I check?' }),
  });
}
