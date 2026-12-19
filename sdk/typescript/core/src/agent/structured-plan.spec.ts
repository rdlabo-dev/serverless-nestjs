import { lookup as readMarker, evidenceInstructions } from '../tools/reads.js';
import { Observation } from '../conversation/observation.js';
import { expect, it, vi } from 'vitest';
import { createAgent, tool, ToolKind } from '../index.js';
import prompts from '../loop/prompts.js';
import { prepareStructured, structuredRuntime } from './structured.js';
import { ReplyTool, replyTools } from '../tools/replies.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { JevDecision, StructuredTransport } from '../types/provider.js';
import { renderDialogue } from '../context/dialogue.js';
import { z } from 'zod';

function reply(name: ReplyTool, tools = replyTools()) {
  return tools.find(tool => tool.name === name)!;
}

function asRead<T extends object>(tool: T) {
  return { ...tool, [readMarker]: true as const };
}
const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
function choice(choice: string) {
  return { type: 'choice', choice, confidence: 1 };
}
const jev: JevDecision = async ({ questions }) => ({
  tokens: 1,
  answers: questions.difficulty ? { difficulty: choice('routine') } : { review: choice('accept') },
});
const fallback = defineTerminalTool('clarify', 'Ask', z.object({}), () => 'clarify');
const common = {
  tools: [fallback],
  instructions: 'base',
  aborted: () => 'stopped',
  exhausted: () => 'exhausted',
  unavailable: () => 'offline',
};
function call(name: string, args: unknown = {}) {
  return {
    status: 'calls' as const,
    tokens: 2,
    calls: [{ name, args }],
  };
}

it('uses only the active reads for classification, generation and evidence guidance', async () => {
  const decide = vi.fn(jev);
  const transport = vi.fn<StructuredTransport>(async () => call('answer_question', { message: 'Hello' }));
  const model = Object.assign(() => ({ jev: decide, transport }), { models });
  const stock = tool({ kind: ToolKind.Read, description: 'Private inventory', enabled: false, execute: () => 1 });
  await createAgent({ model, tools: { stock } }).run('Hello');
  expect(decide.mock.calls[0]![0].questions.read).toBeUndefined();
  const query = transport.mock.calls[0]![0];
  expect(query.tools.map(tool => tool.name)).not.toContain('stock');
  expect(query.input).not.toContainEqual(
    expect.objectContaining({ content: expect.stringContaining(evidenceInstructions) }),
  );
});

it('binds the provider once while reviewing each proposed action without granting approval', async () => {
  const decide = vi.fn(jev);
  const transport = vi.fn<StructuredTransport>(async () => call('reserve'));
  const connect = vi.fn(() => ({ jev: decide, transport }));
  const execute = vi.fn(() => 'written');
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.strictObject({}),
    approval: 'required',
    preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
    execute,
  });
  const agent = createAgent({ model: Object.assign(connect, { models }), tools: { reserve } });
  for (const message of ['Reserve one', 'Reserve another']) {
    const result = await agent.run(message);
    expect(result.text).toContain('Confirmation required');
  }
  expect(connect).toHaveBeenCalledOnce();
  expect(decide.mock.calls.filter(([request]) => request.questions.review)).toHaveLength(2);
  expect(execute).not.toHaveBeenCalled();
});

