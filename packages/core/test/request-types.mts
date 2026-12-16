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

import { createStructuredAgent, ReplyTool, replyTools, type StructuredProvider } from '@agent-inside/core/structured';
declare const provider: StructuredProvider;
const assistant = createStructuredAgent({
  provider,
  compaction,
  models: { routine: 's', reasoning: 'm', advanced: 'l' },
});
const { reply } = await assistant.ask('Hello');
if (!(reply instanceof Response)) reply.message.toUpperCase();
const ask: 'ask_user' = replyTools().ask.name;
const valid: ReplyTool = ReplyTool.Answer;
// @ts-expect-error An unregistered name is not a built-in reply.
const invalid: ReplyTool = 'ask_usr';
const formatted = replyTools({
  descriptions: { [ReplyTool.Answer]: 'Answer' },
  format: (reply) => {
    // @ts-expect-error A built-in text reply never includes actions.
    reply.action;
    return { text: reply.message };
  },
});
const result = await formatted.answer.execute({ name: ReplyTool.Answer, args: { message: 'hi' } }, {});
result?.text.toUpperCase();

import { z } from 'zod';
const lookup = tool({
  kind: 'read',
  description: 'Read stock',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }) => ({ sku, count: 12 }),
});
const shop = createStructuredAgent({
  provider,
  models: { routine: 's', reasoning: 'm', advanced: 'l' },
  tools: { stock: lookup },
});
const stock = (await shop.ask('stock?')).reply;
if (!(stock instanceof Response)) {
  stock.message.toUpperCase();
  // @ts-expect-error The HTTP reply is composed from the evidence.
  stock.count;
}

import { bindRequestHandler, requestPlan } from '../dist/request/index.js';
import { tool } from '@agent-inside/core';
import { defineTerminalTool } from '../dist/tools/terminal.js';
import { handleAssistant } from '@agent-inside/core/experimental/structured';
const models = { routine: 's', reasoning: 'm', advanced: 'l' };
const count = defineTerminalTool('count', 'Current stock', z.strictObject({}), () => ({
  message: '7',
  action: null,
  fields: [],
}));
createStructuredAgent({ provider, models, ...requestPlan({}) });
const metered = createStructuredAgent({
  provider,
  models,
  ...requestPlan({ reads: [count] }),
  budget: { limitTokens: 500_000, usedTokens: 120_000 },
});
const meteredTurn = await metered.startThread().run('Stock?');
meteredTurn.budget?.remainingTokens.toFixed();
meteredTurn.budget?.usedTokens.toFixed();
meteredTurn.budget?.limitTokens.toFixed();
// @ts-expect-error Choose a single reset policy.
createStructuredAgent({ provider, models, budget: { limitTokens: 500_000, monthlyTokens: 100 } });
createStructuredAgent({ provider, models, ...requestPlan({ lookup: { tools: [count] } }) });
declare const request: Request;
handleAssistant(request, {
  provider,
  schema: z.object({ question: z.string() }),
  async configure({ question }) {
    return { message: question, models, ...requestPlan({ controls: [], reads: [count] }) };
  },
});

import type { StructuredThread, StructuredTurnEvent, StructuredTurn, TextReply } from '@agent-inside/core/structured';
const thread: StructuredThread<TextReply> = shop.startThread();
const resumed = shop.resumeThread(thread.id);
const streamed = resumed.runStreamed('Stock?');
const events: AsyncIterable<StructuredTurnEvent<TextReply>> = streamed.events;
const turn: StructuredTurn<TextReply> = await streamed.result;
turn.text.toUpperCase();
turn.reply.message.toUpperCase();
// @ts-expect-error StructuredThread replies do not expose the server-side conversation.
turn.state;

import type { RequestPlan, StructuredAgent, StructuredResult } from '@agent-inside/core/structured';
import type { AssistantHandlerOptions } from '@agent-inside/core/experimental/structured';

