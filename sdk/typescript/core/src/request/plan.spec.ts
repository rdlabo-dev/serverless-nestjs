import { ToolKind } from '../tools/define.js';
import { bindReads } from '../tools/scoped-reads.js';
import { requestPlan } from './plan.js';
import { bindRequestHandler } from './handler.js';
import { tool } from '../tools/registry.js';
import type { ToolContext } from '../tools/declaration.js';
import { preparePlan } from '../agent/structured-plan.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAgent, memoryBudgetStore } from '../index.js';
import { createStructuredAgent } from '../agent/response.js';
import { ReplyTool } from '../structured.js';
import { defineTerminalTool } from '../tools/terminal.js';
import { defineProposal } from '../tools/terminal.js';
import { handleAssistant } from '../agent/response.js';
import type { JevDecision, StructuredTransport } from '../providers/contract.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
function choice(choice: string) {
  return { type: 'choice', choice, confidence: 1 };
}
const stock = defineTerminalTool('stock', 'Current quantity', z.strictObject({}), () => ({
  message: '7',
  fields: [],
  action: null,
}));
const decide: JevDecision = async ({ questions }) => ({
  tokens: 1,
  answers: questions.difficulty
    ? { difficulty: choice('routine'), read: choice('stock') }
    : { review: choice('accept') },
});
const generate: StructuredTransport = async () => ({
  status: 'calls',
  calls: [{ name: 'stock', args: {} }],
  tokens: 7,
});

it.each([undefined, 2])(
  'restricts repeated rejected reads to a reviewed question within maxSteps=%s',
  async maxSteps => {
    const execute = vi.fn(() => ({ message: 'private', fields: [], action: null }));
    const read = defineTerminalTool('stock', 'Current quantity', z.strictObject({}), execute);
    const jev = vi
      .fn(decide)
      .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
      .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } });
    const transport = vi
      .fn<StructuredTransport>(async () => ({
        status: 'calls',
        tokens: 1,
        calls: [{ name: ReplyTool.Ask, args: { message: 'Which product?' } }],
      }))
      .mockImplementationOnce(generate)
      .mockImplementationOnce(generate);
    const agent = createStructuredAgent({
      models,
      maxSteps,
      provider: { jev, transport },
      ...requestPlan({ reads: [read] }),
    });
    const result = await agent.run('Stock?');
    expect(execute).not.toHaveBeenCalled();
    if (maxSteps === 2) {
      expect(transport).toHaveBeenCalledTimes(2);
      expect(jev).toHaveBeenCalledTimes(2);
      return;
    }
    expect(transport.mock.calls[2]?.[0].tools.map(t => t.name)).toEqual([ReplyTool.Ask]);
    expect(jev).toHaveBeenCalledTimes(3);
    expect(result.reply).toMatchObject({ message: 'Which product?' });
  },
);

it.each(['choose_control', 'fill_form'])('keeps language guidance when repairing only %s', async name => {
  const jev = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  let attempt = 0;
  const transport = vi.fn<StructuredTransport>(async () => {
    const id = ++attempt;
    const args = name === 'choose_control' ? { action: id } : { fields: [{ id, value: 'A' }] };
    return { status: 'calls', tokens: 1, calls: [{ name, args: { message: 'Proposition', ...args } }] };
  });
  const controls = [1, 2].map(id => ({
    id,
    kind: name === 'choose_control' ? ('press' as const) : ('input' as const),
  }));
  const assistant = createStructuredAgent({
    models,
    provider: { jev, transport },
    ...requestPlan({ controls }),
  });
  const result = await assistant.run('En français');
  expect(result.reply).toMatchObject({ message: 'Proposition' });
  expect(transport.mock.calls[1]![0].tools.map(tool => tool.name)).toEqual([name]);
  for (const [query] of transport.mock.calls)
    expect(JSON.stringify(query.input)).toContain('Use the requested language');
});

