import { z } from 'zod';
import { createStructuredAssistant } from '@agent-inside/core/experimental/structured';
import { defineTerminalTool } from '@agent-inside/core/structured';
import type { AnswerStep, JevDecision, StructuredTransport } from '@agent-inside/core/experimental/structured';

export function stockAssistant(
  models: Record<'routine' | 'reasoning' | 'advanced', string>,
  jev: JevDecision,
  transport: StructuredTransport,
  readStock: (sku: string) => Promise<number>,
) {
  const stock = defineTerminalTool(
    'lookup',
    'Look up stock by SKU.',
    z.strictObject({ sku: z.string() }),
    async ({ sku }, { answer }: AnswerStep) => {
      const count = await readStock(sku);
      return (await answer('Report the exact count.', { sku, count })) ?? String(count);
    },
  );

  return createStructuredAssistant<string>({
    models,
    jev,
    transport,
    tools: [stock],
    instructions: 'Check inventory using the requested SKU.',
    unavailable: () => 'Inventory is offline.',
    exhausted: () => 'Which SKU should I check?',
  });
}
