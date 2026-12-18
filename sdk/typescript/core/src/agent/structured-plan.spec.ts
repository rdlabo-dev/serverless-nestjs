import { expect, it, vi } from 'vitest';
import { createStructuredAssistant } from './structured.js';
import { replyTools } from '../structured.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { AnswerStep } from './structured-plan.js';
import type { JevDecision, StructuredTransport } from '../providers/contract.js';
import { renderDialogue } from '../context/index.js';
import { z } from 'zod';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
const stock = {
  type: 'choice',
  instructions: 'Look up stock?',
  criteria: { yes: 'read', no: 'other' },
} as const;
const choice = (choice: string) => ({ type: 'choice', choice, confidence: 1 });
const jev: JevDecision = async ({ questions }) => ({
  tokens: 1,
  answers: questions.difficulty
    ? { difficulty: choice('routine'), stock: choice('yes') }
    : { review: choice('accept') },
});
const fallback = defineTerminalTool('clarify', 'Ask', z.object({}), () => 'clarify');
const common = {
  models,
  jev,
  classification: { questions: { stock } },
  tools: [fallback],
  instructions: 'base',
  exhausted: () => 'exhausted',
  unavailable: () => 'offline',
};
const call = (name: string, args: unknown = {}) => ({
  status: 'calls' as const,
  tokens: 2,
  calls: [{ name, args }],
});

it('selects instructions, data and tools together and repairs only the rejected draft', async () => {
  const events: string[] = [];
  const settle = vi.fn(async () => {
    events.push('settle');
  });
  const read = vi.fn(async (_: unknown, { answer }: AnswerStep) => answer('write', { count: 7 }));
  const tool = defineTerminalTool('lookup', 'Read', z.strictObject({}), read);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('lookup'))
    .mockResolvedValueOnce(call('answer_question', { message: '8' }))
    .mockResolvedValueOnce(call('answer_question', { message: ' 7 ' }));
  const assistant = createStructuredAssistant<string>({
    ...common,
    transport,
    jev: async input => {
      const state = input.state.proposal as { answer?: string } | undefined;
      return state?.answer === '8' ? { tokens: 1, answers: { review: choice('retry') } } : jev(input);
    },
    routes: [
      {
        when: { stock: 'yes' },
        tools: [tool],
        required: 'lookup',
        instructions: 'authorized',
        data: { sku: 'a' },
      },
    ],
    onProgress: async stage => {
      events.push(stage);
    },
    budget: {
      maxOutputTokens: 64,
      reserve: async tokens => {
        expect(tokens).toBeGreaterThan(64);
        events.push('reserve');
        return { settle };
      },
    },
  });
  const result = await assistant.ask('stock?');
  expect(result.reply).toBe('7');
  expect(result.usage.totalTokens).toBe(10);
  expect(events).toEqual(['reserve', 'interpret', 'answer', 'settle']);
  expect(settle.mock.calls).toEqual([[result.usage]]);
  expect(read).toHaveBeenCalledOnce();
  const queries = transport.mock.calls.map(([q]) => q);
  expect(queries[1]!.input[0]).toMatchObject({ content: expect.stringContaining('write') });
  expect(queries[0]).toMatchObject({
    required: 'lookup',
    tools: [{ name: 'lookup' }],
    input: [
      { role: 'system', content: 'authorized' },
      { role: 'user', content: '{"sku":"a"}' },
      { role: 'user', content: 'stock?' },
    ],
  });
  expect(queries[2].input.slice(1)).toEqual(queries[1].input);
  expect(queries[2]).toMatchObject({
    required: 'answer_question',
    model: 'medium',
    input: [
      { role: 'system', content: expect.any(String) },
      { content: expect.stringContaining('Use the requested language') },
      { content: 'stock?' },
      { content: '{"count":7}' },
    ],
  });
});

