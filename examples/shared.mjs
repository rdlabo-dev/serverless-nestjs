import { createAgent } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { inventory } from './support/inventory.mjs';
import { Permission, permissions, tools } from './support/staff-tools.mjs';
import { connect, localAuth, principal } from './support/local-auth.mjs';
import { localProvider as provider } from './support/local-provider.mjs';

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