it('adds a read to Jev and executes it on the routine tier with no routing configuration', async () => {
  const jev = vi.fn(decide);
  const transport = vi.fn(generate);
  const privateControl = { id: 4, kind: 'input' as const, label: 'Search', filled: true, value: 'private' };
  const assistant = createStructuredAgent({
    models,
    provider: { jev, transport },
    ...requestPlan({ controls: [privateControl], reads: [stock] }),
    budget: { limitTokens: 10 },
  });
  const first = await assistant.run('Stock?');
  expect(first.reply).toMatchObject({ message: '7' });
  expect(first.usage.totalTokens).toBe(9);
  expect(jev.mock.calls[0]?.[0].questions.read?.criteria).toMatchObject({ stock: 'Current quantity' });
  expect(transport.mock.calls[0]?.[0]).toMatchObject({
    model: 'small',
    required: 'stock',
    tools: [{ name: 'stock' }],
  });
  const prompt = JSON.stringify(transport.mock.calls[0]?.[0].input);
  expect(prompt).toContain('Search');
  expect(prompt).toContain('A past result is a snapshot');
  expect(prompt).toContain('A proposal is not proof of execution');
  expect(prompt).not.toContain('private');
  expect((await assistant.run('again')).usage).toMatchObject({ budgetStopped: true, totalTokens: 1 });
  expect((await assistant.run('again')).reply).toMatchObject({ status: 429 });
  expect(transport).toHaveBeenCalledOnce();
});

it('inherits general data only when the lookup omits its own projection', () => {
  for (const [projection, general, extra] of [
    [{}, true, false],
    [{ data: {} }, false, false],
    [{ data: { stockOnly: true } }, false, true],
  ] as const) {
    const plan = requestPlan({
      sharedData: { sharedDate: '2027-01-01' },
      data: { generalOnly: true },
      controls: [{ id: 0, kind: 'input', label: 'Search' }],
      lookups: [{ tools: [stock], ...projection }],
    });
    const input = JSON.stringify(preparePlan(plan, 'stock?').prepare(0, { lookup: 'lookup' }).input);
    expect(input).toContain('sharedDate');
    expect(input.includes('generalOnly')).toBe(general);
    expect(input.includes('Search')).toBe(general);
    expect(input.includes('stockOnly')).toBe(extra);
  }
});

it('builds lookup, fallback and general choices from one registration per tool', () => {
  const read = (name: string) => defineTerminalTool(name, name, z.object({}), () => ({ message: name }));
  const price = read('price'),
    guide = read('guide'),
    extra = read('extra');
  const plan = requestPlan({
    reads: [
      { tool: price, related: true },
      { tool: read('bookings') },
      { tool: guide, fallback: false, instructions: 'public' },
    ],
    lookups: [{ tools: [stock] }],
    tools: [extra],
  });
  const names = (tools: readonly { name: string }[]) => tools.map(t => t.name);
  expect(names(plan.tools)).toEqual(['price', 'bookings', 'stock', ReplyTool.Ask]);
  expect(names(plan.branches!.lookup!.choices.lookup!.tools)).toEqual(['price', 'stock', ReplyTool.Ask]);
  expect(names(plan.branches!.lookup!.choices.other!.tools)).toContain('extra');
  const prepared = preparePlan(plan, 'stock?');
  const lookup = { lookup: 'lookup' };
  expect(names(prepared.prepare(0, { ...lookup, read: 'guide' }).tools)).toEqual(['price', 'stock', ReplyTool.Ask]);
  expect(prepared.prepare(0, { ...lookup, read: 'price' }).required).toBe('price');
  expect(prepared.prepare(0, { ...lookup, read: 'bookings' }).required).toBe('bookings');
  prepared.reconsiderRead('bookings');
  const retry = prepared.prepare(1, { ...lookup, read: 'bookings' });
  expect(retry.required).toBeUndefined();
  expect(names(retry.tools)).toEqual(['price', 'stock', ReplyTool.Ask]);
  expect(plan.directReads.instructions?.('guide')).toContain('public');
  expect(() => requestPlan({ reads: [price], tools: [price] })).toThrow(TypeError);
});

it('shares the token allowance across HTTP requests and keeps tenant scopes separate', async () => {
  const store = memoryBudgetStore();
  const jev = vi.fn(decide);
  const transport = vi.fn(generate);
  function post(scope: string, shared = true, usedTokens?: number) {
    return handleAssistant(new Request('https://app.test', { method: 'POST', body: '{}' }), {
      provider: { jev, transport },
      schema: z.object({}),
      configure: async () => ({
        models,
        message: 'Stock?',
        ...requestPlan({ reads: [stock] }),
        budget: { scope, limitTokens: 10, usedTokens, store: shared ? store : undefined },
      }),
    });
  }
  await expect(post('one', false)).rejects.toThrow('shared store');
  expect((await post('one')).status).toBe(200);
  // The first refusal spends the last token classifying. The next is denied before inference.
  expect((await post('one')).status).toBe(429);
  expect(jev).toHaveBeenCalledTimes(3);
  expect((await post('one')).status).toBe(429);
  expect(jev).toHaveBeenCalledTimes(3);
  expect((await post('two')).status).toBe(200);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(await (await post('fresh', false, 0)).json()).toMatchObject({
    meta: {
      usage: { totalTokens: 9 },
      budget: { limitTokens: 10, usedTokens: 9, remainingTokens: 1 },
    },
  });
  expect((await post('fresh', false, 10)).status).toBe(429);
  expect(transport).toHaveBeenCalledTimes(3);
});

