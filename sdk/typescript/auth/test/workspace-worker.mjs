import { createWorkspaceHandler, WorkspaceScope } from '@agent-inside/auth/workspace';

import { createMcpServer } from '@agent-inside/mcp';
import { createToolCatalog, tool } from '@agent-inside/core';
import { z } from 'zod';

const writes = [];
const catalog = createToolCatalog(
  {
    reserve: {
      permissions: ['member'],
      scopes: [WorkspaceScope.Write, 'catalog.detail'],
      tool: tool({
        kind: 'action',
        approval: 'not_required',
        description: 'Reserve stock',
        inputSchema: z.strictObject({ sku: z.string(), qty: z.int().positive() }),
        execute(input) {
          writes.push(input);
        },
      }),
    },
  },
  {
    grantedScopes: context => context.grants,
    visible: (_, context) => context.restriction === 'inventory',
    async authorize() {},
  },
);
const mcp = createMcpServer({ name: 'shop', version: '1', catalog });
const records = new Map();
let membership = '1';
const principal = { userId: 'alice', tenantId: 'shop', scopeId: null };
const options = {
  resource: 'https://shop.example:443/mcp/workspace/',
  allowNonExpiringTokens: true,
  managementPath: '/user/mcp',
  consentPage: 'https://app.example/connect',
  mcp: {
    authorization: 'catalog',
    async handle(request, context, approve, challenge) {
      if (request.headers.has('test-catalog')) return mcp.handle(request, context, approve, challenge);
      if (request.headers.has('test-writes')) return Response.json(writes);
      if (request.headers.has('test-step-up')) {
        return (await challenge?.(request.headers.get('test-step-up'))) ?? new Response(null, { status: 404 });
      }
      if (request.headers.has('test-operation')) {
        const started = Date.now();
        await new Promise(resolve => setTimeout(resolve, 10));
        return Response.json({ started }, { status: 201 });
      }
      if (request.method === 'GET') return Response.json(context);
      return Response.json({
        approved: !!(await approve?.('reserve', await request.json(), 'Reserve stock')),
      });
    },
  },
};
const workspace = createWorkspaceHandler(options);
const restricted = createWorkspaceHandler({
  ...options,
  stepUp(context, name) {
    if (name === 'details') return ['catalog.detail'];
    if (name === 'list') return ['catalog.read'];
    const decision = catalog.inspect(context, true).find(entry => entry.rule.name === name);
    if (decision?.visible) return decision.rule.scopes;
  },
  restrictions: {
    scopes: ['catalog.read', 'catalog.detail'],
    choices: () => ['inventory'],
    apply: (context, restriction, grants) => (restriction === 'inventory' ? { ...context, restriction, grants } : null),
  },
});
const shortLived = createWorkspaceHandler({
  ...options,
  tokenDurations: { days: [0.25, 2, 14], defaultDays: 2 },
});
const invalidDurations = createWorkspaceHandler({
  ...options,
  tokenDurations: { days: [0], defaultDays: 0 },
});
const runtime = {
  store: {
    async get(key) {
      return records.get(key);
    },
    async list(owner, includeExpiredTokens) {
      return [...records.values()].filter(
        record => includeExpiredTokens || record.expiresAt === null || record.expiresAt > Date.now(),
      );
    },
    async insert(key, owner, data) {
      if (data.restriction && data.credentialVersion === membership)
        throw new Error('An old server would accept this limited token without restrictions');
      if (records.has(key)) return false;
      records.set(key, data);
      return true;
    },
    async approve(owner, id) {
      for (const data of records.values())
        if (data.id === id && data.owner === owner && data.approved === false) {
          data.approved = true;
          return true;
        }
      return false;
    },
    async decline(owner, id) {
      for (const [key, data] of records)
        if (data.id === id && data.owner === owner && data.approved === false) return records.delete(key);
      return false;
    },
    async remove(owner, id) {
      for (const [key, data] of records)
        if (data.id === id && (data.owner ?? data.principal?.userId) === owner) return records.delete(key);
      return false;
    },
  },
  async authorize({ userId, scopeId }) {
    const permissions =
      scopeId === 'viewer'
        ? [WorkspaceScope.Read]
        : scopeId === 'reader'
          ? [WorkspaceScope.Read, WorkspaceScope.Issue]
          : [...Object.values(WorkspaceScope), 'catalog.read', 'catalog.detail'];
    return userId === 'alice' ? { context: { userId }, credentialVersion: membership, permissions } : null;
  },
};
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path !== workspace.managementPath && !workspace.paths.includes(path))
      return new Response(null, { status: 404 });
    membership = request.headers.get('test-membership') ?? '1';
    const handler = request.headers.has('test-restricted')
      ? restricted
      : request.headers.has('test-invalid')
        ? invalidDurations
        : request.headers.has('test-short')
          ? shortLived
          : workspace;
    let finish;
    const response = await handler.handle(request, {
      ...runtime,
      store: {
        ...runtime.store,
        recordTokenUse(id, at) {
          const mode = request.headers.get('test-operation');
          if (mode === 'throw') throw new Error('unavailable');
          if (mode === 'reject') return Promise.reject(new Error('unavailable'));
          const record = records.get('token:' + id);
          // This write can only settle after the handler returns its response.
          if (mode === 'slow') {
            return new Promise(resolve => {
              finish = () => {
                record.lastUsedAt = at;
                resolve();
              };
            });
          }
          record.lastUsedAt = at;
          if (mode === 'expire') record.expiresAt = at;
          return Promise.resolve();
        },
      },
      kv: env.OAUTH_KV,
      executionCtx: ctx,
      principal:
        request.headers.get('test-session') === 'alice'
          ? { ...principal, scopeId: request.headers.get('test-scope') }
          : undefined,
    });
    finish?.();
    return response;
  },
};
