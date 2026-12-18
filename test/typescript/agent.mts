import * as v from 'valibot';
import { createAgent, createToolCatalog, tool, ToolKind, type Provider, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

declare const provider: Provider;

export const tools = createToolCatalog({
  inventory: {
    scopes: ['inventory.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }, { context }: ToolContext<{ count(sku: string): number }>) => context.count(sku),
    }),
  },
});
export const options = { model: provider, tools };
function onEvent(event: import('@agent-inside/core').AgentEvent) {
  if (event.type === 'tool.completed') {
    event.durationMs.toFixed();
    event.name.toUpperCase();
    // @ts-expect-error Events contain no tool arguments.
    void event.args;
  }
  if (event.type === 'run.completed') {
    event.totalTokens?.toFixed();
    // @ts-expect-error Only the trusted result stream includes the RunResult.
    void event.result;
  }
  // @ts-expect-error Observers cannot change events.
  event.runId = 'changed';
}
export const agent = createAgent(options);
const identity = { scope: ['shop', 'alice'] as const };
const context = { count: (_sku: string) => 12 };
const settings = { ...identity, context };
const turn = await agent.run('stock?', { ...settings, onEvent });
turn.text.toUpperCase();
turn.usage.totalTokens?.toFixed();
// @ts-expect-error The inventory service is required.
agent.run('stock?', { ...settings, context: {} });
createAgent({ model: provider, tools });
// @ts-expect-error There is only one text field.
void turn.output;

import { createAgentClient } from '@agent-inside/core/client';
const endpoint = '/screen';
const replySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stock'), count: z.number() }),
  z.object({ kind: z.literal('ask'), question: z.string() }),
]);
export const screenClient = createAgentClient({ endpoint, replySchema });
const screen = await screenClient.send('stock?');
// @ts-expect-error A Date cannot represent a top-level JSON object.
createAgentClient({ endpoint, replySchema: z.object({}).transform(() => new Date()) });
if (screen.finishReason === 'interrupted') screen.interrupt.summary.toUpperCase();
else if (screen.data.kind === 'stock') screen.data.count.toFixed();
else screen.data.question.toUpperCase();
interface Quote {
  message: string;
}
const quote = v.pipeAsync(
  v.object({ message: v.string() }),
  v.transformAsync(async (reply): Promise<Quote> => reply),
);
const answer = await createAgentClient({ endpoint, replySchema: quote }).send('quote?');
if (answer.finishReason === 'completed') answer.data.message.toUpperCase();
createAgentClient({ endpoint, replySchema: z.union([replySchema, z.object({ usage: z.string() })]) });
createAgentClient({ endpoint, replySchema: z.array(z.string()) });

const typed = agent.runStreamed('count', {
  ...settings,
  limits: { maxSteps: 2 },
  output: z.object({ total: z.number() }),
});
typed.toResponse({ serialize: ({ total }) => ({ count: total }) });
// @ts-expect-error Structured answers require an explicit public projection.
typed.toResponse();
// @ts-expect-error Projection must be synchronous.
typed.toResponse({ serialize: async value => value });
declare const incoming: Request;
agent.runStreamed(incoming, { ...settings }).toResponse();
// @ts-expect-error The host supplies services separately from the request.
agent.run(incoming);
// @ts-expect-error Streaming requires the same service context.
agent.runStreamed(incoming, { ...settings, context: {} });
const checked = await typed.result;
if (checked.finishReason === 'completed') {
  checked.output.total.toFixed();
  // @ts-expect-error No field that was not declared by the schema.
  void checked.output.count;
}
for await (const event of typed.events) {
  if (event.type === 'run.completed' && event.result.finishReason === 'completed') event.result.output.total.toFixed();
}
// @ts-expect-error Model output must be a schema.
agent.run('count', { ...settings, output: { total: 1 } });
// @ts-expect-error Interrupts require a locking store.
createAgent({ model: provider, execution: { interrupts: true, version: '1' } });

import type { ExecutionConfig } from '@agent-inside/core';
const readRecovery: ExecutionConfig = { version: '1', checkpoints: true };
// @ts-expect-error No capability enabled
const inactive: ExecutionConfig = { version: '1', checkpoints: false };
// @ts-expect-error Invalid flag
const invalid: ExecutionConfig = { version: '1', interrupts: true };
void [readRecovery, inactive, invalid];

