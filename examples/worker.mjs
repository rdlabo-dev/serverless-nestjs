import { workersProvider } from '@agent-inside/core/cloudflare';
import { createResponseAssistant, defineTerminalTool } from '@agent-inside/core/structured';
import { z } from 'zod';

// Call after authentication. Supply a stock reader scoped to this user.
export function answerStock(env, request, readStock, delivery) {
  const assistant = createResponseAssistant({
    provider: workersProvider(env.AI, env.GATEWAY_ID),
    instructions: 'Check inventory using the requested SKU.',
    tools: [
      defineTerminalTool('stock', 'Read stock', z.strictObject({ sku: z.string() }), async ({ sku }) => {
        const count = await readStock(sku);
        return { message: `${sku}: ${count}` };
      }),
    ],
  });
  return assistant.handle(request, delivery);
}