it('offers a proposal only as a general tool and never as a grounded read', () => {
  const draft = defineProposal('draft', 'Propose changes', z.strictObject({}));
  expect(() => requestPlan({ reads: [draft] })).toThrow(TypeError);
  expect(() => requestPlan({ lookups: [{ tools: [draft] }] })).toThrow(TypeError);
  const plan = requestPlan({ lookups: [{ tools: [stock] }], tools: [draft] });
  expect(plan.tools).not.toContain(draft);
  expect(plan.branches?.lookup?.choices.other!.tools).toContain(draft);
});

it('derives reads, screen actions, models and accounting from a validated request', async () => {
  const transport = vi.fn(generate);
  const tools = vi.fn(({ message }: { message: string }) => ({
    message,
    tools: [{ ...stock, read: true }],
    budget: { limitTokens: 100, usedTokens: 4 },
  }));
  const assistant = bindRequestHandler({
    provider: { models, jev: decide, transport },
    models: { routine: 'override' },
    schema: z.object({ message: z.string().min(1) }),
    tools,
  });
  const post = (body: object) =>
    assistant.handle(new Request('https://app.test', { method: 'POST', body: JSON.stringify(body) }));
  expect((await post({ message: '' })).status).toBe(400);
  expect(tools).not.toHaveBeenCalled();
  const response = await post({
    message: 'Stock?',
    models: { routine: 'injected' },
    budget: { limitTokens: 0 },
    tools: [],
  });
  expect(await response.json()).toMatchObject({
    data: { message: '7' },
    meta: { usage: { totalTokens: 9 }, budget: { usedTokens: 13, remainingTokens: 87 } },
  });
  expect(transport.mock.calls[0]?.[0]).toMatchObject({ model: 'override', required: 'stock' });
  expect(tools).toHaveBeenCalledWith({ message: 'Stock?' }, null);
});

it('keeps lookup fallback restricted and isolates history on a selected record', async () => {
  const schema = z.object({
    message: z.string(),
    controls: z.array(z.object({ id: z.number(), kind: z.literal('press') })),
  });
  const assistant = bindRequestHandler({
    provider: { models, jev: decide, transport: generate },
    schema,
    tools: ({ message }) => ({
      message,
      isolated: true,
      selected: true,
      lookup: { key: 'inventory' },
      tools: [
        { ...stock, topic: 'inventory' },
        { ...stock, name: 'related', read: true, topic: 'inventory' },
        { ...stock, name: 'guide', read: 'reference' as const },
        { ...stock, name: 'extra' },
      ],
    }),
  });
  const input = {
    message: 'How many?',
    controls: [{ id: 1, kind: 'press' as const }],
    memory: { checkpoint: { through: 't1', summary: 'private' } },
  };
  const plan = await assistant.plan(input);
  if (plan instanceof Response) throw Error('Expected a screen plan');
  expect(plan.memory).toBeUndefined();
  expect(JSON.stringify(plan.dialogue)).not.toContain('private');
  expect(plan.hasPriorContext).toBe(true);
  expect(plan.tools.map(t => t.name)).toEqual(['related', 'stock', ReplyTool.Ask]);
  expect(plan.directReads?.tools.map(t => t.name)).toEqual(['related', 'guide']);
  expect(plan.branches?.inventory?.choices.lookup?.tools.map(t => t.name)).toEqual(['related', 'stock', ReplyTool.Ask]);
  expect(plan.branches?.inventory?.choices.other?.tools.map(t => t.name)).toContain('choose_control');
});

it('stops before collecting domain tools when access is denied', async () => {
  const tools = vi.fn(() => ({ message: 'blocked', tools: [] }));
  const assistant = bindRequestHandler({
    schema: z.object({ message: z.string() }),
    provider: { models, jev: decide, transport: generate },
    tools,
    allow: async () => false,
  });
  expect(
    (await assistant.handle(new Request('https://app.test', { method: 'POST', body: '{"message":"test"}' }))).status,
  ).toBe(429);
  expect(tools).not.toHaveBeenCalled();
});

