// Local read-only fixture. stdout belongs exclusively to the MCP transport.
import { McpServer, ResourceTemplate, completable } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { inventory, tools } from './support/inventory.mjs';

const info = { name: 'inventory', title: 'Wine inventory', version: '1.0.0' };
const app = createMcpServer({ ...info, tools });
function suggest(prefix) {
  return ['red', 'blue'].filter(sku => sku.startsWith(prefix));
}

serveStdio(() => {
  const sdk = new McpServer(info);
  const template = new ResourceTemplate('inventory://stock/{sku}', {
    list: () => ({ resources: suggest('').map(sku => ({ uri: 'inventory://stock/' + sku, name: sku })) }),
    complete: { sku: suggest },
  });
  sdk.registerResource('stock', template, { mimeType: 'text/plain' }, (uri, { sku }) => ({
    contents: [{ uri: uri.href, text: String(inventory.count(sku)) }],
  }));
  sdk.registerPrompt('check', { argsSchema: { sku: completable(z.string(), suggest) } }, ({ sku }) => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Check stock for ' + sku } }],
  }));
  return app.register(sdk, { context: {}, allowedTools: ['stock'] });
});
