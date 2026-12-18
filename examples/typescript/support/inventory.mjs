import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

const stock = new Map([
  ['red', 12],
  ['blue', 8],
]);

export const inventory = { count: sku => stock.get(sku) ?? 0 };

export const lookup = {
  kind: ToolKind.Read,
  title: 'Check stock',
  description: 'Read the current bottle count for a SKU',
  inputSchema: z.strictObject({ sku: z.string() }),
  async execute({ sku }, { context, abortSignal }) {
    abortSignal?.throwIfAborted();
    return { sku, count: await context.inventory.count(sku) };
  },
};

// Standalone examples use the public fixture. Protected tools require a request context.
export const tools = {
  stock: tool({
    ...lookup,
    enabled: true,
    execute: (args, options) => lookup.execute(args, { ...options, context: { inventory } }),
  }),
};