it('uses the default tools for an unknown classification and adds retry instructions once', async () => {
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('lookup'))
    .mockResolvedValueOnce(call('clarify'));
  const result = await structuredRuntime<string>({
    ...common,
    connection: prepareStructured({
      models,
      provider: { transport, jev: async () => ({ tokens: 1, answers: { review: choice('accept') } }) },
    }),
  }).ask('stock?', new Observation());
  expect(result.reply).toBe('clarify');
  expect(transport.mock.calls[1][0]).toMatchObject({
    model: 'large',
    input: [{ content: 'base ' + prompts.retryStep }, { content: 'stock?' }],
    tools: [{ name: 'clarify' }],
  });
});
it('declines before classification or inference', async () => {
  const decision = vi.fn(jev);
  const transport = vi.fn<StructuredTransport>();
  const result = await structuredRuntime<string>({
    ...common,
    connection: prepareStructured({ models, provider: { jev: decision, transport } }),
    budget: { maxOutputTokens: 20, reserve: async () => ({ reply: 'denied' }) },
  }).ask('stock?', new Observation());
  expect(result).toMatchObject({ reply: 'denied', usage: { totalTokens: 0 } });
  for (const fn of [decision, transport]) expect(fn).not.toHaveBeenCalled();
});
it.each(['abort', 'throw'])('settles one hold on %s', async mode => {
  const settle = vi.fn();
  const controller = new AbortController();
  const assistant = structuredRuntime<string>({
    ...common,
    budget: { maxOutputTokens: 10, reserve: async () => ({ settle }) },
    connection: prepareStructured({
      models,
      provider: {
        jev,
        async transport() {
          if (mode === 'throw') throw new Error('offline');
          controller.abort();
          return call('clarify');
        },
      },
    }),
  });
  const reply = assistant.ask('stock?', new Observation(), controller.signal);
  if (mode === 'throw') await expect(reply).rejects.toMatchObject({ cause: new Error('offline') });
  else expect((await reply).reply).toBe('stopped');
  expect(settle).toHaveBeenCalledOnce();
  expect(settle.mock.calls[0][0].totalTokens).toBe(mode === 'throw' ? 1 : 3);
});
it('preserves observation indices across omitted events and only serializes projected facts', () => {
  const history = renderDialogue<{ count: number; private: string }>(
    { messages: ['stock?', 'event', 'answer'], observations: [{ turn: 2, count: 7, private: 'secret' }] },
    (text, context, turn) =>
      turn === 1
        ? undefined
        : context
          ? { role: 'assistant', content: { count: context.count, turn } }
          : { role: 'user', content: text },
  );
  expect(history).toEqual([
    { role: 'user', content: 'stock?' },
    { role: 'assistant', content: '{"count":7,"turn":2}' },
  ]);
});

it('classifies with the six preceding projected messages and the current question once', async () => {
  const dialogue = Array.from({ length: 9 }, (_, i) => ({
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: String(i),
  }));
  const decide = vi.fn(jev);
  const assistant = structuredRuntime<string>({
    ...common,
    dialogue,
    connection: prepareStructured({ models, provider: { jev: decide, transport: async () => call('clarify') } }),
  });
  await assistant.ask('8', new Observation());
  expect(decide.mock.calls[0]?.[0].state).toEqual({
    question: '8',
    hasPriorContext: true,
    dialogue: dialogue.slice(2, 8),
  });
});

it('derives read choices and replans a rejected lookup on a stronger model without exposing other actions', async () => {
  const first = vi.fn(() => 'wrong');
  const second = vi.fn(() => 'right');
  const reads = [
    defineTerminalTool('stock', 'Inventory', z.object({}), first),
    defineTerminalTool('sales', 'Revenue', z.object({}), second),
  ];
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('sales'))
    .mockResolvedValueOnce(call('answer_question', { message: 'right' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('retry') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const assistant = structuredRuntime<string | { message: string }>({
    ...common,
    tools: [fallback, reply(ReplyTool.Answer), ...reads.map(asRead)],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  });
  const result = await assistant.ask('sales?', Object.assign(new Observation(), { reviewAnswers: true }));
  expect(result.reply).toEqual({ message: 'right' });
  expect(result.usage.totalTokens).toBe(10);
  expect(decide.mock.calls[0]?.[0].questions.read?.criteria).toEqual({
    stock: 'Inventory',
    sales: 'Revenue',
    other: expect.any(String),
  });
  expect(transport.mock.calls[0]?.[0]).toMatchObject({
    required: 'stock',
    model: 'small',
    tools: [{ name: 'stock' }],
  });
  expect(transport.mock.calls[1]?.[0]).toMatchObject({
    required: undefined,
    model: 'medium',
    tools: [{ name: 'stock' }, { name: 'sales' }],
  });
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
});

it('keeps the default plan on an uncertain direct read and rejects reserved names', async () => {
  const transport = vi.fn<StructuredTransport>(async () => call('clarify'));
  const decide: JevDecision = async input =>
    input.questions.difficulty
      ? {
          tokens: 1,
          answers: { difficulty: choice('routine'), read: { ...choice('lookup'), confidence: 0.79 } },
        }
      : jev(input);
  const lookup = defineTerminalTool('lookup', 'Lookup', z.object({}), () => 'read');
  const assistant = structuredRuntime<string>({
    ...common,
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
    tools: [...common.tools, asRead(lookup)],
  });
  expect((await assistant.ask('stock?', new Observation())).reply).toBe('clarify');
  expect(transport.mock.calls[0]?.[0].tools.map(t => t.name)).toEqual(['clarify', 'lookup']);
  await expect(
    structuredRuntime<string>({
      ...common,
      connection: prepareStructured({ models, provider: { jev, transport } }),
      tools: [...common.tools, ...[lookup, lookup].map(asRead)],
    }).ask('stock?', new Observation()),
  ).rejects.toThrow('unique');
});

it('can ask after a narrowed read without restoring unrelated tools or accepting a rejected question', async () => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), read);
  const ask = reply(ReplyTool.Ask);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('ask_user', { message: 'Which day?' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('retry') } });
  const assistant = structuredRuntime<string | { message: string }>({
    ...common,
    invocationLimits: { maxSteps: 2 },
    tools: [fallback, ask, asRead(stock)],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  });
  expect((await assistant.ask('stock?', Object.assign(new Observation(), { reviewAnswers: true }))).reply).toBe(
    'exhausted',
  );
  expect(read).not.toHaveBeenCalled();
  expect(transport.mock.calls.map(([q]) => q.tools.map(t => t.name))).toEqual([['stock'], ['ask_user']]);
  expect(decide.mock.calls[2]![0].questions.review!.criteria).not.toHaveProperty('arguments');
  expect(decide.mock.calls[2]![0].questions.review!.criteria).not.toHaveProperty('clarify');
});

