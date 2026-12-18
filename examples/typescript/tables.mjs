// One public venue. Both clients call the same read without a network listener.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { ToolKind, tool } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { offlineProvider } from './support/local-provider.mjs';

const tools = {
  tables: tool({
    kind: ToolKind.Read,
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    outputSchema: z.array(z.string()),
    execute: ({ guests }) => (guests > 6 ? [] : guests <= 4 ? ['7 pm', '8 pm'] : ['8 pm']),
  }),
};

const provider = offlineProvider('tables', prompt => {
  const last = prompt.at(-1);
  if (last.role === 'tool') return { type: 'text', text: last.content[0].output.value.join(' or ') };
  return { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: 'tables', input: '{"guests":4}' };
});
const result = await createAgent({ model: aiSdk(provider), tools }).run('A table for four tonight?');
assert.equal(result.finishReason, 'completed');
console.log('Chat:', result.text);

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
const client = new Client({ name: 'offline', version: '1' });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://example.com/mcp'), {
      fetch: (url, init) => mcp.handle(new Request(url, init), { context: {}, allowedTools: ['tables'] }),
    }),
  );
  const reply = await client.callTool({ name: 'tables', arguments: { guests: 4 } });
  assert.deepEqual(reply.structuredContent.result, ['7 pm', '8 pm']);
  const answer = reply.structuredContent.result.join(' or ');
  assert.equal(answer, result.text);
  console.log('MCP:', answer);
} finally {
  await client.close();
}
