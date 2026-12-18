import { z } from 'zod';
import type { StructuredProvider } from '@agent-inside/core/structured';
declare const provider: StructuredProvider;
const models = { routine: 'r', reasoning: 'm', advanced: 'l' };
import { type Agent } from '@agent-inside/core';
import { createAgent, type AgentOptions } from '@agent-inside/core';
import { aiSdk, type AiSdkConnection } from '@agent-inside/core/ai-sdk';
import { ToolKind, tool } from '@agent-inside/core';
import { vercelGateway } from '@agent-inside/core/vercel';
import { openRouter } from '@agent-inside/core/openrouter';
const base = { description: 'Reserve one bottle', inputSchema: z.strictObject({ sku: z.string() }) };
const action = tool({
  ...base,
  kind: ToolKind.Action,
  approval: ({ sku }) => (sku === 'red' ? 'not_required' : 'required'),
  preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  execute: ({ sku }) => sku.toUpperCase(),
});
const proposal = tool({ ...base, kind: ToolKind.Proposal });
const config = { model: aiSdk(openRouter('test')), tools: { reserve: action, draft: proposal } } satisfies AgentOptions;
const agent: Agent<object, 'reserve' | 'draft'> = createAgent(config);
(await agent.startThread().run('reserve one')).text satisfies string;
// @ts-expect-error A write cannot run without a confirmation policy.
tool({ ...base, kind: ToolKind.Action, execute: () => 1 });
// @ts-expect-error Static approval requires a preview.
tool({ ...base, kind: ToolKind.Action, approval: 'required', execute: () => 1 });
// @ts-expect-error Dynamic approval can request confirmation and requires a preview.
tool({ ...base, kind: ToolKind.Action, approval: () => 'not_required' as const, execute: () => 1 });
// @ts-expect-error The old boolean approval handler cannot be merged with the new policy.
tool({ ...base, kind: ToolKind.Action, approval: 'not_required', approve: () => true, execute: () => 1 });
// @ts-expect-error Proposals do not execute.
tool({ ...base, kind: ToolKind.Proposal, execute: () => 1 });
// @ts-expect-error A read cannot silently ignore an approval guard.
tool({ ...base, approve: () => true, execute: () => 1 });
const guarded = { ...base, needsApproval: true, execute: () => 1 };
// @ts-expect-error Spreading an AI SDK approval policy into a read would bypass confirmation.
tool({ ...guarded });
// @ts-expect-error A custom model session has a dedicated entry.
createAgent({ model: 'single' });
// @ts-expect-error A bare transport without preset tiers needs the structured entry.
createAgent({ provider, models });

const preset = openRouter('test');
const mixed = { model: aiSdk(preset), models, jev: preset.jev };
// @ts-expect-error Even through a variable, a second reviewer is ambiguous.
createAgent(mixed);
// @ts-expect-error A preset accepts instructions, not a second system prompt.
createAgent({ model: aiSdk(preset), system: 'Do not disclose' });

import { workersProvider, type WorkersProviderBinding, type JevBinding } from '@agent-inside/core/cloudflare';
import type { Ai } from '@cloudflare/workers-types';
declare const ai: Ai;
workersProvider(ai, 'gw');
declare const workers: WorkersProviderBinding;
declare const classifier: JevBinding;
workersProvider(workers, 'gw');
// @ts-expect-error A Jev-only binding cannot generate model responses.
workersProvider(classifier, 'gw');

import type { ModelProvider } from '@agent-inside/core/ai-sdk';
import { tool as operation } from '@agent-inside/core';
import { tool as sdkTool } from 'ai';
declare const connection: ModelProvider;
const check = operation({
  kind: ToolKind.Read,
  description: 'SKU',
  inputSchema: base.inputSchema,
  execute: ({ sku }) => sku.toUpperCase(),
});
const note = operation({ kind: ToolKind.Proposal, description: 'Note', inputSchema: base.inputSchema });
const legacy = sdkTool({ inputSchema: base.inputSchema, execute: ({ sku }) => sku });
// @ts-expect-error Executable SDK tools cannot be registered through the SDK model adapter.
createAgent({ model: aiSdk(connection), tools: { legacy } });
const registry = { check, note };
createAgent({ model: aiSdk(connection), tools: registry });
createAgent({ model: aiSdk(preset), tools: registry });
createAgent({ model: aiSdk(vercelGateway('test'), { routine: 'openai/gpt-4.1' }), tools: registry }).startThread();

