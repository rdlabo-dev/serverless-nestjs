import assert from 'node:assert/strict';
import test from 'node:test';
import { tool, ToolKind, tokenIssueScope } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth } from '../../examples/typescript/support/local-auth.mjs';

test('a scoped MCP token never gains extra operations or retains revoked access', async t => {
  let current = ['read', 'detail', tokenIssueScope];
  const auth = localAuth(
    async () => ({
      context: {},
      scopes: current,
      credentialVersion: 'login',
      accessVersion: current.join(','),
    }),
    (_, scopes) => ({ read: scopes.includes('read'), details: scopes.includes('detail') }),
  );
  let dispatched = 0;
  const read = enabled =>
    tool({
      enabled,
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema: z.strictObject({}),
      execute() {
        dispatched++;
        return { stock: 12 };
      },
    });
  const tools = { stock: read(ctx => ctx.read), details: read(ctx => ctx.read && ctx.details) };
  const server = createMcpServer({ name: 'inventory', version: '1', tools, auth });
  for (const scopes of [['read'], ['detail'], ['read', 'detail']]) {
    const client = await connect(server, auth, scopes);
    t.after(() => client.close());
    for (const grants of [['read', 'detail'], ['read'], ['detail'], ['unrelated']]) {
      current = [...grants, tokenIssueScope];
      const granted = scope => scopes.includes(scope) && current.includes(scope);
      const names = granted('read') ? (granted('detail') ? ['stock', 'details'] : ['stock']) : [];
      assert.deepEqual(
        names,
        (await client.listTools()).tools.map(tool => tool.name),
      );
      for (const name of Object.keys(tools)) {
        const before = dispatched;
        const call = () => client.callTool({ name, arguments: {} });
        if (names.includes(name)) {
          assert.deepEqual((await call()).structuredContent, { stock: 12 });
          assert.equal(dispatched, before + 1);
        } else {
          await assert.rejects(call, /Unknown tool/);
          assert.equal(dispatched, before);
        }
      }
    }
    current = ['read', 'detail', tokenIssueScope];
  }
});

test('delegation stays within the parent lifetime, token, membership and current parent scopes', async () => {
  const { personalTokens } = await import('../../sdk/typescript/auth/dist/tokens.js');
  const now = Date.now(),
    full = ['read', 'detail', tokenIssueScope];
  const base = {
    expiresAt: now + 60000,
    parentExpiresAt: now + 60000,
    requested: ['read'],
    required: ['read'],
    scopes: full,
    current: full,
    active: full,
  };
  for (const [changes, expected] of [
    [{}, 201],
    [{ requested: full }, 403],
    [{ requested: [] }, 403],
    [{ scopes: ['read'] }, 403],
    [{ active: null }, 403],
    [{ active: [tokenIssueScope] }, 403],
    [{ current: ['read'] }, 403],
    [{ current: [tokenIssueScope] }, 403],
    [{ parentExpiresAt: now + 10000 }, 403],
    [{ expiresAt: now }, 403],
    [{ required: ['detail'] }, 403],
    [{ requested: ['other'] }, 403],
  ]) {
    let writes = 0;
    const data = { ...base, ...changes };
    const tokens = personalTokens(
      {
        activeScopes: async () => data.active,
        storage: {
          async put() {
            writes++;
          },
        },
      },
      'local',
      {
        authorize: async () => ({ context: {}, accessVersion: 'v', scopes: data.current }),
      },
    );
    const response = await tokens.delegate(
      new Request('https://example.invalid', {
        method: 'POST',
        body: JSON.stringify({ label: 'local', scopes: data.requested, expiresAt: data.expiresAt }),
      }),
      {
        principal: { userId: 'u', tenantId: 't', scopeId: null },
        credentialVersion: 'v',
        scopes: data.scopes,
        expiresAt: data.parentExpiresAt,
        clientId: 'c',
        grantId: 'g',
      },
      data.required,
    );
    assert.equal(response.status, expected, JSON.stringify(changes));
    assert.equal(writes, expected === 201 ? 1 : 0);
  }
});
