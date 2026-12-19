import { WorkspaceScope } from '@agent-inside/auth/client';
import { createWorkspaceHandler } from '@agent-inside/auth/workspace';

import { createMcpServer } from '@agent-inside/mcp';
import { tool } from '@agent-inside/core';
import { z } from 'zod';

const writes = [];
const reserve = tool({
  enabled: ctx => ctx.restriction === 'inventory' && ctx.canReserve,
  kind: 'action',
  approval: 'required',
  description: 'Reserve stock',
  inputSchema: z.strictObject({ sku: z.string(), qty: z.int().positive() }),
  preview: ({ qty }) => ({ revision: '1', summary: 'Reserve stock', changes: { qty: { after: qty } } }),
  execute(input) {
    writes.push(input);
  },
});
const details = tool({ kind: 'read', enabled: false, description: 'Details', execute: () => null });
const list = tool({ kind: 'read', enabled: false, description: 'List', execute: () => null });
const mcp = createMcpServer({ name: 'shop', version: '1', tools: { reserve } });
const records = new Map();
let membership = '1';
const principal = { userId: 'alice', tenantId: 'shop', scopeId: null };
const options = {
  resource: 'https://shop.example:443/mcp/workspace/',
  allowNonExpiringTokens: true,
  managementPath: '/user/mcp',
  consentPage: 'https://app.example/connect',
  mcp: {
    authorization: 'manual',
    async handle(request, access, challenge) {
      const { context, consumeApproval: approve } = access;
      if (request.headers.has('test-catalog')) return mcp.handle(request, access, challenge);
      if (request.headers.has('test-writes')) return Response.json(writes);
      if (request.headers.has('test-step-up')) {
        return (
          (await challenge?.(new Map(Object.entries({ details, list })).get(request.headers.get('test-step-up')))) ??
          new Response(null, { status: 404 })
        );
      }
      if (request.headers.has('test-operation')) {
        const started = Date.now();
        await new Promise(resolve => setTimeout(resolve, 10));
        return Response.json({ started }, { status: 201 });
      }
      if (request.method === 'GET') return Response.json(context);
      return Response.json({
        approved: !!(await approve?.('reserve', await request.json(), { summary: 'Reserve stock' })),
      });
    },
  },
};
const workspace = createWorkspaceHandler(options);
const restricted = createWorkspaceHandler({
  ...options,
  stepUp(context, operation) {
    if (operation === details) return ['catalog.detail'];
    if (operation === list) return ['catalog.read'];
    if (operation === reserve && context.restriction === 'inventory' && !context.canReserve)
      return [WorkspaceScope.Write, 'catalog.detail'];
  },
  restrictions: {
    scopes: ['catalog.read', 'catalog.detail'],
    choices: () => ['inventory'],
    apply: (context, restriction, grants) =>
      restriction === 'inventory'
        ? {
            ...context,
            restriction,
            grants,
            canReserve: grants.includes('catalog.detail') && grants.includes(WorkspaceScope.Write),
          }
        : null,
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
    const scopes =
      scopeId === 'viewer'
        ? [WorkspaceScope.Read]
        : scopeId === 'reader'
          ? [WorkspaceScope.Read, WorkspaceScope.Issue]
          : [...Object.values(WorkspaceScope), 'catalog.read', 'catalog.detail'];
    return userId === 'alice' ? { context: { userId }, credentialVersion: membership, scopes } : null;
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