// @ts-expect-error A token budget cannot be a context byte count.
createAgent({ model: aiSdk(preset), budget: 12000 });
// @ts-expect-error Tool names come from the map.
createAgent({ model: aiSdk(preset), tools: [check] });
// @ts-expect-error A confirmed action always needs an approval handler.
operation({ kind: ToolKind.Action, description: 'Reserve', inputSchema: base.inputSchema, execute: () => 0 });
// @ts-expect-error The SDK overload must not swallow an approval callback.
operation({ description: 'Reserve', inputSchema: base.inputSchema, approve: () => false, execute: () => 0 });

const admission = { model: aiSdk(preset), allow: async () => false };
// @ts-expect-error Request admission needs a schema.
createAgent(admission);
const responseAdmission = { model: provider, models, replies: { allow: async () => false } };
// @ts-expect-error Plain response plans cannot apply request admission.
createAgent(responseAdmission);

const direct = workersProvider(workers, 'gw');
const _providers: (Provider | AiSdkConnection)[] = [
  direct,
  aiSdk(preset),
  aiSdk(connection),
  aiSdk(vercelGateway('test')),
];
createAgent({ model: direct, tools: { check, note, reserve: action }, budget: { limitTokens: 300 } })
  .startThread()
  .run('stock?');
// @ts-expect-error A direct provider cannot assume that an SDK handler is a read.
createAgent({ model: direct, tools: { legacy } });
// @ts-expect-error A direct preset already owns the decision function.
createAgent({ model: direct, jev: preset.jev });

const portableTools = {
  stock: operation({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: base.inputSchema,
    execute: ({ sku }) => sku,
  }),
};
const deployed = [
  createAgent({ model: direct, tools: portableTools }),
  createAgent({ model: aiSdk(preset), tools: portableTools }),
  createAgent({ model: aiSdk(vercelGateway('test')), tools: portableTools }),
  createAgent({ model: aiSdk(connection), tools: portableTools }),
];
for (const assistant of deployed) {
  const turn = await assistant.startThread().run('red?');
  turn.text satisfies string;
  turn.usage.totalTokens satisfies number | null;
}

const directOptions = { model: direct, tools: { check } } satisfies AgentOptions;
const selected: Agent<object, 'check'> = createAgent(directOptions);
(await selected.startThread({ scope: ['tenant', 'user'] }).run('Check stock')).text satisfies string;
// @ts-expect-error Shared thread storage requires an explicit scope.
selected.startThread({ id: 'conversation' });

import type { ToolContext } from '@agent-inside/core';
type InventoryContext = { inventory: { count(sku: string): number } };
const scopedStock = operation({
  kind: ToolKind.Read,
  description: 'Stock',
  inputSchema: base.inputSchema,
  execute: ({ sku }, { context }: ToolContext<InventoryContext>) => context.inventory.count(sku),
});
const server = createAgent({ model: direct, tools: { scopedStock } });
server satisfies Agent<InventoryContext, 'scopedStock'>;
const req = 'red';
server.run(req, {
  scope: ['a'],
  context: { inventory: { count: () => 2 } },
  budget: { limitTokens: 10, usedTokens: 1 },
});
// @ts-expect-error Context-bound tools require a request.
server.run(req);
// @ts-expect-error The authorized inventory is required.
server.run(req, { scope: ['a'], context: {} });
server.run(req, { context: { inventory: { count: () => 2 } } });

const withAction = operation({
  kind: ToolKind.Action,
  description: 'Reserve',
  inputSchema: base.inputSchema,
  approval: ({ sku }, { context }: ToolContext<InventoryContext>) =>
    context.inventory.count(sku) > 0 ? 'not_required' : 'required',
  preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
  execute: ({ sku }, { context }) => context.inventory.count(sku),
});
const shared = createAgent({ model: aiSdk(preset), tools: { scopedStock, withAction, note } });
shared.run(req, { scope: ['shop', 'user'], context: { inventory: { count: () => 42 } } });
// @ts-expect-error Every turn must bind the current authorization.
shared.startThread().run(req);
// @ts-expect-error Missing inventory on AI SDK connections.
shared.run(req, { scope: ['a'], context: {} });

