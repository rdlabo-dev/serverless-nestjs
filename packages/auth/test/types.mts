import { createMcpServer } from '@agent-inside/mcp';
import { createWorkersOAuthProvider } from '@agent-inside/auth/cloudflare';
import { definePermissions, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { z } from 'zod';
const permissions = definePermissions({ InventoryRead: 'inventory.read' });
const stock = permissions.tool({
  kind: ToolKind.Read,
  description: 'stock',
  permissions: ['inventory.read'],
  inputSchema: z.object({}),
  execute: (_, { context }: ToolContext<{ tenant: string }>) => context.tenant,
});
const mcp = createMcpServer({ name: 'demo', version: '1', tools: { stock } });
const config = {
  mcp,
  resourceMetadata: { resource: 'https://shop.example/mcp' },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  defaultHandler: {
    async fetch() {
      return new Response('login');
    },
  },
};
const authorize = async ({ tenantId }: import('@agent-inside/auth').Principal) => ({
  context: { tenant: tenantId },
  permissions: ['inventory.read'],
  accessVersion: '1',
});
createWorkersOAuthProvider({ ...config, authorize });
createWorkersOAuthProvider({
  ...config,
  // @ts-expect-error The service context must satisfy every registered tool.
  authorize: async () => ({ context: {}, permissions: ['inventory.read'], accessVersion: '1' }),
});

createWorkersOAuthProvider({
  ...config,
  permissions,
  authorize: async () => ({ context: { tenant: 'shop' }, permissions: ['inventory.read'], accessVersion: '1' }),
});
createWorkersOAuthProvider({
  ...config,
  permissions,
  // @ts-expect-error A grant cannot widen the permission vocabulary.
  authorize: async () => ({ context: { tenant: 'shop' }, permissions: ['inventory.raed'], accessVersion: '1' }),
});
