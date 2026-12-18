import * as v from 'valibot';
import { createAuth, type Principal } from '@agent-inside/auth';
import {
  createAgent,
  createToolCatalog,
  definePermissions,
  tool,
  ToolKind,
  type AuthenticatedAgentOptions,
  type Provider,
  type ToolContext,
} from '@agent-inside/core';
import { z } from 'zod';

declare const provider: Provider;
const permissions = definePermissions({ Read: 'inventory.read' });
export const tools = createToolCatalog({
  inventory: {
    permissions: ['inventory.read'],
    tool: tool({
      kind: ToolKind.Read,
      description: 'Look up stock',
      inputSchema: z.object({ sku: z.string() }),
      execute: ({ sku }, { context }: ToolContext<{ count(sku: string): number }>) => context.count(sku),
    }),
  },
});
export const auth = createAuth({
  permissions,
  authorize: async () => ({
    permissions: ['inventory.read'],
    accessVersion: '1',
    context: { count: (_sku: string) => 12 },
  }),
});
export const options = {
  model: provider,
  tools,
  auth,
  onEvent(event) {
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
  },
} satisfies AuthenticatedAgentOptions<typeof tools, Principal>;
export const agent = createAgent(options);
declare const principal: Principal;
const turn = await agent.run('stock?', { principal });
turn.text.toUpperCase();
turn.usage.totalTokens?.toFixed();
// @ts-expect-error A caller cannot replace the authenticated services.
agent.run('stock?', { principal, context: {} });
// @ts-expect-error Protected operations need an authorizer.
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
  principal,
  limits: { maxSteps: 2 },
  output: z.object({ total: z.number() }),
});
typed.toResponse({ serialize: ({ total }) => ({ count: total }) });
// @ts-expect-error Structured answers require an explicit public projection.
typed.toResponse();
// @ts-expect-error Projection must be synchronous.
typed.toResponse({ serialize: async value => value });
declare const incoming: Request;
agent.runStreamed(incoming, { principal }).toResponse();
// @ts-expect-error Requests cannot supply their own principal.
agent.run(incoming);
// @ts-expect-error The authorization policy owns context.
agent.runStreamed(incoming, { principal, context: {} });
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
agent.run('count', { principal, output: { total: 1 } });
// @ts-expect-error Interrupts require a locking store.
createAgent({ model: provider, execution: { interrupts: true, version: '1' } });

import type { ExecutionConfig } from '@agent-inside/core';
const readRecovery: ExecutionConfig = { version: '1', checkpoints: true };
// @ts-expect-error No capability enabled
const inactive: ExecutionConfig = { version: '1', checkpoints: false };
// @ts-expect-error Invalid flag
const invalid: ExecutionConfig = { version: '1', interrupts: true, checkpoints: 'yes' };
void [readRecovery, inactive, invalid];

import { openTranscript } from '@agent-inside/core/context';
// @ts-expect-error A projected transcript has no bound model.
openTranscript([], { project: () => '', compaction: { countTokens: () => 1 } });