import { openTranscript } from '@agent-inside/core/context';
// @ts-expect-error A projected transcript has no bound model.
openTranscript([], { project: () => '', compaction: { countTokens: () => 1 } });

declare const threadId: string | undefined;
agent.run('red', { ...settings, threadId });
agent.runStreamed('red', { ...settings, threadId });
const misplaced = { ...settings, maxTokens: 0 };
// @ts-expect-error A top-level cap must not disappear through structural typing.
agent.run('red', misplaced);
const badRegistration = { model: provider, maxSteps: 1 };
// @ts-expect-error The registration cannot own step ceilings.
createAgent(badRegistration);
declare const conversations: Required<import('@agent-inside/core').ThreadStore>;
const storage = { conversations };
const checkpoints = { checkpoints: true, version: '1' } as const;
const interrupts = { version: '1' } as const;
const both = { ...checkpoints, ...interrupts };
const decision = { interruptId: 'i', approved: false };
const shape = { output: z.object({ total: z.number() }) };
const ordinary = agent.startThread(identity);
// @ts-expect-error No durable approval.
ordinary.resume(decision);
// @ts-expect-error No recovery without checkpoints.
ordinary.recover('r');
const action = {
  kind: ToolKind.Action,
  description: 'reserve',
  inputSchema: z.object({}),
  approval: 'required',
  preview: () => ({ summary: 'reserve?', revision: 'v1', changes: {} }),
  execute: () => 1,
} as const;
const protectedOptions = {
  ...options,
  tools: {
    ...tools,
    ...createToolCatalog({ reserve: { tool: tool(action), scopes: ['inventory.read'] } }),
  },
};
const approval = createAgent(protectedOptions).threads(storage, interrupts).startThread(identity);
approval.resume(decision, { context });
approval.run('red', { context, ...shape });
// @ts-expect-error Approval only.
approval.discard('r');
const durable = createAgent(options).threads(storage, checkpoints);
const recovery = durable.resumeThread('t', identity);
recovery.discard('r', { context });
recovery.recover('r', { context });
// @ts-expect-error No approval.
recovery.resume(decision);
// @ts-expect-error Checkpoints only support text.
recovery.run('red', shape);
// @ts-expect-error Same for the agent.
durable.runStreamed('red', { ...settings, ...shape });
const combined = createAgent(protectedOptions).threads(storage, both).startThread(identity);
combined.recover('r', { context });
combined.resume(decision, { context });
combined.discard('r', { context });
// @ts-expect-error Checkpoints only support text.
combined.runStreamed('red', shape);
const plain = {
  model: provider,
  tools: { stock: tool({ kind: ToolKind.Read, description: 'stock', inputSchema: z.object({}), execute: () => 1 }) },
};
const owner = { scope: ['shop'] as const };
// @ts-expect-error No approval configured.
createAgent(plain).startThread().resume(decision);
const manual = createAgent(plain).threads(storage, checkpoints).startThread(owner);
manual.recover('r');
manual.discard('r');
// @ts-expect-error Checkpoints only support text.
manual.runStreamed('red', shape);
// @ts-expect-error No approval configured.
manual.resume(decision);
const all = createAgent({ ...plain, tools: { ...plain.tools, reserve: tool(action) } })
  .threads(storage, both)
  .startThread(owner);
all.resume(decision);
all.recover('r');
const billing = { context, budget: { limitTokens: 100 } };
const typedOptions = { ...billing, ...shape };
const scopeOptions = { ...billing, ...identity };
const threadOptions = { ...billing, threadId: 't' };
const limited = { ...billing, limits: { maxSteps: 2 } };
combined.resume(decision, limited);
combined.recover('r', limited);
combined.discard('r', billing);
all.discard('r', { ...billing });
// @ts-expect-error A resumed action cannot request structured output through a variable.
all.resume(decision, typedOptions);
// @ts-expect-error Recovery only accepts text.
all.recover('r', typedOptions);
// @ts-expect-error Discard cannot request structured output.
all.discard('r', typedOptions);
// @ts-expect-error The thread already owns its scope.
combined.resume(decision, scopeOptions);
// @ts-expect-error The thread already owns its ID.
combined.recover('r', threadOptions);
// @ts-expect-error Discard cannot replace the scope.
combined.discard('r', scopeOptions);
// @ts-expect-error Discard cannot replace the thread ID.
combined.discard('r', threadOptions);
// @ts-expect-error Discard does not run inference.
combined.discard('r', limited);
// @ts-expect-error Checkpoints only support text.
all.run('red', shape);