it('keeps scoped services private, forwards progress and preserves errors and cancellation', async () => {
  const execute = vi.fn(async (_call, context, step) => {
    await step.progress?.('inventory');
    if (context.shop === 1) return { message: String(context.shop) };
    throw new Error('denied');
  });
  const tool = { ...stock, execute };
  const onError = vi.fn(() => ({ message: 'Unavailable' }));
  const [one] = bindReads([tool], { context: { shop: 1, privateKey: 'secret' } });
  const [two] = bindReads([tool], { context: { shop: 2 }, onError });
  const [strict] = bindReads([tool], { context: { shop: 2 } });
  const progress = vi.fn(async () => {});
  const call = { name: 'stock', args: { shop: 2 } };
  expect(JSON.stringify(one)).not.toContain('secret');
  expect(await one!.execute(call, { progress })).toEqual({ message: '1' });
  expect(progress).toHaveBeenCalledWith('inventory');
  expect(await two!.execute(call, {})).toEqual({ message: 'Unavailable' });
  await expect(strict!.execute(call, {})).rejects.toThrow('denied');
  await expect(two!.execute(call, { abortSignal: AbortSignal.abort() })).rejects.toThrow();
  expect(execute).toHaveBeenCalledTimes(3);
  expect(onError).toHaveBeenCalledOnce();
});

it('rejects a lookup with no supporting record instead of offering unrelated tools', async () => {
  const assistant = bindRequestHandler({
    provider: { models, jev: decide, transport: generate },
    schema: z.object({ message: z.string() }),
    tools: ({ message }) => ({ message, lookup: { key: 'stock' }, tools: [{ ...stock, topic: 'typo' }] }),
  });
  await expect(assistant.plan({ message: 'test' })).rejects.toThrow('Missing lookup');
});

it('keeps presentation tools off direct read paths by default', async () => {
  const card = tool({
    kind: ToolKind.Read,
    description: 'Display card',
    inputSchema: z.strictObject({}),
    execute: () => 'card',
  });
  const assistant = createAgent({
    model: { models, jev: decide, transport: generate },
    tools: { card },
    request: {
      schema: z.object({ message: z.string() }),
      reply: message => ({ message }),
      policies: { card: { presentation: true } },
      prepare: ({ message }) => ({ message, context: {} }),
    },
  });
  const plan = await assistant.plan({ message: 'display' });
  if (plan instanceof Response) throw Error('Expected a plan');
  expect(plan.directReads?.tools).toEqual([]);
  expect(plan.tools.map(t => t.name)).toContain('card');
});

it('assembles a restricted lookup only when its primary is available, with the visible dialogue', async () => {
  type Shop = { shop: string; allowed: boolean };
  const lookup = vi.fn(({ shop }: Shop) => ({ key: 'inventory', data: { shop } }));
  const run = vi.fn();
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Available stock',
    inputSchema: z.strictObject({}),
    execute(_, options: ToolContext<Shop>) {
      expect(options).not.toHaveProperty('messages');
      run(options.context.shop);
      return '12';
    },
  });
  const history = [{ role: 'user' as const, content: 'stock?', internal: 'private' }];
  const assistant = createAgent({
    model: { models, jev: decide, transport: generate },
    tools: { stock },
    request: {
      schema: z.object({ shop: z.string(), allowed: z.boolean() }),
      reply: message => ({ message }),
      policies: { stock: { enabled: (ctx: Shop) => ctx.allowed, lookup } },
      prepare: ctx => ({
        message: 'stock?',
        history,
        facts: { selectedRecord: ctx.allowed ? 0 : [] },
        selected: ctx.allowed ? true : undefined,
        isolated: true,
        context: ctx,
      }),
    },
  });
  const denied = await assistant.plan({ shop: 'south', allowed: false });
  if (denied instanceof Response) throw Error('Expected plan');
  expect(denied.branches).toBeUndefined();
  expect(denied.hasPriorContext).toBe(false);
  expect(lookup).not.toHaveBeenCalled();
  const plan = await assistant.plan({
    shop: 'north',
    allowed: true,
    memory: { checkpoint: { through: 'old', summary: 'secret' } },
  });
  if (plan instanceof Response) throw Error('Expected plan');
  expect(plan.hasPriorContext).toBe(true);
  expect(plan.memory).toBeUndefined();
  expect(JSON.stringify(plan.dialogue)).not.toContain('private');
  expect(plan.directReads?.tools).toEqual([]);
  const branch = plan.branches!.inventory!.choices.lookup!;
  expect(branch.data).toEqual({ shop: 'north' });
  expect(branch.tools.map(t => t.name)).toEqual(['stock', ReplyTool.Ask]);
  await branch.tools[0]!.execute!(
    { name: 'stock', args: {} },
    { answer: async () => undefined, compose: async () => undefined },
  );
  expect(run).toHaveBeenCalledWith('north');
});

