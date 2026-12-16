import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definePermissions, ToolKind, bindTools } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { connect, localAuth } from '../../examples/support/local-auth.mjs';
import { initSync, visible_tools } from './dist/turn_probe.js';

initSync({ module: readFileSync(new URL('./dist/turn_probe_bg.wasm', import.meta.url)) });

test('a scoped MCP token never gains extra operations or retains revoked access', async t => {
  const permissions = definePermissions({ read: 'read', detail: 'detail', issue: 'tokens.issue' });
  let current = ['read', 'detail', 'tokens.issue'];
  const auth = localAuth(permissions, async () => ({
    context: {}, permissions: current, credentialVersion: 'login', accessVersion: current.join(','),
  }));
  let dispatched = 0;
  const read = (...permissionsNeeded) => permissions.tool({
    kind: ToolKind.Read, description: 'Stock', permissions: permissionsNeeded,
    inputSchema: z.strictObject({}), execute() { dispatched++; return { stock: 12 }; },
  });
  const tools = { stock: read('read'), details: read('read', 'detail') };
  const catalog = bindTools(tools, { auth }).map(({ name, permissions }) => ({ name, permissions }));
  const server = createMcpServer({ name: 'inventory', version: '1', tools, auth });
  for (const scopes of [['read'], ['detail'], ['read', 'detail']]) {
    const client = await connect(server, auth, scopes);
    t.after(() => client.close());
    for (const grants of [['read', 'detail'], ['read'], ['detail'], ['unrelated']]) {
      current = [...grants, 'tokens.issue'];
      const names = JSON.parse(visible_tools(JSON.stringify({ catalog, scopes, current })));
      assert.deepEqual(names, (await client.listTools()).tools.map(tool => tool.name));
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
  const scopes = ['read'], current = ['read'];
  for (const malformed of [
    [catalog, scopes, current],
    { catalog: [['stock', ['read']]], scopes, current },
    { catalog, scopes, current: ['read', 1] },
    { catalog, scopes: ['read', ''], current },
    { catalog, scopes, current, allowedTools: ['stock'] },
  ]) assert.equal(visible_tools(JSON.stringify(malformed)), '[]');
});
