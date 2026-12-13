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

import { createAuth, type TokenStore, type OAuthVerifier } from '@agent-inside/auth';
declare const storage: TokenStore, oauth: OAuthVerifier;
// @ts-expect-error Personal tokens require a resource.
createAuth({ authorize, storage });
// @ts-expect-error OAuth requires a resource.
createAuth({ authorize, oauth });
// @ts-expect-error A resource alone cannot verify credentials.
createAuth({ authorize, resource: 'https://example.test/mcp' });
// @ts-expect-error Delegation requires a token store.
createAuth({ authorize, resource: 'https://example.test/mcp', oauth, activeScopes: async () => [] });

const bearer = createMcpServer({
  name: 'shop',
  version: '1',
  tools: { stock },
  auth: createAuth({ authorize, oauth, resource: 'https://shop.example/mcp' }),
});
// @ts-expect-error Only the Worker can authorize the request.
createWorkersOAuthProvider({ ...config, mcp: bearer, authorize });