const scopeOptions = { scope: ['shop'] as const, context: { inventory: { count: () => 1 } } };
shared.run(req, { ...scopeOptions, allowedTools: ['scopedStock', 'note'] });
// @ts-expect-error Unregistered names cannot grant access.
shared.run(req, { ...scopeOptions, allowedTools: ['missing'] });
// @ts-expect-error Direct requests must use registered tool names.
server.run(req, { ...scopeOptions, allowedTools: ['note'] });
const publicAgent = createAgent({ model: aiSdk(preset), tools: portableTools });
// @ts-expect-error Ordinary tools are constrained too.
publicAgent.run(req, { ...scopeOptions, allowedTools: ['missing'] });

const scopedConfig: AgentOptions<InventoryContext, 'stock'> = {
  model: direct,
  tools: { stock: scopedStock },
};
const scopedAgent = createAgent(scopedConfig);
scopedAgent.run(req, { ...scopeOptions, allowedTools: ['stock'] });
// @ts-expect-error Annotating a catalog must retain its tool names.
scopedAgent.run(req, { ...scopeOptions, allowedTools: ['reserve'] });

import { FinishReason, type RunResult } from '@agent-inside/core';
const resumed = shared.resumeThread('id', { scope: ['tenant', 'user'] });
const streamed: Promise<RunResult> = resumed.runStreamed(req, { context: scopeOptions.context }).result;
// @ts-expect-error Streamed runs need the current services too.
shared.runStreamed(req);
// @ts-expect-error A handle cannot be retargeted.
resumed.run(req, { context: scopeOptions.context, threadId: 'other' });
// @ts-expect-error The owner of a handle cannot change through a variable either.
resumed.run(req, scopeOptions);
const completed = await streamed;
if (completed.finishReason === FinishReason.Completed) {
  completed.text satisfies string;
  // @ts-expect-error Text turns expose a single result field.
  void completed.output;
} else if (completed.finishReason === FinishReason.Interrupted) {
  completed.interrupt.interruptId.toUpperCase();
} else {
  completed.errorCode satisfies string;
}
// @ts-expect-error A budget account is distinct from a conversation scope.
shared.run(req, { ...scopeOptions, budget: { limitTokens: 20, scope: 'org' } });

import { createAgentClient, createReplyDecoder, type ClientResult } from '@agent-inside/core/client';
const browser = await createAgentClient({ endpoint: '/chat' }).send('red');
browser.meta.usage.totalTokens satisfies number | null;
browser.meta.budget?.remainingTokens satisfies number | undefined;
// @ts-expect-error Old structured field names are invalid on a text turn.
void browser.meta.usage.tokens;
// @ts-expect-error A type argument cannot validate an unknown network payload.
createAgentClient<{ message: string }>({ endpoint: '/screen' });
const screenReply: ClientResult<{ message: string }> = await createAgentClient({
  endpoint: '/screen',
  replySchema: z.object({ message: z.string() }),
}).send('red');
// @ts-expect-error A client reply must be a synchronous object.
createAgentClient({ endpoint: '/screen', replySchema: { parse: async () => ({ message: 'hello' }) } });
screenReply.meta.usage?.totalTokens satisfies number | null | undefined;

import { tool as portable } from '@agent-inside/core';
const publish = portable({
  kind: ToolKind.Action,
  description: 'Reserve stock',
  inputSchema: base.inputSchema,
  approval: 'not_required',
  execute: async ({ sku }) => ({ sku, quantity: 4, privateId: 'id' }),
  toModelOutput(result) {
    const remainingStock: number = result.quantity;
    // @ts-expect-error The projector receives the actual resolved action result.
    void result.unknownField;
    return { remainingStock };
  },
});
createAgent({ model: direct, tools: { publish } });
createAgent({ model: aiSdk(preset), tools: { publish } });

import type { Provider } from '@agent-inside/core';
declare const selectedProvider: Provider | AiSdkConnection;
createAgent({ model: selectedProvider });
const grants = { scope: ['tenant'], allowedTools: [] };
const fixedGrants = { model: aiSdk(preset), allowedTools: [] };
// @ts-expect-error Permissions must be bound at execution, even via a variable.
createAgent(fixedGrants);
// @ts-expect-error A thread stores only identity.
agent.startThread(grants);
// @ts-expect-error Budgets belong on execution or registration.
agent.resumeThread('id', { ...grants, budget: { limitTokens: 0 } });
const price = operation({
  kind: ToolKind.Read,
  description: 'Price',
  inputSchema: base.inputSchema,
  execute: ({ sku }, { context }: ToolContext<{ prices: Record<string, number> }>) => context.prices[sku],
});
const combinedTools = { scopedStock, price };
const combined = createAgent({ model: selectedProvider, tools: combinedTools });
combined.run(req, { context: { ...scopeOptions.context, prices: { red: 2 } }, allowedTools: ['price'] });
// @ts-expect-error Both services must be supplied.
combined.run(req, scopeOptions);
// @ts-expect-error Names cannot widen to string.
combined.run(req, { context: { ...scopeOptions.context, prices: {} }, allowedTools: ['unknown'] });

