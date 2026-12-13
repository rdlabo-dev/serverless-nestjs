import { createAgent, definePermissions } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { inventory, lookup } from './inventory.mjs';
import { connect, localAuth, principal } from './local-auth.mjs';
import { localProvider as provider } from './local-provider.mjs';

const Permission = { Read: 'inventory.read', Issue: 'tokens.issue' };
const permissions = definePermissions(Permission);
const tools = {
  stock: permissions.tool({ ...lookup, permissions: [Permission.Read] }),
};
const auth = localAuth(permissions, async ({ tenantId, userId, scopeId }) => {
  if (tenantId !== 'shop' || userId !== 'alice' || scopeId !== null) return null;
  return { context: { inventory }, permissions: [Permission.Read, Permission.Issue], accessVersion: '1' };
});

const agent = createAgent({ provider, tools, auth });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools, auth });

const turn = await agent.run('red', { principal });
if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
console.log('Chat:', turn.text);

const client = await connect(mcp, auth, [Permission.Read]);
try {
  const result = await client.callTool({ name: 'stock', arguments: { sku: 'red' } });
  if (result.isError) throw new Error(result.content[0].text);
  const { sku, count } = result.structuredContent;
  console.log('MCP:', sku + ':', count, 'bottles');
} finally {
  await client.close();
}
