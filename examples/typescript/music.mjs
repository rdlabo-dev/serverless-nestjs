// Run with node examples/typescript/music.mjs. The two sessions and the model are local fixtures.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { offlineProvider } from './support/local-provider.mjs';

const tools = {
  lastSaved: tool({
    kind: ToolKind.Read,
    description: 'Get the last song the current listener saved.',
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ title: z.string() }),
    execute: (_, { context }) => ({ title: context.library.lastSaved() }),
  }),
};

// Script the question and review. The answer comes from the actual tool result.
const provider = offlineProvider('lastSaved', prompt => {
  const last = prompt.at(-1);
  if (last.role !== 'tool') {
    return { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: 'lastSaved', input: '{}' };
  }
  const value = last.content[0].output.value;
  return { type: 'text', text: (value.retainedFields ?? value).title };
});
const agent = createAgent({ model: aiSdk(provider), tools });
const mcp = createMcpServer({ name: 'music', version: '1.0.0', tools });

const listeners = [
  { name: 'Mia', library: { lastSaved: () => 'Midnight Train' } },
  { name: 'Leo', library: { lastSaved: () => 'Paper Planes' } },
];

for (const { name, library } of listeners) {
  // In production, resolve the library from each authenticated request.
  const access = { context: { library }, allowedTools: ['lastSaved'] };
  const turn = await agent.run('What was the last song I saved?', { ...access, threadId: null });
  if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);

  const client = new Client({ name: 'offline', version: '1.0.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('https://example.com/mcp'), {
        fetch: (url, init) => mcp.handle(new Request(url, init), access),
      }),
    );
    const result = await client.callTool({ name: 'lastSaved', arguments: {} });
    if (result.isError) throw new Error(result.content[0].text);
    console.log(name, '| Chat:', turn.text, '| MCP:', result.structuredContent.title);
  } finally {
    await client.close();
  }
}
