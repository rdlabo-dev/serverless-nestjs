import { ToolKind, tool } from '@agent-inside/core';
import { createAgent, reservedTokens, type Provider } from '@agent-inside/core';
import { ReplyTool } from '@agent-inside/core/structured';
declare const provider: Provider;
const assistant = createAgent({ model: provider, tools: {} });
declare const account: Parameters<typeof reservedTokens<string>>[0];
await assistant.run('Hello', { budget: reservedTokens(account) });
// @ts-expect-error Choose a fixed reservation or an estimate.
reservedTokens({ ...account, maxTurnTokens: 20, maxOutputTokens: 10 });
const resultTurn = await assistant.run('Hello');
resultTurn.text.toUpperCase();
ReplyTool.Answer satisfies ReplyTool;
// @ts-expect-error An unregistered name is not a built-in reply.
'ask_usr' satisfies ReplyTool;
import { z } from 'zod';
const lookup = tool({
  kind: ToolKind.Read,
  description: 'Read stock',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }) => ({ sku, count: 12 }),
});
const shop = createAgent({ model: provider, tools: { stock: lookup } });
const stock = await shop.run('stock?');
stock.text.toUpperCase();
// @ts-expect-error Raw evidence is not a response field.
void stock.count;

const { screenStep } = await import('@agent-inside/core/context/schema');
const typed = await assistant.run('stock?', { output: screenStep() });
if (typed.finishReason === 'completed') typed.output.fields.map(field => field.id);
const oldOptions = { model: provider, tools: {}, replies: { budget: { limitTokens: 100 } } };
// @ts-expect-error Reply settings cannot override the ordinary agent.
createAgent(oldOptions);
// @ts-expect-error Request bodies are validated in the host.
createAgent({ model: provider, tools: {}, request: z.object({ message: z.string() }) });
// @ts-expect-error The host cannot inject permissions into a turn.
assistant.run('red', { allowedTools: [] });

import { transcriptFormat } from '@agent-inside/core/context';
// @ts-expect-error A compaction byte threshold must be numeric.
const _invalidBytes: NonNullable<Parameters<typeof transcriptFormat>[0]['compaction']> = { bytes: '8192' };
const dialogueTurn = transcriptFormat({
  compaction: { turns: 12, bytes: 8192 },
  tags: { user: 'Q ', assistant: 'A ' },
  maxTextLength: 100,
  metadata: () => ({}),
  facts: () => ({}),
}).openTurn([], 'test', { date: String });
dialogueTurn.request({ controls: ['a'] }, { maxBytes: 1024, trimTail: 'controls' });
// @ts-expect-error The current question cannot be removed for space.
dialogueTurn.request({}, { maxBytes: 20, trimTail: 'messages' });
// @ts-expect-error Evidence indices belong to the dialogue.
dialogueTurn.request({}, { maxBytes: 20, trimTail: 'observations' });

// @ts-expect-error TypeScript callers must use ToolKind.Read.
tool({ kind: 'read', description: 'Count', inputSchema: z.object({}), execute: () => 1 });
