import { createAgent, type Provider, type ToolContext } from '@agent-inside/core';
import { createAuth, type TokenStore } from '@agent-inside/auth';
import { definePermissions, ToolKind } from '@agent-inside/core/tools';
import { createMcpServer, type AuthenticatedMcpServerOptions } from '@agent-inside/mcp';
import { z } from 'zod';

declare const storage: TokenStore;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = {
  inventory: permissions.tool({
    kind: ToolKind.Read,
    permissions: ['inventory.read'],
    description: 'Look up stock',
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }, { context }: ToolContext<{ count: number }>) => ({ sku, count: context.count }),
  }),
};
const authorize = async () => ({
  context: { count: 12 },
  permissions: ['inventory.read'] as const,
  accessVersion: '1',
});
const auth = createAuth({ permissions, authorize, resource: 'https://example.com/mcp', storage });
const options = { name: 'inventory', version: '1', tools, auth } satisfies AuthenticatedMcpServerOptions<typeof tools>;
export const mcp = createMcpServer(options);

declare const provider: Provider;
export const agent = createAgent({ provider, tools, auth });
