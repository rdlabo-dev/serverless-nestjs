import { createAgent } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { inventory } from './support/inventory.mjs';
import { Permission, permissions, tools } from './support/staff-tools.mjs';
import { connect, localAuth, principal } from './support/local-auth.mjs';
import { skuProvider, formatStock } from './support/local-provider.mjs';

// Pick the read explicitly because the offline model does not understand language.
const name = process.argv[2] ?? 'stock';
if (!Object.hasOwn(tools, name)) throw new Error('Unknown read: ' + name);
const format = name === 'stock' ? formatStock : (value) => typeof value === 'string' ? value : JSON.stringify(value);
const provider = skuProvider(name, format);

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
  const result = await client.callTool({ name, arguments: { sku: 'red' } });
  if (result.isError) throw new Error(result.content[0].text);
  console.log('MCP:', format(result.structuredContent ?? result.content[0].text));
} finally {
  await client.close();
}