it('rejects competing primary lookups before inference', async () => {
  const assistant = bindRequestHandler({
    provider: { models, jev: decide, transport: generate },
    schema: z.object({}),
    tools: () => ({
      message: '?',
      tools: [
        { ...stock, lookup: { key: 'inventory' } },
        { ...stock, name: 'second', lookup: { key: 'inventory' } },
      ],
    }),
  });
  await expect(assistant.plan({})).rejects.toThrow('one primary lookup');
});

it('uses only server-provided scope and budget with portable reads on HTTP', async () => {
  const transport = vi.fn(generate);
  const execute = vi.fn((_input: object, request: ToolContext<{ user: string }>) => {
    expect(request.context.user).toBe('private-owner');
    expect(request).not.toHaveProperty('messages');
    return '7';
  });
  const assistant = createAgent({
    model: { models, jev: decide, transport },
    tools: {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Read stock',
        inputSchema: z.strictObject({}),
        execute,
      }),
    },
    request: {
      schema: z.object({ message: z.string().min(1) }),
      budget: { limitTokens: 20, usedTokens: 2 },
      instructions: 'Read inventory',
      reply: message => ({ message }),
      prepare: ({ message }) => ({
        message,
        context: message === 'no access' ? null : { user: 'private-owner' },
      }),
    },
  });
  const denied = await assistant.plan({ message: 'no access' });
  if (denied instanceof Response) throw Error('Expected plan');
  expect(denied.tools.map(t => t.name)).not.toContain('stock');
  const res = await assistant.handle(
    new Request('https://app.test', {
      method: 'POST',
      body: JSON.stringify({ message: 'stock?', context: { user: 'other' }, budget: { limitTokens: 0 } }),
    }),
  );
  const body = await res.json();
  expect(body).toMatchObject({
    data: { message: '7' },
    meta: { budget: { limitTokens: 20, usedTokens: 11 } },
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(JSON.stringify(transport.mock.calls)).toContain('Read inventory');
  expect(JSON.stringify([body, transport.mock.calls])).not.toContain('private-owner');
});

it('offers only explicit renderers without scope and rejects collisions even with disabled tools', async () => {
  const card = tool({
    kind: ToolKind.Read,
    description: 'Read',
    inputSchema: z.strictObject({}),
    execute: () => 'display',
  });
  const app = createAgent({
    model: { models, jev: decide, transport: generate },
    tools: { stock: card },
    request: {
      schema: z.object({ message: z.string() }),
      reply: message => ({ message }),
      prepare: ({ message }) => ({ message, context: null }),
      presentation: ({ message }) => ({
        [message]: tool({
          kind: ToolKind.Read,
          description: 'Display',
          inputSchema: z.strictObject({}),
          execute: () => 'display',
        }),
      }),
    },
  });
  const plan = await app.plan({ message: 'card' });
  if (plan instanceof Response) throw Error('Expected plan');
  expect(plan.directReads?.tools).toEqual([]);
  expect(plan.tools.map(t => t.name)).not.toContain('stock');
  expect(plan.tools.find(t => t.name === 'card')?.presentation).toBe(true);
  await expect(app.plan({ message: 'stock' })).rejects.toThrow('Duplicate presentation tool');
});

it('keeps a partial classification and a rejected read within the safe fallback', () => {
  const guide = { ...stock, name: 'guide' };
  const bookings = { ...stock, name: 'bookings' };
  const plan = requestPlan({
    reads: [{ tool: guide, fallback: false }, bookings],
    lookups: [{ tools: [stock] }],
  });
  const prepared = preparePlan(plan, 'how many?');
  expect(prepared.prepare(0, { read: 'guide', lookup: 'other' }).required).toBe('guide');
  expect(prepared.prepare(0, { read: 'guide' }).tools).toEqual(plan.tools);
  expect(prepared.prepare(0, { read: 'guide', lookup: 'invalid' }).tools).toEqual(plan.tools);
  expect(prepared.prepare(0, { read: 'bookings' }).required).toBe('bookings');
  prepared.reconsiderRead('bookings');
  expect(prepared.prepare(1, { read: 'bookings' }).tools).toEqual(plan.tools);
});

