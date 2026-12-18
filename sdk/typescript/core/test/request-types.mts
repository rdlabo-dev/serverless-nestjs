import { ToolKind, tool } from '@agent-inside/core';
import { packWithMemory, planCompaction, type CompactionOptions } from '@agent-inside/core/context';

const compaction: CompactionOptions = { turns: 12, bytes: 8192 };
planCompaction([], undefined, { compaction });
// @ts-expect-error Thresholds use numbers, including when sourced from environment variables.
planCompaction([], undefined, { compaction: { bytes: '8192' } });

const body = { tags: ['x'], point: [1, 2] as const, required: ['x'] as [string, ...string[]] };
packWithMemory(body, { maxBytes: 128, trimTail: 'tags' });
// @ts-expect-error A fixed tuple promises both coordinates.
packWithMemory(body, { maxBytes: 128, trimTail: 'point' });
// @ts-expect-error A variadic tuple can still require its first element.
packWithMemory(body, { maxBytes: 128, trimTail: 'required' });

import { createAgent } from '@agent-inside/core';
import { ReplyTool, replyTools, type StructuredProvider } from '@agent-inside/core/structured';
declare const provider: StructuredProvider;
const assistant = createAgent({
  model: provider,
  replies: {},
  models: { routine: 's', reasoning: 'm', advanced: 'l' },
});
const { reply } = await assistant.run('Hello');
if (!(reply instanceof Response)) reply.message.toUpperCase();
replyTools().ask.name satisfies 'ask_user';
ReplyTool.Answer satisfies ReplyTool;
// @ts-expect-error An unregistered name is not a built-in reply.
'ask_usr' satisfies ReplyTool;
const formatted = replyTools({
  descriptions: { [ReplyTool.Answer]: 'Answer' },
  format(reply) {
    // @ts-expect-error A built-in text reply never includes actions.
    void reply.action;
    return { text: reply.message };
  },
});
const result = await formatted.answer.execute({ name: ReplyTool.Answer, args: { message: 'hi' } }, {});
result?.text.toUpperCase();

import { z } from 'zod';
const lookup = tool({
  kind: ToolKind.Read,
  description: 'Read stock',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }) => ({ sku, count: 12 }),
});
const shop = createAgent({
  model: provider,
  replies: {},
  models: { routine: 's', reasoning: 'm', advanced: 'l' },
  tools: { stock: lookup },
});
const stock = (await shop.run('stock?')).reply;
if (!(stock instanceof Response)) {
  stock.message.toUpperCase();
  // @ts-expect-error The HTTP reply is composed from the evidence.
  void stock.count;
}

import { requestPlan } from '../dist/request/plan.js';
import { defineTerminalTool } from '../dist/tools/terminal.js';

const models = { routine: 's', reasoning: 'm', advanced: 'l' };
const count = defineTerminalTool('count', 'Current stock', z.strictObject({}), () => ({
  message: '7',
  action: null,
  fields: [],
}));
const { tools, instructions } = requestPlan({ reads: [count] });
const metered = createAgent<ScreenReply>({
  model: provider,
  models,
  tools,
  ...(instructions && { instructions }),
  replies: { budget: { limitTokens: 500_000, usedTokens: 120_000 } },
});
const meteredTurn = await metered.startThread().run('Stock?');
meteredTurn.budget?.remainingTokens.toFixed();
meteredTurn.budget?.usedTokens.toFixed();
meteredTurn.budget?.limitTokens.toFixed();
// @ts-expect-error Choose a single reset policy.
createAgent({ model: provider, models, replies: { budget: { limitTokens: 500_000, monthlyTokens: 100 } } });
const custom = createAgent<{ text: string }>({
  model: provider,
  models,
  tools: formatted.tools,
  replies: {},
});
const customReply = (await custom.run('Hello')).reply;
if (!(customReply instanceof Response)) customReply.text.toUpperCase();
declare const request: Request;
import type { StructuredThread, StructuredTurnEvent, StructuredTurn, TextReply } from '@agent-inside/core/structured';
const thread: StructuredThread<TextReply> = shop.startThread();
const resumed = shop.resumeThread(thread.id);
const streamed = resumed.runStreamed('Stock?');
streamed.events satisfies AsyncIterable<StructuredTurnEvent<TextReply>>;
const turn: StructuredTurn<TextReply> = await streamed.result;
turn.text.toUpperCase();
turn.reply.message.toUpperCase();
// @ts-expect-error StructuredThread replies do not expose the server-side conversation.
void turn.state;