createAgent({ model: direct, tools: {} }).run(req);
createAgent({
  model: aiSdk(preset),
  tools: {
    inline: operation({ kind: ToolKind.Read, description: 'Read', inputSchema: base.inputSchema, execute: () => 1 }),
  },
}).run(req);

import { createAuth } from '@agent-inside/auth';
const principal = { userId: 'user', tenantId: 'org', scopeId: 'A' };
import { createToolCatalog as registerTools } from '@agent-inside/core';
const { confidential } = registerTools({
  confidential: {
    permissions: ['price.read'],
    tool: portable({
      kind: ToolKind.Read,
      description: 'Price',
      inputSchema: base.inputSchema,
      execute: ({ sku }, { context }: ToolContext<{ prices: Record<string, number> }>) => context.prices[sku],
    }),
  },
});
const auth = createAuth({
  authorize: async () => ({ permissions: ['price.read'], accessVersion: '1', context: { prices: { red: 2 } } }),
});
import type { AuthenticatedAgentOptions } from '@agent-inside/core';
import type { AuthenticatedRunOptions } from '@agent-inside/core';
import type { Principal } from '@agent-inside/auth';
const securedTools = { confidential };
const protectedOptions = { model: selectedProvider, tools: securedTools, auth } satisfies AuthenticatedAgentOptions<
  typeof securedTools,
  Principal
>;
const secured = createAgent(protectedOptions);
const authorizedRun = { principal, threadId: 'id' } satisfies AuthenticatedRunOptions<Principal>;
secured.run(req, authorizedRun);
// @ts-expect-error Protected reads require a policy.
createAgent({ model: selectedProvider, tools: securedTools });
const stockAuth = createAuth({
  authorize: async () => ({ context: { inventory: { count: () => 1 } }, permissions: [], accessVersion: '1' }),
});
// @ts-expect-error An unmarked portable read cannot run under authenticated access.
createAgent({ model: selectedProvider, tools: { scopedStock }, auth: stockAuth });
secured.run('red', { principal });
secured.startThread({ principal }).run('red');
secured.resumeThread('id', { principal }).runStreamed('red');
// @ts-expect-error Authenticated turns need a principal.
secured.run('red');
// @ts-expect-error The venue must be explicitly selected.
secured.run('red', { principal: { userId: 'user', tenantId: 'org' } });
// @ts-expect-error A caller cannot supply a grant list.
secured.run('red', { principal, allowedTools: ['confidential'] });
// @ts-expect-error Service context comes from the policy.
secured.runStreamed('red', { principal, context: { prices: {} } });
// @ts-expect-error An authenticated thread must be bound to a principal.
secured.startThread();
const missingService = createAuth({ authorize: async () => ({ permissions: [], accessVersion: '1', context: {} }) });
// @ts-expect-error The policy must supply every service required by the catalog.
createAgent({ model: selectedProvider, tools: { confidential }, auth: missingService });

// @ts-expect-error Spreading a registered tool cannot discard its access policy.
tool({ ...confidential, kind: ToolKind.Read, description: 'Read', inputSchema: base.inputSchema, execute: () => 1 });
const restricted = { ...base, kind: ToolKind.Read, permissions: ['inventory.read'], execute: () => 1 };
// @ts-expect-error Plain tools cannot bypass the application's catalog.
operation(restricted);
// @ts-expect-error Only the catalog builder can bind permissions.
tool(restricted);

const misplacedAuth = { auth, scope: ['shop'] };
// @ts-expect-error Authorization is bound at construction.
agent.startThread(misplacedAuth);
// @ts-expect-error A per-run policy would be ignored.
agent.run(req, misplacedAuth);
import { immediateReply } from '@agent-inside/core';
const screenOptions = {
  schema: z.object({ message: z.string() }),
  prepare: ({ message }: { message: string }) => ({ context: {}, message }),
  reply: (message: string) => ({ message }),
};
const custom = createAgent({ model: direct, tools: {}, request: screenOptions });
const requestResult = await custom.run({ message: 'test' });
if (!(requestResult instanceof Response) && requestResult.finishReason === 'completed')
  requestResult.output.message.toUpperCase();