it('never dispatches the original read again when the only drafts are invalid', async () => {
  const read = vi.fn(async (_: unknown, { answer }: AnswerStep) => answer('write', { count: 7 }));
  const tool = defineTerminalTool('lookup', 'Read', z.object({}), read);
  const transport = vi.fn<StructuredTransport>(async ({ required }) =>
    required ? call(required, { message: 'too long' }) : call('lookup'),
  );
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [tool],
    transport,
    maxAnswerLength: 2,
  }).ask('stock?');
  expect(result.reply).toBe('exhausted');
  expect(read).toHaveBeenCalledOnce();
  expect(transport).toHaveBeenCalledTimes(3);
});
it('uses the default tools for an unknown classification and adds retry instructions once', async () => {
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('lookup'))
    .mockResolvedValueOnce(call('clarify'));
  const result = await createStructuredAssistant<string>({
    ...common,
    transport,
    jev: async () => ({ tokens: 1, answers: { review: choice('accept') } }),
    routes: [{ when: { stock: 'yes' }, tools: [] }],
    retryInstructions: 'try again',
  }).ask('stock?');
  expect(result.reply).toBe('clarify');
  expect(transport.mock.calls[1][0]).toMatchObject({
    model: 'large',
    input: [{ content: 'base try again' }, { content: 'stock?' }],
    tools: [{ name: 'clarify' }],
  });
});
it('declines before classification, progress or inference', async () => {
  const decision = vi.fn(jev);
  const transport = vi.fn<StructuredTransport>();
  const progress = vi.fn();
  const result = await createStructuredAssistant<string>({
    ...common,
    jev: decision,
    transport,
    onProgress: progress,
    budget: { maxOutputTokens: 20, reserve: async () => ({ reply: 'denied' }) },
  }).ask('stock?');
  expect(result).toMatchObject({ reply: 'denied', usage: { totalTokens: 0 } });
  for (const fn of [decision, transport, progress]) expect(fn).not.toHaveBeenCalled();
});
it.each(['abort', 'throw'])('settles one hold on %s', async mode => {
  const settle = vi.fn();
  const controller = new AbortController();
  const assistant = createStructuredAssistant<string>({
    ...common,
    budget: { maxOutputTokens: 10, reserve: async () => ({ settle }) },
    transport: async () => {
      if (mode === 'throw') throw new Error('offline');
      controller.abort();
      return call('clarify');
    },
  });
  const reply = assistant.ask('stock?', controller.signal);
  if (mode === 'throw') await expect(reply).rejects.toThrow('offline');
  else expect((await reply).reply).toBe('exhausted');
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

it('rejects mixed configuration before a legacy query can bypass admission', () => {
  const mixed = {
    ...common,
    transport: vi.fn(),
    prepare: () => ({ input: [], tools: [] }),
    context: {},
    budget: { maxOutputTokens: 32, reserve: async () => ({ reply: 'denied' }) },
  };
  // @ts-expect-error JavaScript callers can still supply both modes.
  expect(() => createStructuredAssistant<string>(mixed)).toThrow(/budget/);
});

it('classifies with the six preceding projected messages and the current question once', async () => {
  const dialogue = Array.from({ length: 9 }, (_, i) => ({
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: String(i),
  }));
  const decide = vi.fn(jev);
  const assistant = createStructuredAssistant<string>({
    ...common,
    dialogue,
    jev: decide,
    transport: async () => call('clarify'),
  });
  await assistant.ask('8');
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
    .mockResolvedValueOnce(call('sales'));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('retry') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const assistant = createStructuredAssistant<string>({
    ...common,
    tools: [fallback],
    directReads: { tools: reads },
    transport,
    jev: decide,
  });
  const result = await assistant.ask('sales?');
  expect(result.reply).toBe('right');
  expect(result.usage.totalTokens).toBe(7);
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
  const assistant = createStructuredAssistant<string>({
    ...common,
    transport,
    jev: decide,
    directReads: { tools: [lookup] },
  });
  expect((await assistant.ask('stock?')).reply).toBe('clarify');
  expect(transport.mock.calls[0]?.[0].tools.map(t => t.name)).toEqual(['clarify']);
  await expect(
    createStructuredAssistant<string>({ ...common, transport, directReads: { tools: [lookup, lookup] } }).ask('stock?'),
  ).rejects.toThrow('unique');
});

it('can ask after a narrowed read without restoring unrelated tools or accepting a rejected question', async () => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), read);
  const { ask } = replyTools({ format: ({ message }) => ({ message }) });
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('ask_user', { message: 'Which day?' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('clarify') } });
  const assistant = createStructuredAssistant<string | { message: string }>({
    ...common,
    tools: [fallback, ask],
    directReads: { tools: [stock] },
    transport,
    jev: decide,
  });
  expect((await assistant.ask('stock?')).reply).toBe('exhausted');
  expect(read).not.toHaveBeenCalled();
  expect(transport.mock.calls.map(([q]) => q.tools.map(t => t.name))).toEqual([['stock'], ['ask_user']]);
  expect(decide.mock.calls[2]![0].questions.review!.criteria).not.toHaveProperty('arguments');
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
  const agent = createStructuredAssistant<string>({
    ...common,
    maxSteps,
    transport,
    jev: decide,
    directReads: { tools: [read] },
  });
  expect((await agent.ask('Stock on day 2?')).reply).toBe('offline');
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
  const assistant = createStructuredAssistant<string>({ ...common, tools: [stock], transport, jev: decide });
  expect((await assistant.ask('stock on day 2?')).reply).toBe('exhausted');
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
  const target = reason === 'clarify' ? replies.ask : replies.blocker;
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call(target.name, { message: 'Check the date' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice(reason) } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const assistant = createStructuredAssistant<string | { message: string }>({
    ...common,
    tools: [...replies.tools, fallback],
    directReads: { tools: [stock] },
    transport,
    jev: decide,
  });
  expect((await assistant.ask('stock?')).reply).toMatchObject({ message: 'Check the date' });
  expect(read).not.toHaveBeenCalled();
  expect(transport.mock.calls[1]![0]).toMatchObject({
    model: 'small',
    required: target.name,
    tools: [{ name: target.name }],
  });
});

