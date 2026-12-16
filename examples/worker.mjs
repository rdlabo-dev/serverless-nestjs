import { tool } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { createStructuredAgent } from '@agent-inside/core/structured';
import { z } from 'zod';

// Call after authentication. Supply a stock reader scoped to this user.
export function answerStock(env, request, readStock, delivery) {
  const stock = tool({
    kind: 'read',
    description: 'Read stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
  });
  const assistant = createStructuredAgent({
    provider: workersProvider(env.AI, env.GATEWAY_ID),
    instructions: 'Check inventory using the requested SKU. Report the SKU and exact count.',
    tools: { stock },
  });
  return assistant.handle(request, delivery);
}
