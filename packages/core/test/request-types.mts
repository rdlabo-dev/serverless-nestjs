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

import { createResponseAssistant, ReplyTool, replyTools, type StructuredProvider } from '@agent-inside/core/structured';
declare const provider: StructuredProvider;
const assistant = createResponseAssistant({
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

import { defineRead } from '@agent-inside/core/structured';
import { z } from 'zod';
const lookup = defineRead('stock', 'Read stock', z.strictObject({ sku: z.string() }), ({ sku }) => ({
  sku,
  count: 12,
}));
const shop = createResponseAssistant({
  provider,
  models: { routine: 's', reasoning: 'm', advanced: 'l' },
  tools: [lookup],
});
const stock = (await shop.ask('stock?')).reply;
if (!(stock instanceof Response)) {
  stock.message.toUpperCase();
  // @ts-expect-error The HTTP reply is composed from the evidence.
  stock.count;
}

import { createScreenAssistant, screenPlan } from '@agent-inside/core/screen';
import { defineTool, defineTerminalTool, handleAssistant } from '@agent-inside/core/structured';
const models = { routine: 's', reasoning: 'm', advanced: 'l' };
const count = defineTerminalTool('count', 'Current stock', z.strictObject({}), () => ({
  message: '7',
  action: null,
  fields: [],
}));
createResponseAssistant({ provider, models, ...screenPlan({}) });
const metered = createResponseAssistant({
  provider,
  models,
  ...screenPlan({ reads: [count] }),
  budget: { limitTokens: 500_000, usedTokens: 120_000 },
});
const meteredTurn = await metered.startThread().run('Stock?');
meteredTurn.budget?.remaining.toFixed();
meteredTurn.budget?.usedTokens.toFixed();
meteredTurn.budget?.limitTokens.toFixed();
// @ts-expect-error Choose a single reset policy.
createResponseAssistant({ provider, models, budget: { limitTokens: 500_000, monthlyTokens: 100 } });
createResponseAssistant({ provider, models, ...screenPlan({ lookup: { tools: [count] } }) });
declare const request: Request;
handleAssistant(request, {
  provider,
  schema: z.object({ question: z.string() }),
  async configure({ question }) {
    return { message: question, models, ...screenPlan({ controls: [], reads: [count] }) };
  },
});

import type { Thread, ThreadEvent, ThreadTurn, TextReply } from '@agent-inside/core/structured';
const thread: Thread<TextReply> = shop.startThread();
const resumed = shop.resumeThread(thread.id);
const streamed = resumed.runStreamed('Stock?');
const events: AsyncIterable<ThreadEvent<TextReply>> = streamed.events;
const turn: ThreadTurn<TextReply> = await streamed.result;
turn.finalResponse.toUpperCase();
turn.reply.message.toUpperCase();
// @ts-expect-error Thread replies do not expose the server-side conversation.
turn.state;

import type {
  RequestPlan,
  AssistantHandlerOptions,
  StructuredAssistant,
  StructuredResult,
} from '@agent-inside/core/structured';

type ScreenReply = { message: string; fields: { id: number; value: string }[]; action: number | null };
const handler: AssistantHandlerOptions<{ question: string }, ScreenReply> = {
  provider,
  schema: z.object({ question: z.string() }),
  async configure({ question }): Promise<RequestPlan<ScreenReply> | Response> {
    if (!question) return new Response(null, { status: 400 });
    return { message: question, models, ...screenPlan({ reads: [count] }) };
  },
};
const delivered: Response = await handleAssistant(request, handler);
const screen: StructuredAssistant<ScreenReply> = createResponseAssistant<ScreenReply>({
  provider,
  models,
  ...screenPlan({ reads: [count] }),
});
const screenResult: StructuredResult<ScreenReply> = await screen.ask('stock?');
if (!(screenResult.reply instanceof Response)) screenResult.reply.fields.map((field) => field.id);
// @ts-expect-error The provider is supplied by the handler, not the per-request plan.
const invalidPlan: RequestPlan<ScreenReply> = { message: 'stock?', models, provider, ...screenPlan({}) };

import { workersProvider, type JevBinding, type ResponsesBinding } from '@agent-inside/core/cloudflare';
declare const binding: JevBinding & ResponsesBinding;
const preset = workersProvider(binding, 'gw');
createResponseAssistant({ provider: preset, tools: [count] }).startThread();
createResponseAssistant({ provider: preset, models: { advanced: 'other' } }).ask('hello');
// @ts-expect-error A bare connection does not know its tier names.
createResponseAssistant({ provider, tools: [count] });
const endpoint = createScreenAssistant({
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

const customBody = createScreenAssistant({
  provider: preset,
  schema: z.object({ question: z.string() }),
  tools: ({ question }) => ({ message: question, tools: [count] }),
});
customBody.plan({ question: 'stock?' });
// @ts-expect-error A custom question schema must not lose its required fields.
customBody.plan({});

const actionOptions = {
  kind: 'action' as const,
  name: 'reserve',
  description: 'Reserve',
  inputSchema: z.object({}),
  approve: () => false,
  execute: () => 1,
};
defineTool(actionOptions);
// @ts-expect-error A terminal tool cannot silently discard an approval policy supplied via a variable.
defineTerminalTool(actionOptions);
