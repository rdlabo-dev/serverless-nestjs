import { ToolKind } from '../tools/define.js';
import { prepareReads } from './reads.js';
import { requestPlan } from './plan.js';
import { bindRequestHandler } from './handler.js';
import { tool } from '../tools/registry.js';
import type { ToolContext } from '../types/tool.js';
import { preparePlan } from '../agent/structured-plan.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAgent, memoryBudgetStore } from '../index.js';
import { createStructuredAgent } from '../agent/response.js';
import { ReplyTool } from '../structured.js';
import { defineTerminalTool } from '../tools/terminal.js';
import { defineProposal } from '../tools/terminal.js';
import { handleAssistant } from '../agent/response.js';
import type { JevDecision, StructuredTransport } from '../types/provider.js';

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

it('reconsiders a rejected read only among authorized reads', () => {
  const plan = requestPlan({ reads: [stock], sharedData: { day: 'today' }, data: { stock: 1 } });
  const prepared = preparePlan(plan, 'stock?');
  expect(prepared.prepare(0, { read: 'stock' }).required).toBe('stock');
  prepared.reconsiderRead('stock');
  const retry = prepared.prepare(1, { read: 'stock' });
  expect(retry.required).toBeUndefined();
  expect(retry.tools).toEqual([stock]);
  expect(JSON.stringify(retry.input)).toContain('today');
  expect(() => requestPlan({ reads: [stock], tools: [stock] })).toThrow(TypeError);
  expect(() => requestPlan({ reads: [{ ...stock, presentation: true }] })).toThrow(TypeError);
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
  const plan = requestPlan({ reads: [stock], tools: [draft] });
  expect(plan.tools).toContain(draft);
  expect(plan.directReads.tools).toEqual([stock]);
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

it('isolates history on a selected record', async () => {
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
      tools: [stock],
      selected: true,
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
  expect(plan.directReads?.tools.map(t => t.name)).toEqual(['stock']);
  expect(plan.tools.map(t => t.name)).toContain('choose_control');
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
  const execute = vi.fn(async (_call: object, { context, progress }: ToolContext<{ shop: number }>) => {
    await progress?.('inventory');
    if (context.shop === 1) return { message: String(context.shop) };
    throw new Error('denied');
  });
  const tools = {
    stock: tool({ kind: ToolKind.Read, description: 'Read', inputSchema: z.object({ shop: z.number() }), execute }),
  };
  const reply = (message: string) => ({ message });
  const onError = vi.fn(() => ({ message: 'Unavailable' }));
  const bind = prepareReads({ tools, reply });
  const services = { shop: 1, privateKey: 'secret' };
  const [one] = bind(services);
  const [two] = prepareReads({ tools, reply, onToolError: onError })({ shop: 2 });
  const [strict] = bind({ shop: 2 });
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

it('keeps presentation tools off direct read paths by default', async () => {
  const card = tool({
    kind: ToolKind.Read,
    description: 'Display card',
    inputSchema: z.strictObject({}),
    execute: () => 'card',
  });
  const assistant = createAgent({
    model: { models, jev: decide, transport: generate },
    tools: {},
    request: {
      schema: z.object({ message: z.string() }),
      reply: message => ({ message }),
      presentation: (_, context) => (context ? { card } : undefined),
      prepare: ({ message }) => ({ message, context: {} }),
    },
  });
  const plan = await assistant.plan({ message: 'display' });
  if (plan instanceof Response) throw Error('Expected a plan');
  expect(plan.directReads?.tools).toEqual([]);
  expect(plan.tools.map(t => t.name)).toContain('card');
  await expect(plan.read('card', {})).rejects.toThrow('Unavailable read');
});

it('binds only enabled reads and projects the visible dialogue', async () => {
  type Shop = { shop: string; allowed: boolean };
  const run = vi.fn();
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Available stock',
    enabled: (ctx: Shop) => ctx.allowed,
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
  expect(denied.directReads?.tools).toEqual([]);
  expect(denied.hasPriorContext).toBe(false);
  const plan = await assistant.plan({
    shop: 'north',
    allowed: true,
    memory: { checkpoint: { through: 'old', summary: 'secret' } },
  });
  if (plan instanceof Response) throw Error('Expected plan');
  expect(plan.hasPriorContext).toBe(true);
  expect(plan.memory).toBeUndefined();
  expect(JSON.stringify(plan.dialogue)).not.toContain('private');
  expect(plan.directReads?.tools.map(t => t.name)).toEqual(['stock']);
  await plan.read('stock', {});
  expect(run).toHaveBeenCalledWith('north');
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

it.each(['selected', 'unselected', 'denied', 'retry'])('sends only public screen inputs during %s', async mode => {
  const execute = vi.fn(() => '7');
  const secret = vi.fn(() => 'private-result');
  const jev = vi.fn(decide);
  if (mode === 'retry')
    jev
      .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
      .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } });
  let attempts = 0;
  const transport = vi.fn<StructuredTransport>(async query =>
    mode === 'denied' || (mode === 'retry' && ++attempts > 1)
      ? { status: 'calls', tokens: 1, calls: [{ name: ReplyTool.Ask, args: { message: 'Which shop?' } }] }
      : generate(query),
  );
  const agent = createAgent({
    model: { models, jev, transport },
    tools: {
      stock: tool({ kind: ToolKind.Read, description: 'Available stock', inputSchema: z.object({}), execute }),
      private_sales: tool({
        kind: ToolKind.Read,
        description: 'private-sales',
        inputSchema: z.object({}),
        enabled: false,
        execute: secret,
      }),
    },
    request: {
      schema: z.object({}),
      prepare: () => ({
        message: 'stock?',
        context: mode === 'denied' ? null : { credential: 'private-key' },
        sharedData: { screen: 'Shop' },
        ...(mode === 'selected'
          ? { selection: { kind: 'product', load: async () => ({ label: 'public-wine' }) } }
          : {}),
      }),
    },
  });
  await agent.run({});
  expect(transport).toHaveBeenCalled();
  const sent = JSON.stringify([jev.mock.calls, transport.mock.calls]);
  expect(sent).not.toMatch(/private[-_]/);
  expect(sent.includes('public-wine')).toBe(mode === 'selected');
  expect(secret).not.toHaveBeenCalled();
  if (mode === 'denied' || mode === 'retry') expect(execute).not.toHaveBeenCalled();
  else expect(execute).toHaveBeenCalledOnce();
  if (mode === 'denied') expect(transport.mock.calls[0]![0].tools.map(t => t.name)).not.toContain('stock');
  if (mode === 'retry') expect(transport.mock.calls.length).toBeGreaterThan(1);
});

it.each([false, true])('uses the localized acknowledgement without generation (follow-up %s)', async followUp => {
  const transport = vi.fn(generate);
  const jev: JevDecision = async () => ({
    tokens: 1,
    answers: { difficulty: choice('routine'), constraint: choice('thanks') },
  });
  const agent = createAgent({
    model: { models, transport, jev },
    tools: {},
    request: {
      schema: z.object({}),
      prepare: () => ({
        context: {},
        message: 'Thanks',
        acknowledgement: 'Welcome',
        history: followUp
          ? [
              { role: 'assistant' as const, content: '7' },
              { role: 'user' as const, content: 'Thanks' },
            ]
          : [],
      }),
    },
  });
  expect(await agent.run({})).toMatchObject({ text: 'Welcome' });
  expect(transport).not.toHaveBeenCalled();
});