it.each([undefined, 2])('preserves a final review outage with maxSteps=%s', async maxSteps => {
  const execute = vi.fn(() => 'stock');
  const read = defineTerminalTool('inventory', 'Stock', z.object({ day: z.number() }), execute);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('inventory', { day: 1 }))
    .mockResolvedValueOnce(call('inventory', { day: 2 }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({
      tokens: 1,
      answers: { difficulty: choice('routine'), read: choice('inventory') },
    })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } })
    .mockResolvedValueOnce({ tokens: 1, answers: {} });
  const agent = structuredRuntime<string>({
    ...common,
    invocationLimits: { maxSteps },
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
    tools: [...common.tools, asRead(read)],
  });
  expect((await agent.ask('Stock on day 2?', new Observation())).reply).toBe('offline');
  expect(transport).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});

it('never executes rejected parameters repeated with reordered keys', async () => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({ day: z.number(), sku: z.string() }), read);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock', { day: 1, sku: 'a' }))
    .mockResolvedValueOnce(call('stock', { sku: 'a', day: 1 }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } });
  const assistant = structuredRuntime<string>({
    ...common,
    tools: [stock],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  });
  expect((await assistant.ask('stock on day 2?', new Observation())).reply).toBe('exhausted');
  expect(read).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[1]![0].input.at(-1)).toEqual({
    role: 'user',
    content: JSON.stringify({ rejectedArguments: { day: 1, sku: 'a' } }),
  });
});

it.each(['clarify', 'blocked'] as const)('narrows a %s repair to a trusted reply at the same tier', async reason => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), read);
  const replies = replyTools();
  const target = reply(reason === 'clarify' ? ReplyTool.Ask : ReplyTool.Blocker, replies);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call(target.name, { message: 'Check the date' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice(reason) } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const assistant = structuredRuntime<string | { message: string }>({
    ...common,
    tools: [...replies, fallback, asRead(stock)],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  });
  expect((await assistant.ask('stock?', new Observation())).reply).toMatchObject({ message: 'Check the date' });
  expect(read).not.toHaveBeenCalled();
  expect(transport.mock.calls[1]![0]).toMatchObject({
    model: 'small',
    required: target.name,
    tools: [{ name: target.name }],
  });
});

it('does not authorize a custom operation named ask_user during a restricted lookup', async () => {
  const execute = vi.fn(() => 'unexpected');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), execute);
  const custom = defineTerminalTool('ask_user', 'Side effect', z.object({}), execute);
  const transport = vi.fn<StructuredTransport>().mockResolvedValueOnce(call('stock'));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } });
  const result = await structuredRuntime<string>({
    ...common,
    tools: [custom, asRead(stock)],
    connection: prepareStructured({ models, provider: { jev: decide, transport } }),
  }).ask('stock?', new Observation());
  expect(result.reply).toBe('exhausted');
  expect(transport).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it('restricts a lookup repair to reads in the current selection', async () => {
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), () => 'verified');
  const action = defineTerminalTool('write', 'Save', z.object({}), () => 'saved');
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('write'))
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('answer_question', { message: 'verified' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('other') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('lookup') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const result = await structuredRuntime<string | { message: string }>({
    ...common,
    tools: [asRead(stock), action, reply(ReplyTool.Answer)],
    connection: prepareStructured({ models, provider: { jev: decide, transport } }),
  }).ask('stock?', new Observation());
  expect(result.reply).toEqual({ message: 'verified' });
  expect(transport.mock.calls[1]![0]).toMatchObject({ model: 'small', tools: [{ name: 'stock' }] });
});