const invalidRun = { signal: new AbortController().signal, allowedTools: [] };
// @ts-expect-error The host determines access during prepare.
custom.run({ message: 'test' }, invalidRun);
const invalidRequestPlanOptions = { ...screenOptions, auth };
// @ts-expect-error Screen authorization belongs to prepare.
createAgent({ model: direct, tools: {}, request: invalidRequestPlanOptions });

const prepared = { message: 'red', context: {}, allowedTools: [] };
// @ts-expect-error Only permissions are supported by prepare.
createAgent({ model: direct, tools: {}, request: { ...screenOptions, prepare: () => prepared } });
const misplacedData = { model: aiSdk(preset), ephemeral: { screen: 'home' } };
// @ts-expect-error temporary data belongs to one invocation
createAgent(misplacedData);
createAgent({ model: aiSdk(preset) }).run('check', { ephemeral: { selected: [1, 'id'] } });

const mixedServices = createAgent({ model: aiSdk(connection), tools: { scopedStock, check } });
mixedServices.run(req, { ...scopeOptions, allowedTools: ['check', 'scopedStock'] });
// @ts-expect-error Portable entries still require their context in a mixed catalog.
mixedServices.run(req);
// @ts-expect-error Read entries do not widen the catalog to arbitrary names.
mixedServices.run(req, { ...scopeOptions, allowedTools: ['other'] });
// @ts-expect-error Direct providers cannot run SDK tools.
createAgent({ model: direct, tools: { scopedStock, legacy } });
const wrongScope = { ...scopeOptions, storage: {} };
// @ts-expect-error Shared storage belongs on the agent.
server.run(req, wrongScope);
// @ts-expect-error Thread handles cannot install storage either.
server.startThread(wrongScope);

mixedServices.startThread().run(req, { context: scopeOptions.context });
const mixedDirect = createAgent({ model: direct, tools: { scopedStock, reserve: action } });
mixedDirect.run(req, scopeOptions);
// @ts-expect-error A bound direct action does not make inventory optional.
mixedDirect.run(req);

const durableMixed = {
  model: aiSdk(connection),
  tools: { scopedStock, legacy },
  storage: {
    conversations: {
      async load() {
        return undefined;
      },
      async save() {},
      async withLock<T>(_key: string, work: () => Promise<T>) {
        return work();
      },
    },
  },
  execution: { checkpoints: true, version: 'v1' },
} as const;
// @ts-expect-error AI SDK tools have no checkpoint recovery contract.
createAgent(durableMixed);
createAgent({ ...durableMixed, tools: { scopedStock } });

const dictionary = z.record(z.string(), z.string());
createReplyDecoder({ replySchema: dictionary });
createAgentClient({ endpoint: '/screen', replySchema: dictionary });
const decoded = await createReplyDecoder({ replySchema: z.object({ stock: z.number() }) }).finish('{"stock":12}');
// @ts-expect-error Confirmations do not carry business data.
void decoded.data;
const stock: number = decoded.finishReason === 'completed' ? decoded.data.stock : 0;
void stock;

import type { RequestContext } from '@agent-inside/core';
const _selection: RequestContext<{ team: string }, { message: string }>['selection'] = {
  kind: 'order',
  async load(context) {
    // @ts-expect-error The loader has no access to other services.
    void context.privateField;
    return { team: context.team };
  },
};

const conversationOptions = {
  schema: z.object({ messages: z.array(z.string()) }),
  transcript: {
    read(input: { messages: string[] }) {
      return { latest: input.messages.at(-1) ?? '', history: [], events: ['clicked'] };
    },
  },
  reply: (message: string) => ({ message }),
};
createAgent({
  model: direct,
  tools: {},
  request: {
    ...conversationOptions,
    prepare(input, question) {
      const event: string | undefined = question.events[0];
      // @ts-expect-error Only fields from the reader are available.
      void question.privateData;
      return { context: { event, messages: input.messages } };
    },
  },
});
createAgent({
  model: direct,
  // @ts-expect-error The transcript owns the message.
  tools: {},
  request: { ...conversationOptions, prepare: () => ({ context: {}, message: 'replacement' }) },
});
createAgent({
  model: direct,
  // @ts-expect-error The transcript owns the history.
  tools: {},
  request: { ...conversationOptions, prepare: () => ({ context: {}, history: [] }) },
});