declare const threadId: string | undefined;
agent.run('red', { principal, threadId });
agent.runStreamed('red', { principal, threadId });
const misplaced = { principal, maxTokens: 0 };
// @ts-expect-error A top-level cap must not disappear through structural typing.
agent.run('red', misplaced);
const badRegistration = { model: provider, maxSteps: 1 };
// @ts-expect-error Startup limits belong in limits too.
createAgent(badRegistration);
declare const conversations: Required<import('@agent-inside/core').ThreadStore>;
const storage = { conversations };
const checkpoints = { checkpoints: true, version: '1' } as const;
const interrupts = { interrupts: true, version: '1' } as const;
const both = { ...checkpoints, ...interrupts };
const decision = { interruptId: 'i', approved: false };
const shape = { output: z.object({ total: z.number() }) };
const ordinary = agent.startThread({ principal });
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
  tools: { ...tools, ...createToolCatalog({ reserve: { tool: tool(action), permissions: ['inventory.read'] } }) },
};
const approval = createAgent({ ...protectedOptions, storage, execution: interrupts }).startThread({ principal });
approval.resume(decision);
approval.run('red', shape);
// @ts-expect-error Approval only.
approval.discard('r');
const durable = createAgent({ ...options, storage, execution: checkpoints });
const recovery = durable.resumeThread('t', { principal });
recovery.discard('r');
recovery.recover('r');
// @ts-expect-error No approval.
recovery.resume(decision);
// @ts-expect-error Checkpoints only support text.
recovery.run('red', shape);
// @ts-expect-error Same for the agent.
durable.runStreamed('red', { principal, ...shape });
const combined = createAgent({ ...protectedOptions, storage, execution: both }).startThread({ principal });
combined.recover('r');
combined.resume(decision);
combined.discard('r');
// @ts-expect-error Checkpoints only support text.
combined.runStreamed('red', shape);
const plain = {
  model: provider,
  storage,
  tools: { stock: tool({ kind: ToolKind.Read, description: 'stock', inputSchema: z.object({}), execute: () => 1 }) },
};
const owner = { scope: ['shop'] as const };
// @ts-expect-error No approval configured.
createAgent(plain).startThread().resume(decision);
const manual = createAgent({ ...plain, execution: checkpoints }).startThread(owner);
manual.recover('r');
manual.discard('r');
// @ts-expect-error Checkpoints only support text.
manual.runStreamed('red', shape);
// @ts-expect-error No approval configured.
manual.resume(decision);
const all = createAgent({ ...plain, tools: { ...plain.tools, reserve: tool(action) }, execution: both }).startThread(
  owner,
);
all.resume(decision);
all.recover('r');
const billing = { budget: { limitTokens: 100 } };
const typedOptions = { ...billing, ...shape };
const principalOptions = { ...billing, principal };
const threadOptions = { ...billing, threadId: 't' };
const limited = { ...billing, limits: { maxSteps: 2 } };
combined.resume(decision, limited);
combined.recover('r', limited);
combined.discard('r', billing);
all.discard('r', { ...billing, allowedTools: ['stock'] });
// @ts-expect-error A resumed action cannot request structured output through a variable.
all.resume(decision, typedOptions);
// @ts-expect-error Recovery only accepts text.
all.recover('r', typedOptions);
// @ts-expect-error Discard cannot request structured output.
all.discard('r', typedOptions);
// @ts-expect-error The thread already owns its principal.
combined.resume(decision, principalOptions);
// @ts-expect-error The thread already owns its ID.
combined.recover('r', threadOptions);
// @ts-expect-error Discard cannot replace the principal.
combined.discard('r', principalOptions);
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
agent.run('red', { principal, budget: misplacedBudget });
agent.run('red', { principal, budget: { limitTokens: 100, maxTurnTokens: 10 } });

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
await scopedSdk.run('stock?', { principal });
// @ts-expect-error Switching models must preserve the authenticated principal.
scopedSdk.run('stock?');
// @ts-expect-error A single SDK model supplies its own tiers.
createAgent({ model: sdkModel, models: { routine: 'another' } });
// @ts-expect-error A direct reviewer cannot be silently discarded.
createAgent({ model: sdkModel, reviewer: provider });
createAgent({ model: aiSdk((await import('@agent-inside/core/vercel')).vercelGateway('test')), budget: adapter });
const reserved = { ...adapter, maxTokens: 0 };
const preset = (await import('@agent-inside/core/vercel')).vercelGateway('test');
// @ts-expect-error A reservation must not shadow per-invocation limits.
createAgent({ model: aiSdk(preset), budget: reserved });
// @ts-expect-error Nested limits are misplaced even with a custom reserve callback.
createAgent({ model: aiSdk(preset), budget: { ...adapter, limits: { maxSteps: 2 } } });

export function forwarded(options: import('@agent-inside/core').AgentOptions) {
  const agent = createAgent(options);
  // @ts-expect-error An unknown execution configuration may require scoped storage.
  agent.run('red');
  return agent.run('red', { scope: ['shop'] });
}

