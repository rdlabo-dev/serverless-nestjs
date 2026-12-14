import { createWorkersWorkspace, WorkspaceScope } from '@agent-inside/auth/cloudflare';

const records = new Map();
const principal = { userId: 'alice', tenantId: 'shop', scopeId: null };
const workspace = createWorkersWorkspace({
  resource: 'https://shop.example/mcp/workspace',
  managementPath: '/user/mcp',
  consentPage: 'https://app.example/connect',
  store: {
    async get(key) {
      return records.get(key);
    },
    async list() {
      return [...records.values()];
    },
    async insert(key, owner, data) {
      if (records.has(key)) return false;
      records.set(key, data);
      return true;
    },
    async approve(owner, id) {
      for (const data of records.values())
        if (data.id === id && data.owner === owner) {
          data.approved = true;
          return true;
        }
      return false;
    },
    async remove(owner, id) {
      for (const [key, data] of records)
        if (data.id === id && (data.owner ?? data.principal?.userId) === owner) return records.delete(key);
      return false;
    },
  },
  async authorize({ userId }) {
    return userId === 'alice'
      ? { context: { userId }, accessVersion: '1', permissions: Object.values(WorkspaceScope) }
      : null;
  },
  async handle(request, context, approve) {
    if (request.method === 'GET') return Response.json(context);
    return Response.json({ approved: !!(await approve?.('reserve', await request.json())) });
  },
});
export default {
  fetch(request, env, ctx) {
    return workspace.fetch(
      request,
      env.OAUTH_KV,
      ctx,
      request.headers.get('test-session') === 'alice' ? {...principal,scopeId:request.headers.get('test-scope')} : undefined,
    );
  },
};