it('keeps a revision of a clarification inside the reply path', async () => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), read);
  const ask = reply(ReplyTool.Ask);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('ask_user', { message: 'Where?' }))
    .mockResolvedValueOnce(call('ask_user', { message: 'Which day?' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('retry') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const result = await structuredRuntime<string | { message: string }>({
    ...common,
    tools: [ask, asRead(stock)],
    invocationLimits: { maxSteps: 3 },
    connection: prepareStructured({ models, provider: { jev: decide, transport } }),
  }).ask('stock?', Object.assign(new Observation(), { reviewAnswers: true }));
  expect(result.reply).toMatchObject({ message: 'Which day?' });
  expect(transport.mock.calls.map(([q]) => q.required)).toEqual(['stock', 'ask_user', 'ask_user']);
  expect(read).not.toHaveBeenCalled();
});

it('keeps clarification available after a rejected direct read is replanned', async () => {
  const execute = vi.fn(() => 'unexpected');
  const reads = ['stock', 'sales'].map(name => defineTerminalTool(name, name, z.object({}), execute));
  const ask = reply(ReplyTool.Ask);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('sales'))
    .mockResolvedValueOnce(call('ask_user', { message: 'Which day?' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('lookup') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const result = await structuredRuntime<string | { message: string }>({
    ...common,
    tools: [ask, ...reads.map(asRead)],
    invocationLimits: { maxSteps: 4 },
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  }).ask('sales?', new Observation());
  expect(result.reply).toMatchObject({ message: 'Which day?' });
  expect(transport.mock.calls[2]![0].tools.map(t => t.name)).toEqual(['ask_user']);
  expect(execute).not.toHaveBeenCalled();
});

it.each(Object.values(ReplyTool))('returns an approved %s at the exact token limit', async name => {
  const tool = reply(name);
  const result = await structuredRuntime<string | { message: string }>({
    ...common,
    tools: [tool],
    invocationLimits: { maxTokens: 4 },
    connection: prepareStructured({
      models,
      provider: { jev, transport: async () => call(tool.name, { message: 'approved' }) },
    }),
  }).ask('stock?', Object.assign(new Observation(), { reviewAnswers: true }));
  expect(result.reply).toMatchObject({ message: 'approved' });
  expect(result.usage.totalTokens).toBe(4);
  expect(result.usage.budgetStopped).toBeUndefined();
});

it('never treats an operation with a reply name as budget-free', async () => {
  const execute = vi.fn(() => 'unexpected');
  const tool = defineTerminalTool('answer_question', 'Write', z.object({}), execute);
  const result = await structuredRuntime<string>({
    ...common,
    tools: [tool],
    invocationLimits: { maxTokens: 4 },
    connection: prepareStructured({ models, provider: { jev, transport: async () => call(tool.name) } }),
  }).ask('stock?', new Observation());
  expect(result.usage.budgetStopped).toBe(true);
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  ['clarify', 'ask_user'],
  ['blocked', 'explain_blocker'],
])('never redirects %s to a same-name operation in the active selection', async (reason, name) => {
  const execute = vi.fn(() => 'ran');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), execute);
  const collision = defineTerminalTool(name, 'Custom operation', z.object({}), execute);
  const transport = vi.fn<StructuredTransport>(async () => call('stock'));
  const decide = vi
    .fn(jev)
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice(reason) } });
  const result = await structuredRuntime({
    ...common,
    tools: [stock, collision],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  }).ask('stock?', new Observation());
  expect(result.reply).toBe('exhausted');
  expect(transport).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it('compares rejected calls after trimming, defaults and stripping unknown fields', async () => {
  const execute = vi.fn(() => 'ran');
  const stock = defineTerminalTool(
    'stock',
    'Stock',
    z.object({ sku: z.string().trim(), day: z.number().default(1) }),
    execute,
  );
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock', { sku: 'white ', ignored: true }))
    .mockResolvedValueOnce(call('stock', { sku: ' white', day: 1 }));
  const decide = vi
    .fn(jev)
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } });
  const result = await structuredRuntime({
    ...common,
    invocationLimits: { maxSteps: 2 },
    tools: [stock],
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
  }).ask('red stock?', new Observation());
  expect(result.reply).toBe('exhausted');
  expect(decide.mock.calls[1]![0].state.proposal).toEqual({
    calls: [{ name: 'stock', args: { sku: 'white', day: 1 } }],
  });
  expect(decide).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});