const misplacedBudget = { limitTokens: 100, maxTokens: 0 };
// @ts-expect-error A cumulative budget cannot swallow invocation limits.
createAgent({ model: provider, budget: misplacedBudget });
// @ts-expect-error Reject variables containing a misplaced limit on each request too.
agent.run('red', { ...settings, budget: misplacedBudget });
agent.run('red', { ...settings, budget: { limitTokens: 100, maxTurnTokens: 10 } });

const adapter = {
  maxTurnTokens: 100,
  maxOutputTokens: 30,
  async reserve() {
    return { reply: new Response() };
  },
};
import { aiSdk } from '@agent-inside/core/ai-sdk';
export const sdkModel = aiSdk('example/model');
declare const useSdk: boolean;
const scopedSdk = createAgent({ ...options, model: useSdk ? sdkModel : provider });
await scopedSdk.run('stock?', { ...settings });
// @ts-expect-error Switching models must preserve the service context.
scopedSdk.run('stock?');
// @ts-expect-error A single SDK model supplies its own tiers.
createAgent({ model: sdkModel, models: { routine: 'another' } });
// @ts-expect-error A direct reviewer cannot be silently discarded.
createAgent({ model: sdkModel, reviewer: provider });
createAgent({ model: aiSdk((await import('@agent-inside/core/vercel')).vercelGateway('test')) }).run('hi', {
  budget: adapter,
});
const reserved = { ...adapter, maxTokens: 0 };
const preset = (await import('@agent-inside/core/vercel')).vercelGateway('test');
// @ts-expect-error A reservation must not shadow per-invocation limits.
createAgent({ model: aiSdk(preset) }).run('hi', { budget: reserved });
// @ts-expect-error Nested limits are misplaced even with a custom reserve callback.
createAgent({ model: aiSdk(preset) }).run('hi', { budget: { ...adapter, limits: { maxSteps: 2 } } });

export function forwarded(options: import('@agent-inside/core').AgentOptions) {
  const agent = createAgent(options);
  agent.run('red');
  return agent.run('red', { scope: ['shop'] });
}

import { monthlyBudget } from '@agent-inside/core';
const staleSettings = { model: provider, onUsage() {} };
// @ts-expect-error Subscribe to run.completed for ledger totals.
createAgent(staleSettings);
const misplacedMonthlyCap = { monthlyTokens: 1000, maxTurnTokens: 100, maxTokens: 0 };
// @ts-expect-error A monthly account cannot set invocation limits.
monthlyBudget(misplacedMonthlyCap);

const entries = {} as const;
export const catalog = createToolCatalog<typeof entries, { id: string }>(entries, {
  async authorize() {},
});
export const access = catalog.access({ id: 'test' });
export function optionsFor(id: string) {
  return { ...catalog.access({ id }), scope: [id] as const };
}
export const operations = catalog.tools;

import type { AgentOf, AgentInput } from '@agent-inside/core';
const injected: AgentOf<typeof options> = agent;
declare const input: AgentInput;
// @ts-expect-error The inferred agent still needs a service context.
injected.run(input);
injected.run(input, { ...settings });
const restored = createAgent(plain).threads(storage, checkpoints);
restored.startThread(owner).recover('run');
// @ts-expect-error A checkpoint-only configuration cannot approve an action.
restored.startThread(owner).resume(decision);

// @ts-expect-error A transcript belongs to a request handler.
createAgent({ model: provider, transcript: {} });
// @ts-expect-error Misspelled ceilings must not silently disappear.
createAgent({ model: provider }).run('hi', { limits: { maxTokens: 2, maxStep: 1 } });
createAgent(plain)
  .startThread(owner)
  .run('stock', {
    context: { inventory: 1 },
    output: z.string(),
  });

const textSettings = settings;
injected.runStreamed(input, textSettings);

const typo = { model: provider, limits: { maxTokens: 100, maxStep: 1 } };
// @ts-expect-error A variable cannot add startup limits through another overload.
createAgent(typo);
const misplacedTranscript = { model: provider, transcript: {} };
// @ts-expect-error Only an HTTP handler accepts a transcript.
createAgent(misplacedTranscript);
// @ts-expect-error Unknown execution keys must not silently select a default TTL.
createAgent(plain).threads(storage, { ...checkpoints, ttl: 1 });
// @ts-expect-error A reservation adapter has no stable recovery account.
restored.run('hi', { ...owner, budget: adapter });
// @ts-expect-error Dependency injection cannot discard the requirement for a trusted owner.
createAgent({ model: provider }).threads(storage) satisfies AgentOf<{ provider: Provider }>;