it('charges action and draft against the same explicit step limit', async () => {
  const read = vi.fn(async (_: unknown, { answer }: AnswerStep) => answer('write', { count: 7 }));
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce(call('answer_question', { message: '8' }));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('retry') } });
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [defineTerminalTool('stock', 'Stock', z.object({}), read)],
    transport,
    jev: decide,
    maxSteps: 2,
  }).ask('stock?');
  expect(result.reply).toBe('exhausted');
  expect(result.usage.totalTokens).toBe(7);
  expect(read).toHaveBeenCalledOnce();
  expect(transport).toHaveBeenCalledTimes(2);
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
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [custom],
    directReads: { tools: [stock] },
    jev: decide,
    transport,
  }).ask('stock?');
  expect(result.reply).toBe('exhausted');
  expect(transport).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it('restricts a lookup repair to reads in the current selection', async () => {
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), () => 'verified');
  const hidden = defineTerminalTool('sales', 'Sales', z.object({}), () => 'hidden');
  const action = defineTerminalTool('write', 'Save', z.object({}), () => 'saved');
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('write'))
    .mockResolvedValueOnce(call('stock'));
  const decide = vi
    .fn<JevDecision>()
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine'), read: choice('other') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('lookup') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice('accept') } });
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [stock, action],
    directReads: { tools: [stock, hidden] },
    jev: decide,
    transport,
  }).ask('stock?');
  expect(result.reply).toBe('verified');
  expect(transport.mock.calls[1]![0]).toMatchObject({ model: 'small', tools: [{ name: 'stock' }] });
});

it('keeps a revision of a clarification inside the reply path', async () => {
  const read = vi.fn(() => 'stock');
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), read);
  const { ask } = replyTools();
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
  const result = await createStructuredAssistant<string | { message: string }>({
    ...common,
    tools: [ask],
    directReads: { tools: [stock] },
    maxSteps: 3,
    jev: decide,
    transport,
  }).ask('stock?');
  expect(result.reply).toMatchObject({ message: 'Which day?' });
  expect(transport.mock.calls.map(([q]) => q.required)).toEqual(['stock', 'ask_user', 'ask_user']);
  expect(read).not.toHaveBeenCalled();
});

it('keeps clarification available after a rejected direct read is replanned', async () => {
  const execute = vi.fn(() => 'unexpected');
  const reads = ['stock', 'sales'].map(name => defineTerminalTool(name, name, z.object({}), execute));
  const { ask } = replyTools();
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
  const result = await createStructuredAssistant<string | { message: string }>({
    ...common,
    tools: [ask],
    directReads: { tools: reads },
    maxSteps: 4,
    transport,
    jev: decide,
  }).ask('sales?');
  expect(result.reply).toMatchObject({ message: 'Which day?' });
  expect(transport.mock.calls[2]![0].tools.map(t => t.name)).toEqual(['ask_user']);
  expect(execute).not.toHaveBeenCalled();
});

it.each(['answer', 'ask', 'blocker'] as const)('returns an approved %s at the exact token limit', async kind => {
  const tool = replyTools()[kind];
  const result = await createStructuredAssistant<string | { message: string }>({
    ...common,
    tools: [tool],
    maxTurnTokens: 4,
    transport: async () => call(tool.name, { message: 'approved' }),
  }).ask('stock?');
  expect(result.reply).toMatchObject({ message: 'approved' });
  expect(result.usage.totalTokens).toBe(4);
  expect(result.usage.budgetStopped).toBeUndefined();
});

