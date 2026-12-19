import { createMcpServer } from '@agent-inside/mcp';
import { createWorkersOAuthProvider } from '@agent-inside/auth/cloudflare';
import { tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

const stock = tool({
  kind: ToolKind.Read,
  description: 'stock',
  inputSchema: z.object({}),
  execute: (_, { context }: ToolContext<{ tenant: string }>) => context.tenant,
});
const tools = { stock };
const mcp = createMcpServer({ name: 'demo', version: '1', tools });
const config = {
  mcp: {
    authorization: 'manual' as const,
    handle(request: Request, { context, scopes }: { context: { tenant: string }; scopes: readonly string[] }) {
      return scopes.includes('inventory.read')
        ? mcp.handle(request, { context })
        : Promise.resolve(new Response(null, { status: 403 }));
    },
  },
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
    scopes: ['inventory.read'],
    accessVersion: '1',
  };
}
createWorkersOAuthProvider({ ...config, authorize });
createWorkersOAuthProvider({
  ...config,
  // @ts-expect-error The service context must satisfy every registered tool.
  authorize: async () => ({ context: {}, scopes: ['inventory.read'], accessVersion: '1' }),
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
  auth: { authenticate: async () => new Response(null, { status: 401 }) },
});
// @ts-expect-error Only the Worker can authorize the request.
createWorkersOAuthProvider({ ...config, mcp: bearer, authorize });

import { createWorkspaceHandler, type WorkspaceOptions, type WorkspaceStore } from '@agent-inside/auth/workspace';
type Member = { userId: string; roles: string[] };
const memberServer = createMcpServer({
  name: 'team',
  version: '1',
  tools: {
    user: tool({
      enabled: true,
      kind: ToolKind.Read,
      description: 'Name',
      execute: (_, { context }: ToolContext<Member>) => context.userId,
    }),
  },
});
declare const workspaceStore: WorkspaceStore;
const workspaceConfig = {
  resource: 'https://app.example/mcp',
  managementPath: '/me',
  consentPage: 'https://app.example/consent',
  mcp: memberServer,
} satisfies WorkspaceOptions<Member>;
const memberAccess = { scopes: ['workspace.read'], credentialVersion: 'v1', context: { userId: '1' } };
const workspace = createWorkspaceHandler(workspaceConfig);
declare const kv: KVNamespace, executionCtx: ExecutionContext;
const runtime = { kv, executionCtx, store: workspaceStore };
workspace.handle(new Request(workspaceConfig.resource), {
  ...runtime,
  authorize: async () => ({ ...memberAccess, context: { ...memberAccess.context, roles: [] } }),
});
// @ts-expect-error Missing roles required by the catalog.
workspace.handle(new Request(workspaceConfig.resource), { ...runtime, authorize: async () => memberAccess });
// @ts-expect-error Explicit generic cannot override required services.
createWorkspaceHandler<{ userId: string }>(workspaceConfig);

// Workers routers expose the original request context under a narrower type.
type Workspace = typeof workspace;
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
