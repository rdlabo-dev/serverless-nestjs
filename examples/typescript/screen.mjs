import { createAgent } from '@agent-inside/core';
import { draftReply } from '@agent-inside/core';
import { transcriptFormat } from '@agent-inside/core/context';
import { z } from 'zod';
import { tools } from './support/staff-tools.mjs';

// Build this handler for an authenticated request. The host supplies current grants.
export function inventoryScreen(provider, authorize) {
  return createAgent({
    model: provider,
    tools: { stock: draftReply(tools.stock, { instructions: 'Report the exact stock count and SKU.' }) },
    request: {
      schema: z.strictObject({ message: z.string().trim().min(1) }),
      async prepare({ message }) {
        const access = await authorize();
        if (!access) return new Response(null, { status: 403 });
        return { message, context: access.context, permissions: access.permissions };
      },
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