const projected = await injected.run('stock', { ...settings, ...shape });
if (projected.finishReason === 'completed') {
  // @ts-expect-error Response construction is synchronous.
  projected.toResponse({ serialize: async value => value });
}

// @ts-expect-error Keeping only the factory cannot discard its owner parameter.
createAgent({ model: provider }).threads(storage) satisfies Pick<import('@agent-inside/core').Agent, 'startThread'>;
export function forwardProtected(o: typeof options) {
  return createAgent(o).run('x', { ...settings, ...shape });
}
const invalidAuth = { ...options, execution: { ...checkpoints, ttl: 1 }, storage };
// @ts-expect-error Versioned threads reject the same unknown execution keys.
createAgent(options).threads(storage, invalidAuth.execution);

interface Answer {
  count: number;
}
if (projected.finishReason === 'completed') {
  projected.toResponse({ serialize: ({ total }): Answer => ({ count: total }) });
  projected.toResponse({ serialize: ({ total }) => ({ report: { count: total, optional: undefined } }) });
  // @ts-expect-error A missing array item changes the meaning of a position.
  projected.toResponse({ serialize: () => [undefined] });
  // @ts-expect-error The envelope requires data.
  projected.toResponse({ serialize: () => undefined });
  // @ts-expect-error Nested asynchronous values cannot be serialized either.
  projected.toResponse({ serialize: value => ({ nested: Promise.resolve(value) }) });
}

(await agent.run('red', { ...settings })).threadId satisfies string;
(await agent.runStreamed('red', { ...settings, threadId: null }).result).threadId satisfies null;
const maybeTemporary: { threadId?: null } = {};
// @ts-expect-error An omitted threadId starts a conversation.
(await agent.run('red', { ...settings, ...maybeTemporary })).threadId satisfies null;
// @ts-expect-error A thread always owns its ID.
ordinary.run<null>('red');
// @ts-expect-error Checkpoints need persistent state.
durable.run('red', { ...settings, threadId: null });

import { toStandardJsonSchema } from '@valibot/to-json-schema';
const inventorySchema = v.pipe(
  v.object({ quantity: v.number() }),
  v.transform(value => String(value.quantity)),
);
// @ts-expect-error The validator alone lacks the model schema converter.
agent.run('stock', { ...settings, output: inventorySchema });
const inventoryResult = await agent.run('stock', { ...settings, output: toStandardJsonSchema(inventorySchema) });
if (inventoryResult.finishReason === 'completed') {
  inventoryResult.output.toUpperCase();
  // @ts-expect-error The parsed output has already been transformed.
  void inventoryResult.output.quantity;
}

interface InventoryCount {
  remaining: number;
}
const converted = toStandardJsonSchema(
  v.pipe(
    v.object({ count: v.number() }),
    v.transform(({ count }): InventoryCount => ({ remaining: count })),
  ),
);
const valibotStock = tool({
  kind: ToolKind.Read,
  description: 'stock',
  inputSchema: converted,
  execute(input) {
    // @ts-expect-error Only the transformed value reaches the handler.
    void input.count;
    return input.remaining.toFixed();
  },
});
createAgent({
  model: provider,
  tools: createToolCatalog({ valibotStock: { tool: valibotStock, scopes: ['inventory.read'] } }),
});

const arrayTool = { kind: ToolKind.Read, description: 'list', execute: () => 0 } as const;
// @ts-expect-error Tool inputs must be objects.
tool({ ...arrayTool, inputSchema: z.array(z.number()) });
// @ts-expect-error Handlers also require object-shaped results after validation.
tool({ ...arrayTool, inputSchema: z.object({ n: z.number() }).transform(({ n }) => [n]) });

import { createBudget } from '@agent-inside/core';
const dailyBudget = createBudget({ limits: [{ metric: 'tokens', period: 'day', reserve: 10, limit: 100 }] });
approval.run('reserve', { context, budget: dailyBudget });
const { approval: omittedApproval, ...withoutApproval } = dailyBudget;
// @ts-expect-error Custom reservations with interrupts must authorize resumed dispatches.
approval.run('reserve', { context, budget: withoutApproval });

