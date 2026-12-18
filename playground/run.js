import { createAgent } from '@agent-inside/core/ai-sdk';
import { createMcpServer } from '@agent-inside/mcp';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { tables } from './tables.js';

const tools = { tables };

export async function run(guests, question) {
  const args = { guests };
  const trace = { reviews: [] };
  const model = {
    specificationVersion: 'v3', provider: 'local', modelId: 'mock', supportedUrls: {},
    async doGenerate({ prompt, tools }) {
      const last = prompt.at(-1);
      const done = last.role === 'tool';
      let part;
      if (done) {
        trace.result = last.content[0].output.value;
        part = { type: 'text', text: trace.result.length
          ? 'For a party of ' + guests + ', we have tables available at ' + trace.result.join(' or ') + ' tonight.'
          : 'No tables are available for ' + guests + ' tonight.' };
      } else {
        trace.model = tools;
        part = { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: 'tables', input: JSON.stringify(args) };
      }
      return {
        content: [part], finishReason: { unified: done ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } }, warnings: [],
      };
    },
  };
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  const provider = {
    models: { routine: model, reasoning: model, advanced: model },
    async jev({ state, questions }) {
      if (questions.difficulty) return { tokens: 1, answers: { difficulty: choice('routine'), read: choice('tables') } };
      trace.reviews.push({ state, questions });
      return { tokens: 1, answers: { review: choice('accept') } };
    },
  };
  const reply = await createAgent({ provider, tools }).run(question);
  if (reply.finishReason !== 'completed') throw Error(reply.errorCode || reply.finishReason);
  const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
  const client = new Client({ name: 'playground', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('https://example.com/mcp'), {
      fetch: (url, init) => mcp.handle(new Request(url, init), { context: {}, allowedTools: ['tables'] }),
    }));
    trace.list = await client.listTools();
    trace.call = await client.callTool({ name: 'tables', arguments: args });
    return { ...trace, answer: reply.text, args };
  } finally {
    await client.close();
  }
}