import { monthlyBudget } from '@agent-inside/core';
const staleSettings = { model: provider, onUsage: () => {} };
// @ts-expect-error Subscribe to run.completed for ledger totals.
createAgent(staleSettings);
const misplacedMonthlyCap = { monthlyTokens: 1000, maxTurnTokens: 100, maxTokens: 0 };
// @ts-expect-error A monthly account cannot set invocation limits.
monthlyBudget(misplacedMonthlyCap);

const entries = {} as const;
export const catalog = createToolCatalog<typeof entries, { id: string }>(entries, {
  visible: () => true,
  authorize: async () => {},
});
export const access = catalog.access({ id: 'test' });
export const optionsFor = (id: string) => ({ ...catalog.access({ id }), scope: [id] as const });
export const operations = catalog.tools;

import type { AgentOf, AgentInput } from '@agent-inside/core';
const injected: AgentOf<typeof options> = agent;
declare const input: AgentInput;
// @ts-expect-error The inferred agent still needs a principal.
injected.run(input);
injected.run(input, { principal });
const recoverable = { ...plain, execution: checkpoints };
const restored: AgentOf<typeof recoverable> = createAgent(recoverable);
restored.startThread(owner).recover('run');
// @ts-expect-error A checkpoint-only configuration cannot approve an action.
restored.startThread(owner).resume(decision);

// @ts-expect-error A transcript belongs to a request handler.
createAgent({ model: provider, transcript: {} });
// @ts-expect-error Misspelled ceilings must not silently disappear.
createAgent({ model: provider, limits: { maxTokens: 2, maxStep: 1 } });
createAgent(plain)
  .startThread(owner)
  .run('stock', {
    context: { inventory: 1 },
    output: z.string(),
  });

const textSettings: import('@agent-inside/core').AuthenticatedRunOptions<Principal> = { principal };
injected.runStreamed(input, textSettings);

const typo = { model: provider, limits: { maxTokens: 100, maxStep: 1 } };
// @ts-expect-error A variable cannot bypass limit validation through another overload.
createAgent(typo);
const misplacedTranscript = { model: provider, transcript: {} };
// @ts-expect-error Only an HTTP handler accepts a transcript.
createAgent(misplacedTranscript);
// @ts-expect-error Unknown execution keys must not silently select a default TTL.
createAgent({ ...plain, execution: { ...checkpoints, ttl: 1 } });
// @ts-expect-error A reservation adapter has no stable recovery account.
createAgent({ ...plain, model: preset, execution: checkpoints, budget: adapter });
// @ts-expect-error Dependency injection cannot discard the requirement for a trusted owner.
createAgent({ model: provider, storage }) satisfies AgentOf<{ provider: Provider }>;

const projected = await injected.run('stock', { principal, ...shape });
if (projected.finishReason === 'completed') {
  // @ts-expect-error Response construction is synchronous.
  projected.toResponse({ serialize: async value => value });
}

// @ts-expect-error Keeping only the factory cannot discard its owner parameter.
createAgent({ model: provider, storage }) satisfies Pick<import('@agent-inside/core').Agent, 'startThread'>;
export function forwardProtected(o: AuthenticatedAgentOptions<typeof tools, Principal>) {
  // @ts-expect-error The forwarded registration could enable checkpoints.
  return createAgent(o).run('x', { principal, ...shape });
}
const invalidAuth = { ...options, execution: { ...checkpoints, ttl: 1 }, storage };
// @ts-expect-error Authenticated configurations reject the same unknown execution keys.
createAgent(invalidAuth);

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

(await agent.run('red', { principal })).threadId satisfies string;
(await agent.runStreamed('red', { principal, threadId: null }).result).threadId satisfies null;
const maybeTemporary: { threadId?: null } = {};
// @ts-expect-error An omitted threadId starts a conversation.
(await agent.run('red', { principal, ...maybeTemporary })).threadId satisfies null;
// @ts-expect-error A thread always owns its ID.
ordinary.run<null>('red');
// @ts-expect-error Checkpoints need persistent state.
durable.run('red', { principal, threadId: null });