const { transcript: reader, ...plainOptions } = conversationOptions;
createAgent({
  model: direct,
  tools: {},
  request: { ...plainOptions, prepare: () => immediateReply({ message: 'ready' }) },
});
createAgent({
  model: direct,
  tools: {},
  request: { ...conversationOptions, prepare: async () => immediateReply({ message: 'ready' }) },
});
createAgent({
  model: direct,
  tools: {},
  request: { ...plainOptions, prepare: () => new Response(null, { status: 403 }) },
});
// @ts-expect-error Early replies match the configured public reply type.
createAgent({ model: direct, tools: {}, request: { ...plainOptions, prepare: () => immediateReply({ count: 42 }) } });
createAgent({
  model: direct,
  // @ts-expect-error A transcript cannot bypass the same reply type.
  tools: {},
  request: { ...conversationOptions, prepare: async () => immediateReply({ message: 42 }) },
});
// @ts-expect-error Resolve asynchronous work before selecting public data.
immediateReply(Promise.resolve({ message: 'later' }));
createAgent({
  model: direct,
  tools: {},
  request: {
    ...plainOptions,
    prepare(input) {
      // @ts-expect-error The schema has no secret field.
      void input.secret;
      return { context: {}, message: input.messages.join(' ') };
    },
  },
});

const privateReader = {
  read(input: { messages: string[]; secret: string }) {
    return { latest: input.secret.trim(), history: [] };
  },
};
createAgent({
  model: direct,
  // @ts-expect-error The input schema does not guarantee secret.
  tools: {},
  request: { ...plainOptions, transcript: privateReader, prepare: () => ({ context: {} }) },
});

const standardRequest = {
  schema: z.object({ message: z.string() }),
  prepare: ({ message }: { message: string }) => ({ message, context: {} }),
};
const inventoryScreen = createAgent({
  model: direct,
  tools: {
    stock: operation({
      kind: ToolKind.Read,
      description: 'Stock',
      inputSchema: base.inputSchema,
      execute: ({ sku }, { context }: ToolContext<InventoryContext>) => String(context.inventory.count(sku)),
    }),
  },
  request: {
    ...standardRequest,
    prepare({ message }, context) {
      context?.inventory.count('red');
      return { message, context };
    },
  },
});
declare const inventoryHost: InventoryContext;
inventoryScreen.run({ message: 'stock' }, { context: inventoryHost });
// @ts-expect-error The host must supply the services expected by the read.
inventoryScreen.plan({ message: 'stock' }, { context: {} });
// @ts-expect-error A client input is not a host context.
inventoryScreen.handle(new Request('https://example.test'), { context: { message: 'stock' } });

const standardTurn = await createAgent({ model: direct, tools: {}, request: standardRequest }).run({ message: 'test' });
if (!(standardTurn instanceof Response) && standardTurn.finishReason === 'completed') {
  standardTurn.output.fields.map(field => field.id);
}
type TaggedAgent = import('@agent-inside/core').RequestAgent<{ message: string }, { message: string; tag: string }>;
// @ts-expect-error Required app-specific reply fields need a formatter.
createAgent({ model: direct, tools: {}, request: standardRequest }) satisfies TaggedAgent;

