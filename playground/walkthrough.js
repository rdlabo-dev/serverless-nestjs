import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

const inputSchema = z.strictObject({ sku: z.string() });

export const tools = {
  stock: tool({
    enabled: true,
    kind: ToolKind.Read,
    description: 'Check stock',
    inputSchema,
    outputSchema: z.object({ count: z.int() }),
    execute: ({ sku }) => ({ count: sku === 'red' ? 12 : 0 }),
  }),
  reserve: tool({
    enabled: true,
    kind: ToolKind.Action,
    description: 'Reserve a bottle',
    inputSchema,
    approval: 'required',
    preview: ({ sku }) => ({
      revision: '1',
      summary: 'Reserve one ' + sku + ' bottle?',
      changes: { [sku]: { after: 1 } },
    }),
    execute() {
      throw Error('This walkthrough never writes');
    },
  }),
};