import { toStandardJsonSchema } from '@valibot/to-json-schema';
const inventorySchema = v.pipe(
  v.object({ quantity: v.number() }),
  v.transform(value => String(value.quantity)),
);
// @ts-expect-error The validator alone lacks the model schema converter.
agent.run('stock', { principal, output: inventorySchema });
const inventoryResult = await agent.run('stock', { principal, output: toStandardJsonSchema(inventorySchema) });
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
  execute: input => {
    // @ts-expect-error Only the transformed value reaches the handler.
    void input.count;
    return input.remaining.toFixed();
  },
});
createAgent({
  model: provider,
  tools: createToolCatalog({ valibotStock: { tool: valibotStock, permissions: ['inventory.read'] } }),
  auth,
});

const arrayTool = { kind: ToolKind.Read, description: 'list', execute: () => 0 } as const;
// @ts-expect-error Tool inputs must be objects.
tool({ ...arrayTool, inputSchema: z.array(z.number()) });
// @ts-expect-error Handlers also require object-shaped results after validation.
tool({ ...arrayTool, inputSchema: z.object({ n: z.number() }).transform(({ n }) => [n]) });

import { createBudget } from '@agent-inside/core';
const dailyBudget = createBudget({ limits: [{ metric: 'tokens', period: 'day', reserve: 10, limit: 100 }] });
createAgent({ ...protectedOptions, storage, execution: interrupts, budget: dailyBudget });
const { approval: omittedApproval, ...withoutApproval } = dailyBudget;
// @ts-expect-error Custom reservations with interrupts must authorize resumed dispatches.
createAgent({ ...protectedOptions, storage, execution: interrupts, budget: withoutApproval });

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
createAgent({ model: provider, tools: { delegate }, storage, execution: checkpoints });
const writer = createAgent({ model: provider, tools: { reserve: tool(action) } });
export const reserve = asTool(writer, { action: 'reserve', description: 'Reserve' });
// @ts-expect-error A child action must be selected by name.
asTool(writer, { action: 'cancel', description: 'Cancel' });
// @ts-expect-error Delegated writes require a durable parent.
createAgent({ model: provider, tools: { reserve } });
createAgent({ model: provider, tools: { reserve }, storage, execution: { interrupts: true, version: 'v1' } });
// @ts-expect-error Only a single action may be delegated.
asTool(createAgent({ model: provider, tools: { reserve: tool(action), other: tool(action) } }), {
  action: 'reserve',
  description: 'Reserve',
});
// @ts-expect-error A parent cannot rename the persisted child command.
createAgent({ model: provider, tools: { other: reserve }, storage, execution: { interrupts: true, version: 'v1' } });

const tiered = aiSdk(preset, { routine: 'example/small' });
createAgent({ model: tiered, budget: adapter, contextBytes: 8192 });
const tieredProtected = createAgent({ ...options, model: tiered });
await tieredProtected.run('stock?', { principal });
// @ts-expect-error Adapter selection must not make the principal optional.
tieredProtected.run('stock?');
// @ts-expect-error A connected model already owns its tiers.
createAgent({ model: tiered, models: { advanced: 'other' } });

const stockChoices = createAgent({
  model: provider,
  replies: {},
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

const customScreen = createAgent({
  model: provider,
  tools: {},
  request: {
    schema: z.object({ sku: z.string() }),
    prepare(input) {
      return { message: input.sku, context: {} };
    },
  },
});
customScreen.run({ sku: 'red' });
// @ts-expect-error Validate typed requests before calling prepare.
customScreen.run({ sku: 1 });
// @ts-expect-error Authenticated HTTP calls require a principal.
agent.handle(incoming);
agent.handle(incoming, { principal });
const _taggedScreen = createAgent({
  model: provider,
  tools: {},
  request: {
    schema: z.object({ text: z.string() }),
    transcript: {
      read(input) {
        return { latest: input.text, history: [], selected: true };
      },
    },
    prepare(input, question) {
      input.text.toUpperCase();
      const selected: boolean = question.selected;
      // @ts-expect-error Never expose fields missing from the reader output.
      void question.unknown;
      return { context: { selected } };
    },
  },
});