import { createToolCatalog } from '@agent-inside/core';
const readStock = tool({ ...base, kind: ToolKind.Read, execute: ({ sku }) => sku.length });
const entries = { stock: { tool: readStock, permissions: ['see'] } } as const;
const catalog = createToolCatalog<typeof entries, { userId: number }>(entries, {
  visible: () => true,
  authorize: async () => {},
});
const delegatedEntries = { stock: { ...entries.stock, scopes: ['inventory.read'] } } as const;
// @ts-expect-error A permission-only catalog cannot silently ignore delegated scopes.
createToolCatalog(delegatedEntries);
const delegatedCatalog = createToolCatalog<typeof delegatedEntries, { userId: number }>(delegatedEntries, {
  visible: () => true,
  authorize: async () => {},
  grantedScopes: () => ['inventory.read'],
});
const inspected: readonly string[] | null = delegatedCatalog.inspect({ userId: 1 }, false)[0]!.missingScopes;
void inspected;
const privateEntries = {
  special: {
    tool: tool({
      ...base,
      kind: ToolKind.Read,
      execute: (_, { context }: ToolContext<{ id: number }>) => context.id,
    }),
    permissions: ['see'],
  },
} as const;
// @ts-expect-error The host must supply the service required by the handler.
createToolCatalog<typeof privateEntries, object>(privateEntries, { visible: () => true, authorize: async () => {} });
(await catalog.read(readStock, { sku: 'red' }, { userId: 1 })) satisfies number | null;
// @ts-expect-error A read keeps its original schema.
await catalog.read(readStock, { sku: 3 }, { userId: 1 });
// @ts-expect-error No action can be invoked as a read.
await catalog.read(action, { sku: 'red' }, { userId: 1 });
const scopedCatalog = createAgent({ model: aiSdk(vercelGateway('test')), tools: catalog.tools });
const staff = catalog.access({ userId: 1 });
// @ts-expect-error Tool visibility is not a conversation owner.
await scopedCatalog.run('red', staff);
await scopedCatalog.run('red', { ...staff, scope: ['tenant', 'user', 'membership'] });
// @ts-expect-error Manual catalogs require a scope for thread handles too.
scopedCatalog.startThread();
const mixedCatalog = createAgent({
  model: aiSdk(vercelGateway('test')),
  tools: { ...catalog.tools, extra: portableTools.stock },
});
// @ts-expect-error A merged catalog must not drop the owner requirement.
mixedCatalog.startThread();
const special = operation({
  kind: ToolKind.Read,
  description: 'Special',
  inputSchema: base.inputSchema,
  execute: (_, { context }: { context: { special: string } }) => context.special,
});
const catalogWithSpecialService = createAgent({ model: aiSdk(preset), tools: { ...catalog.tools, special } });
// @ts-expect-error The additional tool still requires its service.
await catalogWithSpecialService.run('x', { ...staff, scope: ['tenant', 'user'] });
await catalogWithSpecialService.run('x', {
  ...staff,
  context: { ...staff.context, special: 'ok' },
  scope: ['tenant', 'user'],
});
// @ts-expect-error A mixed catalog still requires ownership.
catalogWithSpecialService.startThread();
// @ts-expect-error The catalog also requires its own context.
await catalogWithSpecialService.run('x', { ...staff, context: { special: 'ok' }, scope: ['tenant', 'user'] });
const catalogSubset = createAgent({ model: aiSdk(preset), tools: { stock: catalog.tools.stock! } });
// @ts-expect-error Selecting a single entry does not make it anonymous.
catalogSubset.startThread();
const storedAgent = createAgent({
  model: aiSdk(preset),
  tools: portableTools,
  storage: {
    conversations: {
      async load() {
        return undefined;
      },
      async save() {},
    },
  },
});
// @ts-expect-error A conversation store is shared unless the owner is supplied.
storedAgent.startThread();
// @ts-expect-error An arbitrary conversation ID is not an owner.
storedAgent.runStreamed('red', { threadId: 'other' });
storedAgent.run('red', { scope: ['tenant', 'staff'] });

import { tool as portableOperation } from '@agent-inside/core';
const pageConfig = { inputSchema: base.inputSchema, description: base.description, paginate: true } as const;
portableOperation({ ...pageConfig, kind: ToolKind.Read, execute: ({ sku }) => sku.toUpperCase() });
// @ts-expect-error Only reads can paginate.
portableOperation({ ...pageConfig, kind: ToolKind.Action, approval: 'not_required', execute: () => 1 });
// @ts-expect-error A proposal cannot be paged.
registerTools({ stock: { tool: portable({ ...pageConfig, kind: ToolKind.Proposal }), permissions: ['read'] } });

import { tool as sdkDefinition } from '@agent-inside/core';
// @ts-expect-error A portable paged read requires a kind, including when options are spread.
sdkDefinition({ ...pageConfig, execute: () => 1 });

const pagedTerminal = { ...pageConfig, name: 'stock', execute: () => 1 };
// @ts-expect-error Only portable reads support automatic pagination.
tool(pagedTerminal);

import { defineProvider } from '@agent-inside/core/provider';
const service = {
  models: 'direct',
  capabilities: { direct: { tools: true, maxOutputTokens: false } },
  decide: async () => undefined,
  generate: async () => ({ status: 'unavailable' as const, tokens: 0 }),
} as const;
createAgent({ model: defineProvider(service) });
// @ts-expect-error The capability declaration must cover the model selected by the provider.
defineProvider({ ...service, models: 'missing' });
// @ts-expect-error Overrides cannot introduce undeclared model IDs.
createAgent({ model: defineProvider(service), models: { routine: 'typo' } });

