import { createScreenAgent, forScreen } from '@agent-inside/core';
import { transcriptFormat } from '@agent-inside/core/context';
import { z } from 'zod';
import { tools } from './staff-tools.mjs';

// Build this handler for an authenticated request. The host supplies current grants.
export function inventoryScreen(provider, authorize) {
  return createScreenAgent({
    provider,
    schema: z.strictObject({ message: z.string().trim().min(1) }),
    tools: { stock: forScreen(tools.stock, { instructions: 'Report the exact stock count and SKU.' }) },
    reply: (message) => ({ message, action: null, fields: [] }),
    async prepare({ message }) {
      const access = await authorize();
      if (!access) return new Response(null, { status: 403 });
      return { message, context: access.context, permissions: access.permissions };
    },
  });
}

// Optional for apps with an existing encrypted transcript.
export const history = transcriptFormat({
  tags: { user: 'Q ', assistant: 'A ' },
  maxTextLength: 1500,
  metadata: (businessDate) => ({ businessDate }),
  facts: ({ sku }) => (sku ? { sku } : {}),
  subjects: ({ sku }) => (sku ? [sku] : []),
});