import { asTool } from '@agent-inside/core';
const publicLookup = tool({
  kind: ToolKind.Read,
  description: 'Public lookup',
  inputSchema: z.object({ sku: z.string() }),
  execute: ({ sku }) => ({ sku }),
});
const childOptions = { model: provider, tools: { stock: publicLookup } };
export const delegate = asTool(createAgent(childOptions), { description: 'Look up stock' });
const parent = createAgent({ model: provider, tools: { delegate } });
parent.run('Check stock');
// @ts-expect-error No nested delegation.
asTool(parent, { description: 'Again' });
// @ts-expect-error The parent owns the reservation.
asTool(createAgent({ ...childOptions, budget: dailyBudget }), { description: 'Separate budget' });
// @ts-expect-error Writes cannot be delegated as reads.
asTool(createAgent({ model: provider, tools: { reserve: tool(action) } }), { description: 'Reserve' });
// @ts-expect-error An empty catalog cannot act as a delegated reader.
asTool(createAgent({ model: provider, tools: {} }), { description: 'Empty' });
declare const optionalBudget: { budget?: typeof dailyBudget };
// @ts-expect-error A separate budget may be present at runtime.
asTool(createAgent({ ...childOptions, ...optionalBudget }), { description: 'Ambiguous' });
// @ts-expect-error Delegation requires a non-durable parent.
createAgent({ model: provider, tools: { delegate } }).threads(storage, checkpoints);
const writer = createAgent({ model: provider, tools: { reserve: tool(action) } });
export const reserve = asTool(writer, { action: 'reserve', description: 'Reserve' });
// @ts-expect-error A child action must be selected by name.
asTool(writer, { action: 'cancel', description: 'Cancel' });
// @ts-expect-error Delegated writes require a durable parent.
createAgent({ model: provider, tools: { reserve } }).run('reserve');
createAgent({ model: provider, tools: { reserve } }).threads(storage, interrupts);
// @ts-expect-error Only a single action may be delegated.
asTool(createAgent({ model: provider, tools: { reserve: tool(action), other: tool(action) } }), {
  action: 'reserve',
  description: 'Reserve',
});
// @ts-expect-error A parent cannot rename the persisted child command.
createAgent({ model: provider, tools: { other: reserve } }).threads(storage, interrupts);

const tiered = aiSdk(preset, { routine: 'example/small' });
createAgent({ model: tiered }).run('hi', { budget: adapter });
const tieredProtected = createAgent({ ...options, model: tiered });
await tieredProtected.run('stock?', { ...settings });
// @ts-expect-error Adapter selection must not make the service context optional.
tieredProtected.run('stock?');
// @ts-expect-error A connected model already owns its tiers.
createAgent({ model: tiered, models: { advanced: 'other' } });

const stockChoices = createAgent({
  model: provider,

  tools: {
    stock: tool({
      kind: ToolKind.Read,
      description: 'Read stock',
      inputSchema: z.object({}),
      execute: (_, { context }: ToolContext<{ shop: string }>) => context.shop,
    }),
  },
});
stockChoices.run('Stock?', { context: { shop: 'a' } });
// @ts-expect-error A reply with private services still needs its context.
stockChoices.run('Stock?');
// @ts-expect-error Streaming on a thread must use the same context.
stockChoices.startThread().runStreamed('Stock?', { context: { shop: 42 } });

const oldRequest = { model: tiered, request: z.object({ message: z.string() }) };
const oldReplies = { model: tiered, replies: {} };
// @ts-expect-error The host validates custom requests.
createAgent(oldRequest);
// @ts-expect-error Typed output is selected on the run.
createAgent(oldReplies);
// @ts-expect-error Choose tiers on the connection.
createAgent({ model: tiered, models: tiered.models });
// @ts-expect-error Use the run calendar.
createAgent({ model: tiered, timeZone: 'Asia/Tokyo' });
// @ts-expect-error Search in the application.
createAgent({ model: tiered, recall: {} });
// @ts-expect-error History packing is internal.
createAgent({ model: tiered, contextBytes: 8192 });
// @ts-expect-error Inventory HTTP calls require a service context.
agent.handle(incoming);
agent.handle(incoming, { ...settings });

agent.run('stock', { ...identity, context: async () => context, budget: { limitTokens: context.count('credits') } });
// @ts-expect-error A refreshed context must provide the same services.
agent.run('stock', { ...identity, context: async () => ({}) });
