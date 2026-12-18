import { createWorkersOAuthProvider, workersGrant } from '@agent-inside/auth/cloudflare';

import { createMcpServer } from '@agent-inside/mcp';
import { createToolCatalog, tool, definePermissions, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

const permissions = definePermissions({
  Access: 'mcp.access',
  Read: 'inventory.read',
  Write: 'inventory.write',
  Issue: 'tokens.issue',
});
const read = tool({
  kind: ToolKind.Read,
  description: 'Stock',
  inputSchema: z.object({}),
  execute: (_, { context }) => ({ user: context.subject, tenant: context.tenant }),
});
const mcp = createMcpServer({
  name: 'shop',
  version: '1',
  tools: createToolCatalog({
    stock: { tool: read, permissions: ['inventory.read'] },
    reserve: { tool: read, permissions: ['inventory.write'] },
  }),
});

// The adapter must reject a second verifier before setting up the Worker.
const bearer = createMcpServer({
  name: 'shop',
  version: '1',
  tools: createToolCatalog({ stock: { tool: read, permissions: ['inventory.read'] } }),
  auth: { authenticate: async () => new Response(null, { status: 401 }) },
});
let rejected = false;
try {
  createWorkersOAuthProvider({ mcp: bearer });
} catch (error) {
  rejected = error instanceof TypeError && error.message.includes('without auth');
}
if (!rejected) throw new Error('Workers OAuth must own the grant');

export default createWorkersOAuthProvider({
  permissions,
  restrictions: { apply: (ctx, value) => (value === 'limited' ? { ...ctx, tenant: 'limited' } : null) },
  resourceMetadata: { resource: 'https://shop.example/mcp' },
  requiredScopes: ['mcp.access'],
  scopesSupported: ['mcp.access', 'inventory.read', 'inventory.write', 'tokens.issue'],
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  // Local test fixture only. Production hosts require login and explicit consent.
  defaultHandler: {
    async fetch(request, env) {
      if (new URL(request.url).pathname === '/test-revoke') {
        const api = env.OAUTH_PROVIDER;
        const { items } = await api.listUserGrants('alice');
        await api.revokeGrant(items[0].id, 'alice');
        return new Response(null, { status: 204 });
      }
      const grant = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
        request: grant,
        ...workersGrant(
          { userId: 'alice', tenantId: 'shop', scopeId: 'paris' },
          '1',
          new URL(request.url).searchParams.get('state') === 'limited' ? 'limited' : undefined,
        ),
        scope: ['mcp.access', 'inventory.read', 'tokens.issue'],
      });
      return Response.redirect(redirectTo);
    },
  },
  storage: env => ({
    put: record => env.OAUTH_KV.put('pat:' + record.id, JSON.stringify(record)),
    async get(id) {
      if (await env.OAUTH_KV.get('test-store-failure')) throw new Error('private storage details');
      return env.OAUTH_KV.get('pat:' + id, 'json');
    },
    delete: id => env.OAUTH_KV.delete('pat:' + id),
    list: async () => [],
  }),
  authorize: async ({ userId, tenantId, scopeId }, env) => {
    if (scopeId !== 'paris') return null;
    if (await env.OAUTH_KV.get('test-policy-failure')) throw new Error('internal details');
    return {
      context: { subject: userId, tenant: tenantId },
      accessVersion: (await env.OAUTH_KV.get('membership')) ?? '1',
      permissions: ['mcp.access', 'inventory.read', 'inventory.write', 'tokens.issue'],
    };
  },
  mcp,
});
