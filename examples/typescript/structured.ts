import { z } from 'zod';
import { ToolKind, createAgent, tool } from '@agent-inside/core';
import type { DecisionProvider, StructuredTransport } from '@agent-inside/core/provider';

export function stockAssistant(
  models: Record<'routine' | 'reasoning' | 'advanced', string>,
  jev: DecisionProvider,
  transport: StructuredTransport,
  readStock: (sku: string) => Promise<number>,
) {
  const lookup = tool({
    kind: ToolKind.Read,
    description: 'Look up stock by SKU and report the exact count.',
    inputSchema: z.strictObject({ sku: z.string() }),
    outputSchema: z.object({ sku: z.string(), count: z.number().int() }),
    execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
  });

  return createAgent({ model: { models, jev, transport }, tools: { lookup } });
}
