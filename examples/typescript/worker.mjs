import { ToolKind, createAgent, tool } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { z } from 'zod';

// Call after authentication. Supply a stock reader scoped to this user.
export function answerStock(env, request, readStock, delivery) {
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Read stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    outputSchema: z.object({ sku: z.string(), count: z.number().int() }),
    execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
  });
  const assistant = createAgent({
    model: workersProvider(env.AI, env.GATEWAY_ID),
    instructions: 'Check inventory using the requested SKU. Report the SKU and exact count.',
    tools: { stock },
    replies: {},
  });
  return assistant.handle(request, delivery);
}