import type { StructuredResult } from '@agent-inside/core/structured';

type ScreenReply = { message: string; fields: { id: number; value: string }[]; action: number | null };
const screenResult: StructuredResult<ScreenReply> = await metered.run('stock?');
if (!(screenResult.reply instanceof Response)) screenResult.reply.fields.map(field => field.id);
import { workersProvider, type JevBinding, type ResponsesBinding } from '@agent-inside/core/cloudflare';
declare const binding: JevBinding & ResponsesBinding;
const preset = workersProvider(binding, 'gw');
createAgent({ model: preset, replies: {}, tools: [count] }).startThread();
createAgent({ model: preset, replies: {}, models: { advanced: 'other' } }).run('hello');
// @ts-expect-error A bare connection does not know its tier names.
createAgent({ model: provider, replies: {}, tools: [count] });
const endpoint = createAgent({ model: preset, tools: {}, request: z.object({ message: z.string() }) });
const injected = { budget: { limitTokens: 20 }, prepare: () => ({ tools: [] }) };
// @ts-expect-error Reply settings cannot replace the registered tools.
createAgent({ model: preset, tools: [count], replies: injected });
const preview = await endpoint.plan({ message: 'test' });
// @ts-expect-error A screen has no classifier payload supplied by the host.
if (!(preview instanceof Response)) preview.classification.context?.shop.toUpperCase();
// @ts-expect-error Selection is derived from authorized tools.
createAgent({ model: preset, tools: [count], replies: { required: 'count' } });
(await endpoint.handle(request)) satisfies Response;
// @ts-expect-error Preview input follows the validated schema.
endpoint.plan({ message: 3 });

const customBody = createAgent({
  model: preset,
  tools: {},
  request: z.object({ question: z.string() }).transform(({ question }) => ({ message: question })),
});
customBody.plan({ question: 'stock?' });
// @ts-expect-error A custom question schema must not lose its required fields.
customBody.plan({});

const actionOptions = {
  kind: ToolKind.Action as const,
  description: 'Reserve',
  inputSchema: z.object({}),
  approval: 'required' as const,
  preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  execute: () => 1,
};
tool(actionOptions);
// @ts-expect-error A terminal tool cannot silently discard an approval policy supplied via a variable.
defineTerminalTool({ ...actionOptions, name: 'reserve' });

const withAuth = { model: preset, tools: {}, request: z.object({ message: z.string() }), auth: {} };
// @ts-expect-error The host authorizes a screen.
createAgent(withAuth);
const structuredAccess = { model: preset, replies: {}, auth: {} };
// @ts-expect-error A structured agent cannot enforce an agent session policy.
createAgent(structuredAccess);
const structuredGrants = { model: preset, replies: {}, allowedTools: [] };
// @ts-expect-error Supply already authorized operations.
createAgent(structuredGrants);

const misplacedDelivery = { message: 'red', stream: false, auth: {}, allowedTools: [] };
// @ts-expect-error Delivery cannot change the authorized tools.
assistant.handle(request, misplacedDelivery);
// @ts-expect-error A screen request is authorized by its host.
endpoint.handle(request, misplacedDelivery);

// @ts-expect-error No grants on a host call.
endpoint.plan({ message: 'red' }, { auth: {} });

const invalidCeiling = { scope: ['user'], limits: { maxTokens: 0 } };
// @ts-expect-error Structured plans own invocation ceilings.
assistant.thread(invalidCeiling);
const misplacedBudget = { stream: true, budget: { limitTokens: 0 } };
// @ts-expect-error Delivery cannot own the budget.
assistant.handle(new Request('https://example.test'), misplacedBudget);

import { transcriptFormat } from '@agent-inside/core/context';
const dialogueTurn = transcriptFormat({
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
