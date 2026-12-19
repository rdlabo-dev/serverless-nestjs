import { createAuth } from '@agent-inside/auth';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

// Offline only. A real app gets the principal from its session and uses durable storage.
export const principal = { userId: 'alice', tenantId: 'shop', scopeId: null };
const resource = 'https://example.com/mcp';

export function localAuth(authorize, project) {
  const records = new Map();
  const storage = {
    async get(id) {
      return records.get(id);
    },
    async put(token) {
      records.set(token.id, token);
    },
    async delete(id) {
      records.delete(id);
    },
    async list(owner) {
      return [...records.values()].filter(
        ({ principal: p }) => p.userId === owner.userId && p.tenantId === owner.tenantId && p.scopeId === owner.scopeId,
      );
    },
  };
  const auth = createAuth({ resource, storage, authorize });
  return {
    tokens: auth.tokens,
    async authenticate(request) {
      const grant = await auth.authenticate(request);
      if (grant instanceof Response) return grant;
      const { context, scopes, accessVersion } = grant;
      return { context: project(context, scopes), accessVersion };
    },
  };
}

// Issue a scoped token and send requests directly to the handler. No network listener.
export async function connect(mcp, auth, scopes) {
  const { secret } = await auth.tokens.issue({
    principal,
    scopes,
    label: 'offline',
    expiresAt: Date.now() + 60000,
  });
  const client = new Client({ name: 'offline', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      fetch(url, init) {
        const request = new Request(url, init);
        request.headers.set('authorization', 'Bearer ' + secret);
        return mcp.handle(request);
      },
    }),
  );
  return client;
}