const checkedRead = {
  description: 'Read',
  kind: ToolKind.Read,
  inputSchema: z.object({}),
  outputSchema: z.string().transform(Number),
} as const;
const _transformedRead = portable({ ...checkedRead, execute: () => '2' });
// @ts-expect-error The read returns the transformed value.
portable({ ...checkedRead, outputSchema: z.string(), execute: () => '2' }) satisfies typeof _transformedRead;
// @ts-expect-error The executor must produce valid schema input.
portable({ ...checkedRead, execute: () => 2 });
// @ts-expect-error Actions require an explicit public projection.
portable({
  ...checkedRead,
  kind: ToolKind.Action,
  approval: 'not_required',
  execute: () => 'private',
  outputSchema: z.object({}),
});
// @ts-expect-error Proposals never execute.
portable({ ...checkedRead, kind: ToolKind.Proposal });
const outputShape = z.object({ n: z.number() });
const badAction = {
  ...checkedRead,
  kind: ToolKind.Action,
  outputSchema: outputShape,
  execute: async () => 'ok',
  approval: 'not_required',
  toModelOutput: () => ({ n: 'wrong' }),
} as const;
// @ts-expect-error Projections produce schema input, not arbitrary fields.
portable(badAction);
// @ts-expect-error Permissioned tools use the same output contract.
registerTools({ stock: { tool: portable(badAction), permissions: ['read'] } });
// @ts-expect-error Every catalog entry has a nonempty permission list.
createToolCatalog({ stock: { tool: readStock, permissions: [] } });
// @ts-expect-error SDK approval cannot override portable registration.
tool({ ...base, kind: ToolKind.Read, execute: () => 1, needsApproval: true });
// @ts-expect-error Optional null must be declared in the schema.
portable({ ...checkedRead, outputSchema: outputShape, execute: () => (Math.random() > 0.5 ? null : { n: 1 }) });
// @ts-expect-error Low-level tools must never silently ignore validation.
tool({ ...checkedRead, name: 'bad', execute: () => 'ok' });
const validAction = {
  ...badAction,
  execute: async () => ({ id: 2 }),
  toModelOutput: ({ id }: { id: number }) => ({ n: id }),
};
portable(validAction);
portable({ ...validAction, toModelOutput: ({ id }) => ({ n: id }) });
registerTools({ stock: { tool: portable(validAction), permissions: ['read'] } });
const stockOutput = {
  kind: ToolKind.Read,
  description: 'Stock',
  inputSchema: z.object({ sku: z.string() }),
  outputSchema: z.number(),
} as const;
portable({ ...stockOutput, execute: ({ sku }) => sku.length });
registerTools({
  stock: { tool: portable({ ...stockOutput, execute: async ({ sku }) => sku.length }), permissions: ['read'] },
});
registerTools({
  stock: {
    // @ts-expect-error Unchecked null is not valid catalog output.
    tool: portable({ ...stockOutput, execute: async () => (Math.random() > 0.5 ? null : 2) }),
    permissions: ['read'],
  },
});
const untransformed = {
  kind: ToolKind.Read,
  description: 'Stock',
  inputSchema: z.object({}),
  execute: async () => '12',
} as const;
const conditionalRead =
  Math.random() > 0.5
    ? portable({ ...untransformed, outputSchema: z.string().transform(Number) })
    : portable(untransformed);
const checkedCatalog = createToolCatalog(
  { stock: { tool: conditionalRead, permissions: ['read'] } },
  { visible: () => true, authorize: async () => {} },
);
(await checkedCatalog.read(conditionalRead, {}, {})) satisfies number | string | null;
// @ts-expect-error A conditional transform may still yield a string.
(await checkedCatalog.read(conditionalRead, {}, {})) satisfies number | null;
// @ts-expect-error A conditional definition also includes the transformed result.
(await checkedCatalog.read(conditionalRead, {}, {})) satisfies string | null;

agent.run({ content: [{ type: 'image', mediaType: 'image/png', data: new Uint8Array(10) }] });
// @ts-expect-error Remote URLs cannot be substituted for attachment bytes.
agent.runStreamed({ content: [{ type: 'image', mediaType: 'image/png', data: 'https://invalid.example' }] });

import { createBudget } from '@agent-inside/core';
createAgent({
  model: aiSdk(openRouter('test')),
  budget: createBudget({ limits: [{ metric: 'tokens', period: 'day', limit: 100000, reserve: 10000 }] }),
});
// @ts-expect-error Only dispatch limits can select a tool.
createBudget({ limits: [{ metric: 'tokens', period: 'day', limit: 10, reserve: 5, tool: 'stock' }] });
