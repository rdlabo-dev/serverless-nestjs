import type { Principal } from './policy.js';
import type { WorkspaceOptions as WorkerOptions } from './workspace.js';
import { workspaceRoutes } from './workspace-policy.js';
export type { WorkspaceRecord, WorkspaceStore } from './approvals.js';

/** Set the workspace URLs, MCP server and access rules shared across requests. */
export type WorkspaceOptions<C extends object> = Omit<WorkerOptions<C>, 'store' | 'authorize'>;

/** Bind static routes once. The Cloudflare provider and authorized services are request-local. */
export function createWorkspaceHandler<C extends object>(options: WorkspaceOptions<C>) {
  const paths = Object.values(workspaceRoutes(options.resource));
  const { managementPath } = options;
  if (paths.includes(managementPath)) throw new TypeError('Management and public routes must be distinct');
  return {
    paths,
    managementPath,
    /** Serve a workspace request with request-local services. Management requests require a principal. */
    async handle(
      request: Request,
      runtime: Pick<WorkerOptions<C>, 'store' | 'authorize'> & {
        kv: KVNamespace;
        /** Forward the original Workers context, even when a router exposes only its lifecycle methods. */
        executionCtx: Pick<ExecutionContext, 'waitUntil' | 'passThroughOnException' | 'props'>;
        principal?: Principal;
      },
    ) {
      const { store, authorize, kv, executionCtx, principal } = runtime;
      const management = new URL(request.url).pathname === managementPath;
      if (management && !principal) return new Response('Unauthorized', { status: 401 });
      const { createWorkersWorkspace } = await import('./workspace.js');
      return createWorkersWorkspace({ ...options, store, authorize }).fetch(
        request,
        kv,
        // The OAuth SDK types the full native object. Keep its identity and
        // method receivers intact when forwarding it from a router.
        executionCtx as ExecutionContext,
        management ? principal : undefined,
      );
    },
  };
}