it('never treats an operation with a reply name as budget-free', async () => {
  const execute = vi.fn(() => 'unexpected');
  const tool = defineTerminalTool('answer_question', 'Write', z.object({}), execute);
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [tool],
    maxTurnTokens: 4,
    transport: async () => call(tool.name),
  }).ask('stock?');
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
  const transport = vi.fn<StructuredTransport>(async ({ required }) => call(required!));
  const decide = vi
    .fn(jev)
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: choice('routine') } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: choice(reason) } });
  const result = await createStructuredAssistant({
    ...common,
    tools: [stock, collision],
    required: 'stock',
    transport,
    jev: decide,
  }).ask('stock?');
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
  const result = await createStructuredAssistant({ ...common, tools: [stock], transport, jev: decide }).ask(
    'red stock?',
  );
  expect(result.reply).toBe('exhausted');
  expect(decide.mock.calls[1]![0].state.proposal).toEqual({
    calls: [{ name: 'stock', args: { sku: 'white', day: 1 } }],
  });
  expect(decide).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});

it('uses the verified fallback instead of drafting from incomplete evidence', async () => {
  const { fromEvidence } = await import('../structured.js');
  const execute = vi.fn(() =>
    fromEvidence({ records: '€'.repeat(50) }, { instructions: 'Count', fallback: { message: 'verified' } }),
  );
  const stock = defineTerminalTool('stock', 'Stock', z.object({}), execute);
  const transport = vi.fn<StructuredTransport>(async () => call('stock'));
  const result = await createStructuredAssistant({
    ...common,
    tools: [stock],
    transport,
    maxToolOutputBytes: 128,
    unavailable: () => ({ message: 'offline' }),
    exhausted: () => ({ message: 'stop' }),
  }).ask('stock?');
  expect(result.reply).toEqual({ message: 'verified' });
  expect(transport).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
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
  const result = await createStructuredAssistant({ ...common, transport, jev: decide, memory }).ask('current');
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
  const result = await createStructuredAssistant({
    ...common,
    transport,
    budget: { maxOutputTokens: 10, reserve: async () => ({ grantedTokens: 4, settle }) },
  }).ask('current');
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
  const result = await createStructuredAssistant({
    ...common,
    transport,
    memory,
    modelInputBytes: { small: 16000, medium: 2000 },
  }).ask('current');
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
  const result = await createStructuredAssistant({
    ...common,
    transport,
    modelInputBytes: { small: 128 },
  }).ask('€'.repeat(90));
  expect(transport).not.toHaveBeenCalled();
  expect(result.reply).toBe('offline');
});

it('recovers only the failing draft and settles both attempts without re-running the tool', async () => {
  const { fromEvidence } = await import('../structured.js');
  const execute = vi.fn(() => fromEvidence({ count: 12 }, { instructions: 'Answer' }));
  const read = defineTerminalTool('stock', 'Stock', z.object({}), execute);
  const transport = vi
    .fn<StructuredTransport>()
    .mockResolvedValueOnce(call('stock'))
    .mockResolvedValueOnce({ status: 'unavailable', reason: 'rate_limit', retryAfterMs: 0, tokens: 2 })
    .mockResolvedValueOnce(call('answer_question', { message: '12' }));
  const settle = vi.fn();
  const result = await createStructuredAssistant({
    ...common,
    tools: [read],
    transport,
    maxSteps: 3,
    budget: { maxOutputTokens: 100, reserve: async () => ({ settle }) },
    unavailable: () => ({ message: 'offline' }),
    exhausted: () => ({ message: 'stop' }),
  }).ask('stock?');
  expect(result.reply).toEqual({ message: '12' });
  expect(transport).toHaveBeenCalledTimes(3);
  expect(execute).toHaveBeenCalledOnce();
  expect(settle).toHaveBeenCalledOnce();
  expect(settle.mock.calls[0]?.[0].totalTokens).toBe(9);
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
    const result = await createStructuredAssistant<string | { message: string }>({
      ...common,
      tools: [replyTools().ask],
      directReads: { tools: [read] },
      maxSteps,
      transport,
      jev: decide,
    }).ask('stock?');
    expect(execute).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(maxSteps ?? 3);
    if (maxSteps) expect(result.reply).toBe('exhausted');
    else expect(result.reply).toMatchObject({ message: 'Which day?' });
  },
);

it.each([true, false])('reports answer progress only for the active renderer (%s)', async presentation => {
  const stages: string[] = [];
  const transport: StructuredTransport = async (_, selected) => {
    await selected?.('clarify');
    return call('clarify');
  };
  const result = await createStructuredAssistant<string>({
    ...common,
    tools: [{ ...fallback, presentation: !presentation }],
    routes: [{ when: { stock: 'yes' }, tools: [{ ...fallback, presentation }] }],
    onProgress: async stage => {
      stages.push(stage);
    },
    transport,
  }).ask('stock?');
  expect(result.reply).toBe('clarify');
  expect(stages).toEqual(presentation ? ['interpret', 'answer'] : ['interpret']);
});