type ScreenReply = { message: string; fields: { id: number; value: string }[]; action: number | null };
const handler: AssistantHandlerOptions<{ question: string }, ScreenReply> = {
  provider,
  schema: z.object({ question: z.string() }),
  async configure({ question }): Promise<RequestPlan<ScreenReply> | Response> {
    if (!question) return new Response(null, { status: 400 });
    return { message: question, models, ...requestPlan({ reads: [count] }) };
  },
};
const delivered: Response = await handleAssistant(request, handler);
const screen: StructuredAgent<ScreenReply> = createStructuredAgent<ScreenReply>({
  provider,
  models,
  ...requestPlan({ reads: [count] }),
});
const screenResult: StructuredResult<ScreenReply> = await screen.ask('stock?');
if (!(screenResult.reply instanceof Response)) screenResult.reply.fields.map((field) => field.id);
// @ts-expect-error The provider is supplied by the handler, not the per-request plan.
const invalidPlan: RequestPlan<ScreenReply> = { message: 'stock?', models, provider, ...requestPlan({}) };

import { workersProvider, type JevBinding, type ResponsesBinding } from '@agent-inside/core/cloudflare';
declare const binding: JevBinding & ResponsesBinding;
const preset = workersProvider(binding, 'gw');
createStructuredAgent({ provider: preset, tools: [count] }).startThread();
createStructuredAgent({ provider: preset, models: { advanced: 'other' } }).ask('hello');
// @ts-expect-error A bare connection does not know its tier names.
createStructuredAgent({ provider, tools: [count] });
const endpoint = bindRequestHandler({
  provider: preset,
  schema: z.object({ message: z.string() }),
  tools({ message }) {
    return { message, tools: [{ ...count, read: true }], context: { shop: 'central' } };
  },
});
const preview = await endpoint.plan({ message: 'test' });
if (!(preview instanceof Response)) preview.classification.context?.shop.toUpperCase();
const deliveredScreen: Response = await endpoint.handle(request);
// @ts-expect-error Preview input follows the validated schema.
endpoint.plan({ message: 3 });

const customBody = bindRequestHandler({
  provider: preset,
  schema: z.object({ question: z.string() }),
  tools: ({ question }) => ({ message: question, tools: [count] }),
});
customBody.plan({ question: 'stock?' });
// @ts-expect-error A custom question schema must not lose its required fields.
customBody.plan({});

const actionOptions = {
  kind: 'action' as const,
  description: 'Reserve',
  inputSchema: z.object({}),
  approval: 'required' as const, preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  execute: () => 1,
};
tool(actionOptions);
// @ts-expect-error A terminal tool cannot silently discard an approval policy supplied via a variable.
defineTerminalTool({ ...actionOptions, name: 'reserve' });

const withAuth = { provider: preset, auth: {}, schema: z.object({ message: z.string() }), tools: () => new Response() };
// @ts-expect-error Auth belongs to createAgent, even when supplied via a variable.
bindRequestHandler(withAuth);
const structuredAccess = { provider: preset, auth: {} };
// @ts-expect-error A structured agent cannot enforce an agent session policy.
createStructuredAgent(structuredAccess);
const structuredGrants = { provider: preset, allowedTools: [] };
// @ts-expect-error Supply already authorized operations.
createStructuredAgent(structuredGrants);

const misplacedDelivery = { message: 'red', stream: false, auth: {}, allowedTools: [] };
// @ts-expect-error Delivery cannot change the authorized tools.
assistant.handle(request, misplacedDelivery);
// @ts-expect-error A screen request is authorized by its host.
endpoint.handle(request, misplacedDelivery);

const invalidTurn = { message: 'red', tools: [], auth: {} };
const invalidHandler = { provider: preset, schema: z.object({ message: z.string() }), tools: () => invalidTurn };
// @ts-expect-error A raw handler receives an already authorized catalog.
bindRequestHandler(invalidHandler);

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

import { createReplyCatalog } from '@agent-inside/core/presentation';
const catalog = createReplyCatalog('urn:demo');
const surface = catalog.createSurface([{id:'root', component:'Text', text:'Hello'}]);
const catalogId: 'urn:demo' = surface.createSurface.catalogId;
catalog.presentation<{team:string}>({
  sources:{photo:{component:'Image',description:'Product image'}},
  async read(ids, context) {
    context.team.toUpperCase();
    // @ts-expect-error The resolver only receives the authorized context.
    context.privateField;
    return {values:new Map()};
  },
});
