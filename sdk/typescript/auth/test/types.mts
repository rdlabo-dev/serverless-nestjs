import { createMcpServer } from '@agent-inside/mcp';
import { createWorkersOAuthProvider } from '@agent-inside/auth/cloudflare';
import { createToolCatalog, tool, definePermissions, ToolKind, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';
const permissions = definePermissions({ InventoryRead: 'inventory.read' });
const stock = tool({
  kind: ToolKind.Read,
  description: 'stock',
  inputSchema: z.object({}),
  execute: (_, { context }: ToolContext<{ tenant: string }>) => context.tenant,
});
const tools = createToolCatalog({ stock: { tool: stock, permissions: ['inventory.read'] } });
const mcp = createMcpServer({ name: 'demo', version: '1', tools });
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
async function authorize({ tenantId }: import('@agent-inside/auth').Principal) {
  return {
    context: { tenant: tenantId },
    permissions: ['inventory.read'],
    accessVersion: '1',
  };
}
createWorkersOAuthProvider({ ...config, authorize });
createWorkersOAuthProvider({
  ...config,
  // @ts-expect-error The service context must satisfy every registered tool.
  authorize: async () => ({ context: {}, permissions: ['inventory.read'], accessVersion: '1' }),
});

createWorkersOAuthProvider({
  ...config,
  permissions,
  authorize: async () => ({
    context: { tenant: 'shop' },
    permissions: ['inventory.read'],
    accessVersion: '1',
  }),
});
createWorkersOAuthProvider({
  ...config,
  permissions,
  // @ts-expect-error A grant cannot widen the permission vocabulary.
  authorize: async () => ({
    context: { tenant: 'shop' },
    permissions: ['inventory.raed'],
    accessVersion: '1',
  }),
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
  tools,
  auth: createAuth({ authorize, oauth, resource: 'https://shop.example/mcp' }),
});
// @ts-expect-error Only the Worker can authorize the request.
createWorkersOAuthProvider({ ...config, mcp: bearer, authorize });

import { createWorkersWorkspace, type WorkspaceStore } from '@agent-inside/auth/cloudflare';
type Member = { userId: string; roles: string[] };
const entries = {} as const;
const memberCatalog = createToolCatalog<typeof entries, Member>(entries, {
  visible: () => true,
  async authorize() {},
});
const memberServer = createMcpServer({ name: 'team', version: '1', catalog: memberCatalog });
declare const workspaceStore: WorkspaceStore;
const workspaceConfig = {
  resource: 'https://app.example/mcp',
  managementPath: '/me',
  consentPage: 'https://app.example/consent',
  store: workspaceStore,
  mcp: memberServer,
};
const memberAccess = { permissions: ['workspace.read'], credentialVersion: 'v1', context: { userId: '1' } };
createWorkersWorkspace({
  ...workspaceConfig,
  authorize: async () => ({ ...memberAccess, context: { ...memberAccess.context, roles: [] } }),
});
// @ts-expect-error Missing roles required by the catalog.
createWorkersWorkspace({ ...workspaceConfig, authorize: async () => memberAccess });
// @ts-expect-error Explicit generic cannot override required services.
createWorkersWorkspace<{ userId: string }>({ ...workspaceConfig, authorize: async () => memberAccess });

// Workers routers expose the original request context under a narrower type.
type Workspace = ReturnType<typeof import('@agent-inside/auth/workspace').createWorkspaceHandler>;
type WorkspaceContext = Parameters<Workspace['handle']>[1]['executionCtx'];
declare const routerContext: {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: unknown;
};
const accepted: WorkspaceContext = routerContext;
void accepted;
// @ts-expect-error request lifecycle methods must remain available
const missing: WorkspaceContext = { props: {} };
void missing;

import { defineRestrictions } from '@agent-inside/auth/client';
const projects = defineRestrictions(
  (value): { project: string } | null =>
    typeof value === 'object' && value && 'project' in value && typeof value.project === 'string'
      ? { project: value.project }
      : null,
  (value): string[] | null => (Array.isArray(value) && value.every(x => typeof x === 'string') ? value : null),
);
projects.encode({ project: 'demo' });
// @ts-expect-error project identifiers are strings
projects.encode({ project: 1 });
projects.policy<{ projects: string[] }>({
  choices: ctx => ctx.projects,
  apply: (ctx, selection) => (ctx.projects.includes(selection.project) ? { projects: [selection.project] } : null),
});
