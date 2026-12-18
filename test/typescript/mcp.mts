import { createAuth, type TokenStore } from '@agent-inside/auth';
import { createToolCatalog, tool, definePermissions, ToolKind } from '@agent-inside/core';
import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = createToolCatalog({
  inventory: {
    permissions: ['inventory.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }) => ({ sku, count: 12 }),
    }),
  },
});
async function authorize() {
  return { context: {}, permissions: ['inventory.read'] as const, accessVersion: '1' };
}
const auth = createAuth({ permissions, authorize, resource: 'https://example.com/mcp', storage });
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);
// @ts-expect-error PAT storage needs an audience.
createAuth({ permissions, authorize, storage });
// @ts-expect-error App sessions alone cannot validate bearer tokens.
createMcpServer({ ...options, auth: createAuth({ permissions, authorize }) });
