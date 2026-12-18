import { createAuth, type TokenStore } from '@agent-inside/auth';
import { createToolCatalog, tool, ToolKind } from '@agent-inside/core';
import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;

export const tools = createToolCatalog({
  inventory: {
    scopes: ['inventory.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }) => ({ sku, count: 12 }),
    }),
  },
});
async function authorize() {
  return { context: {}, scopes: ['inventory.read'] as const, accessVersion: '1' };
}
const auth = createAuth({ authorize, resource: 'https://example.com/mcp', storage });
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);
// @ts-expect-error PAT storage needs an audience.
createAuth({ authorize, storage });
// @ts-expect-error App sessions alone cannot validate bearer tokens.
createMcpServer({ ...options, auth: createAuth({ authorize }) });
