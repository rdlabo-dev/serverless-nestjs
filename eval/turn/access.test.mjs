import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createToolCatalog, tool, definePermissions, ToolKind } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth } from '../../examples/typescript/support/local-auth.mjs';
import { initSync, visible_tools } from './dist/turn_probe.js';

initSync({ module: readFileSync(new URL('./dist/turn_probe_bg.wasm', import.meta.url)) });

test('a scoped MCP token never gains extra operations or retains revoked access', async t => {
  const permissions = definePermissions({ read: 'read', detail: 'detail', issue: 'tokens.issue' });
  let current = ['read', 'detail', 'tokens.issue'];
  const auth = localAuth(permissions, async () => ({
    context: {},
    permissions: current,
    credentialVersion: 'login',
    accessVersion: current.join(','),
  }));
  let dispatched = 0;
  const read = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.strictObject({}),
    execute() {
      dispatched++;
      return { stock: 12 };
    },
  });
  const tools = createToolCatalog({
    stock: { tool: read, permissions: ['read'] },
    details: { tool: read, permissions: ['read', 'detail'] },
  });
  const catalog = bindTools(tools, { auth }).map(({ name, permissions }) => ({ name, permissions }));
  const server = createMcpServer({ name: 'inventory', version: '1', tools, auth });
  for (const scopes of [['read'], ['detail'], ['read', 'detail']]) {
    const client = await connect(server, auth, scopes);
    t.after(() => client.close());
    for (const grants of [['read', 'detail'], ['read'], ['detail'], ['unrelated']]) {
      current = [...grants, 'tokens.issue'];
      const names = JSON.parse(visible_tools(JSON.stringify({ catalog, scopes, current })));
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
    current = ['read', 'detail', 'tokens.issue'];
  }
});

test('invalid grants and positional arrays cannot authorize a tool', () => {
  const catalog = [{ name: 'stock', permissions: ['read'] }];
  const scopes = ['read'],
    current = ['read'];
  for (const malformed of [
    [catalog, scopes, current],
    { catalog: [['stock', ['read']]], scopes, current },
    { catalog, scopes, current: ['read', 1] },
    { catalog, scopes: ['read', ''], current },
    { catalog, scopes, current, allowedTools: ['stock'] },
  ])
    assert.equal(visible_tools(JSON.stringify(malformed)), '[]');
});

test('a protected endpoint checks required token scopes separately from tool membership', () => {
  const input = {
    catalog: [{ name: 'stock', permissions: ['read'] }],
    scopes: ['read', 'endpoint'],
    current: ['read'],
    required: ['endpoint'],
  };
  const list = changes => JSON.parse(visible_tools(JSON.stringify({ ...input, ...changes })));
  assert.deepEqual(list({}), ['stock']);
  assert.deepEqual(list({ scopes: ['read'] }), []);
  assert.deepEqual(list({ current: ['endpoint'] }), []);
});

test('manual names can select only unprotected operations', () => {
  const catalog = [{ name: 'stock' }, { name: 'detail' }];
  const allowedTools = ['stock'];
  assert.deepEqual(JSON.parse(visible_tools(JSON.stringify({ catalog, allowedTools }))), ['stock']);
  assert.equal(
    visible_tools(JSON.stringify({ catalog: [{ name: 'stock', permissions: ['read'] }], allowedTools })),
    '[]',
  );
});

test('delegation stays within the parent lifetime, token, membership and current parent scopes', async () => {
  const { can_delegate } = await import('./dist/turn_probe.js');
  const { personalTokens } = await import('../../sdk/typescript/auth/dist/tokens.js');
  const now = Date.now(),
    full = ['read', 'detail', 'tokens.issue'];
  const base = {
    now,
    expiresAt: now + 60000,
    parentExpiresAt: now + 60000,
    requested: ['read'],
    required: ['read'],
    scopes: full,
    current: full,
    active: full,
  };
  for (const changes of [
    {},
    { requested: full },
    { requested: [] },
    { scopes: ['read'] },
    { active: null },
    { active: ['tokens.issue'] },
    { current: ['read'] },
    { current: ['tokens.issue'] },
    { parentExpiresAt: now + 10000 },
    { expiresAt: now },
    { required: ['detail'] },
    { requested: ['other'] },
  ]) {
    const data = { ...base, ...changes };
    const tokens = personalTokens({ activeScopes: async () => data.active, storage: { async put() {} } }, 'local', {
      authorize: async () => ({ context: {}, accessVersion: 'v', permissions: data.current }),
    });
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
    assert.equal(can_delegate(JSON.stringify(data)), response.status === 201, JSON.stringify(changes));
  }
});