it('rebuilds only pending context after overflow and reviews the exact retry input', async () => {
  const older = 'pending'.repeat(800);
  const memory = { checkpoint: { through: 'a', summary: 'verified' }, pending: [{ id: 'b', text: older }] };
  const prompts: string[] = [];
  const transport: StructuredTransport = async ({ input }) => {
    prompts.push(JSON.stringify(input));
    if (prompts.length === 1) return { status: 'unavailable', tokens: 3, reason: 'context_length_exceeded' };
    return call('clarify');
  };
  const decide = vi.fn(jev);
  const result = await structuredRuntime({
    ...common,
    connection: prepareStructured({ models, provider: { transport, jev: decide } }),
    memory,
  }).ask('current', new Observation());
  expect(result.reply).toBe('clarify');
  expect(prompts[0]).toContain(older);
  expect(prompts[1]).not.toContain(older);
  expect(prompts[1]).toContain('verified');
  expect(prompts[1]).toContain('missingHistory');
  expect(prompts[1]).toContain('current');
  const retry = JSON.parse(prompts[1]!);
  const state = decide.mock.calls.at(-1)![0].state;
  expect(retry.pop()).toEqual({ role: 'user', content: state.question });
  expect(state.messages).toEqual(retry);
  expect(memory.pending[0]?.text).toBe(older);
  expect(result.usage.totalTokens).toBe(7);
});
it('settles a charged transient failure without retrying beyond the grant', async () => {
  const transport = vi.fn<StructuredTransport>(async () => ({
    status: 'unavailable',
    reason: 'transient',
    tokens: 3,
    retryAfterMs: 0,
  }));
  const settle = vi.fn();
  const result = await structuredRuntime({
    ...common,
    connection: prepareStructured({ models, provider: { jev, transport } }),
    budget: { maxOutputTokens: 10, reserve: async () => ({ grantedTokens: 4, settle }) },
  }).ask('current', new Observation());
  expect(result.usage).toMatchObject({ budgetStopped: true, totalTokens: 4 });
  expect(transport).toHaveBeenCalledOnce();
  expect(settle).toHaveBeenCalledOnce();
  expect(settle.mock.calls[0]?.[0].totalTokens).toBe(4);
});

it('refits pending turns when a repair selects a smaller model window', async () => {
  const memory = { pending: [{ text: 'old'.repeat(3000) }, { text: 'newer fact' }] };
  const requests: { model: string; input: unknown[] }[] = [];
  const transport: StructuredTransport = async ({ model, input }) => {
    requests.push({ model, input });
    return requests.length === 1 ? call('unknown') : call('clarify');
  };
  const result = await structuredRuntime({
    ...common,
    connection: prepareStructured({
      models,
      modelInputBytes: { small: 16000, medium: 2000 },
      provider: { jev, transport },
    }),
    memory,
  }).ask('current', new Observation());
  expect(result.reply).toBe('clarify');
  expect(requests.map(x => x.model)).toEqual(['small', 'medium']);
  expect(JSON.stringify(requests[0])).toContain('old'.repeat(3000));
  expect(JSON.stringify(requests[1])).toContain('newer fact');
  expect(JSON.stringify(requests[1])).toContain('missingHistory');
  expect(JSON.stringify(requests[1])).toContain('current');
  expect(JSON.stringify(requests[1])).not.toContain('old'.repeat(3000));
});
it('never removes mandatory input to force a fit', async () => {
  const transport = vi.fn<StructuredTransport>();
  const result = await structuredRuntime({
    ...common,
    connection: prepareStructured({ models, modelInputBytes: { small: 128 }, provider: { jev, transport } }),
  }).ask('€'.repeat(90), new Observation());
  expect(transport).not.toHaveBeenCalled();
  expect(result.reply).toBe('offline');
});

it.each([undefined, 2])(
  'respects the question budget after repeated rejected read arguments with maxSteps %s',
  async maxSteps => {
    const execute = vi.fn(() => 'unexpected');
    const read = defineTerminalTool('stock', 'Stock', z.object({}), execute);
    const transport = vi
      .fn<StructuredTransport>()
      .mockResolvedValueOnce(call('stock'))
      .mockResolvedValueOnce(call('stock'))
      .mockResolvedValueOnce(call('ask_user', { message: 'Which day?' }));
    const decide = vi
      .fn<JevDecision>()
      .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
      .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('arguments') } })
      .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
    const result = await structuredRuntime<string | { message: string }>({
      ...common,
      tools: [reply(ReplyTool.Ask), asRead(read)],
      invocationLimits: { maxSteps },
      connection: prepareStructured({ models, provider: { transport, jev: decide } }),
    }).ask('stock?', new Observation());
    expect(execute).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(maxSteps ?? 3);
    if (maxSteps) expect(result.reply).toBe('exhausted');
    else expect(result.reply).toMatchObject({ message: 'Which day?' });
  },
);
