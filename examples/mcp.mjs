// Run with npm run example:mcp. The official client sends HTTP requests
// directly to the handler in memory. No listener, API key or model is needed.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpServer } from '@agent-inside/mcp';
import { tools } from './support/inventory.mjs';

const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools });
const client = new Client({ name: 'offline-example', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL('https://example.com/mcp'), {
  fetch: (url, init) => mcp.handle(new Request(url, init), { context: {}, allowedTools: ['stock'] }),
});

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Available tools:', tools.map((tool) => tool.name).join(', '));
  const result = await client.callTool({ name: 'stock', arguments: { sku: 'red' } });
  if (result.isError) throw new Error(result.content[0].text);
  console.log('Red bottles:', result.structuredContent.count);
} finally {
  await client.close();
}