it('asks a single question for independent lookups and keeps evidence and helpers separate', async () => {
  const assistant = bindRequestHandler({
    provider: { models, jev: decide, transport: generate },
    schema: z.object({}),
    tools: () => ({
      message: '?',
      tools: [
        { ...stock, lookup: { key: 'inventory', data: { warehouse: 1 } } },
        { ...stock, name: 'orders', lookup: { key: 'sales', data: { shop: 2 } } },
        { ...stock, name: 'basis', topic: 'sales', read: true },
        { ...stock, name: 'guide', read: 'reference' as const },
      ],
    }),
  });
  const plan = await assistant.plan({});
  if (plan instanceof Response) throw Error('Expected plan');
  const prepared = preparePlan(plan, '?');
  expect(Object.keys(prepared.questions)).toEqual(['lookup']);
  const names = (metadata: Record<string, string>) => prepared.prepare(0, metadata).tools.map(t => t.name);
  expect(names({ lookup: 'sales' })).toEqual(['basis', 'orders', ReplyTool.Ask]);
  expect(names({ lookup: 'sales', read: 'basis' })).toEqual(['basis']);
  const directInput = prepared.prepare(0, { lookup: 'sales', read: 'basis' }).input;
  expect(directInput).toContainEqual({ role: 'user', content: JSON.stringify({ shop: 2 }) });
  expect(JSON.stringify(directInput)).not.toContain('warehouse');
  expect(names({ lookup: 'inventory', read: 'basis' })).toEqual(['stock', ReplyTool.Ask]);
  expect(JSON.stringify(prepared.prepare(0, { lookup: 'inventory', read: 'basis' }).input)).toContain('warehouse');
  expect(names({ lookup: 'inventory', read: 'guide' })).toEqual(['stock', ReplyTool.Ask]);
  expect(names({})).toEqual(['basis', 'stock', 'orders', ReplyTool.Ask]);
  expect(JSON.stringify(prepared.prepare(0, { lookup: 'sales' }).input)).not.toContain('warehouse');
});

it('projects prior dialogue before routing and generation without interpreting application field names', async () => {
  const jev = vi.fn(decide);
  const transport = vi.fn(generate);
  const assistant = createAgent({
    model: { models, jev, transport },
    tools: {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Read',
        inputSchema: z.strictObject({}),
        execute: () => '7',
      }),
    },
    request: {
      schema: z.object({}),
      reply: message => ({ message }),
      prepare: () => ({
        message: 'stock?',
        context: {},
        history: [
          { role: 'assistant' as const, content: 'earlier', internal: 'private-key' },
          { role: 'user' as const, content: 'stock?', internal: 'private-key' },
        ],
      }),
    },
  });
  await assistant.handle(new Request('https://app.test', { method: 'POST', body: '{}' }));
  for (const calls of [jev.mock.calls, transport.mock.calls]) {
    expect(JSON.stringify(calls)).toContain('earlier');
    expect(JSON.stringify(calls)).not.toContain('private-key');
  }
});

it('shares the application reply format between acknowledgements and follow-up tools', async () => {
  const assistant = createAgent({
    model: { models, jev: decide, transport: generate },
    tools: {
      stock: tool({
        kind: ToolKind.Read,
        description: 'Read',
        inputSchema: z.strictObject({}),
        execute: () => '7',
      }),
    },
    request: {
      schema: z.object({}),
      policies: { stock: { lookup: { key: 'inventory' } } },
      reply: message => ({ message, kind: 'notice' }),
      prepare: () => ({
        message: 'thanks',
        context: {},
        acknowledgement: 'welcome',
        history: [
          { role: 'assistant' as const, content: '7' },
          { role: 'user' as const, content: 'thanks' },
        ],
      }),
    },
  });
  const plan = await assistant.plan({});
  if (plan instanceof Response) throw Error('Expected plan');
  const expected = { message: 'welcome', kind: 'notice' };
  expect(plan.constraints?.thanks?.reply).toEqual(expected);
  const closing = plan.tools.find(t => t.name === 'acknowledge_answer')!;
  expect(
    await closing.execute!(
      { name: closing.name, args: {} },
      { answer: async () => undefined, compose: async () => undefined },
    ),
  ).toEqual(expected);
});
