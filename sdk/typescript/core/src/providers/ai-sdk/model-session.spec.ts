import { ToolKind } from '../../tools/define.js';
import { registerTools } from './registry.js';
import { modelAssistant } from './model-session.js';
import { APICallError } from 'ai';
import { tool } from '../../index.js';
import { MockLanguageModelV3 } from 'ai/test';
import type { AssistantInfer } from './model-session.js';
import type { ModelMessage } from 'ai';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Inference } from '../../types/provider.js';

beforeEach(() => vi.clearAllMocks());

const search = vi.fn(async ({ q }: { q: string }) => `found:${q}`);
const searchTool = tool({
  kind: ToolKind.Read,
  description: 'Wine lookup',
  inputSchema: z.strictObject({ q: z.string() }),
  execute: search,
});
const { catalog: tools } = registerTools({ searchWines: searchTool });

// The embedded-app flow: configure model + tools once, open a session, send
// utterances — the loop, feedback and history are the assistant's concern.
it('runs the whole loop from a plain utterance', async () => {
  const seen: ModelMessage[][] = [];
  const infer = vi.fn(async ({ messages, step }: Parameters<AssistantInfer>[0]): Promise<Inference> => {
    seen.push(messages);
    return step === 0
      ? {
          status: 'calls',
          tokens: 10,
          calls: [{ name: 'searchWines', id: 'c1', args: { q: 'Burgundy' } }],
        }
      : { status: 'answer', tokens: 20, answer: 'I found three matches.' };
  });
  const assistant = modelAssistant<{ role?: string }>({ tools, infer });
  const session = assistant.open();

  const reply = await session.send('Find red wines from Burgundy');

  expect(reply).toBe('I found three matches.');
  expect(search.mock.calls).toEqual([[{ q: 'Burgundy' }, expect.anything()]]);
  // Step 1 re-sends the dialogue plus the recorded call and its result.
  expect(seen[1]).toEqual([
    { role: 'user', content: 'Find red wines from Burgundy' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'searchWines', input: { q: 'Burgundy' } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'searchWines',
          output: { type: 'json', value: 'found:Burgundy' },
        },
      ],
    },
  ]);
  // User entry and encoded reply landed in the restorable state — the
  // reply carries the turn's tool traffic as structured context.
  expect(session.entries).toEqual([
    'Find red wines from Burgundy',
    {
      text: 'I found three matches.',
      context: {
        role: 'assistant',
        tools: [{ name: 'searchWines', args: { q: 'Burgundy' }, result: 'found:Burgundy' }],
      },
    },
  ]);
});

// "Tell me about the second wine" is only answerable if the previous turn's tool results
// stay model-legible — the recorded context rides inside the assistant
// message even after a state() round-trip.
it('keeps previous tool results model-legible across sessions', async () => {
  const seen: ModelMessage[][] = [];
  const infer = vi.fn(async ({ messages, step }: Parameters<AssistantInfer>[0]): Promise<Inference> => {
    seen.push(messages);
    return step === 0
      ? { status: 'calls', tokens: 1, calls: [{ name: 'searchWines', id: 'c1', args: { q: 'Red' } }] }
      : { status: 'answer', tokens: 1, answer: 'I found two wines.' };
  });
  const assistant = modelAssistant<{ role?: string; tools?: unknown[] }>({ tools, infer });
  const first = assistant.open();
  await first.send('Find red wines from Burgundy');

  const restored = assistant.open(first.state());
  seen.length = 0;
  infer.mockImplementation(async ({ messages }) => {
    seen.push(messages);
    return { status: 'answer', tokens: 1, answer: 'The second wine is a Pinot Noir.' };
  });
  await restored.send('Tell me about the second wine');

  expect(seen[0]).toEqual([
    { role: 'user', content: 'Find red wines from Burgundy' },
    {
      role: 'assistant',
      content: JSON.stringify({
        tools: [{ name: 'searchWines', args: { q: 'Red' }, result: 'found:Red' }],
        reply: 'I found two wines.',
      }),
    },
    { role: 'user', content: 'Tell me about the second wine' },
  ]);
});

it('restores history across opens and keeps replying', async () => {
  const infer = vi.fn<AssistantInfer>(async (): Promise<Inference> => ({
    status: 'answer',
    tokens: 1,
    answer: 'ok',
  }));
  const assistant = modelAssistant<{ role?: string }>({ tools, infer });
  const first = assistant.open();
  await first.send('Hello');
  const restored = assistant.open(first.state());

  const step1: ModelMessage[][] = [];
  infer.mockImplementation(async ({ messages }) => {
    step1.push(messages);
    return { status: 'answer', tokens: 1, answer: 'Tell me about the second wine' };
  });
  await restored.send('Tell me about the second wine');

  expect(step1[0]).toEqual([
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'Tell me about the second wine' },
  ]);
});

it('serializes sends, accumulates usage, and applies the defaults', async () => {
  const usage = vi.fn();
  const infer = vi.fn<AssistantInfer>(async (): Promise<Inference> => ({
    status: 'answer',
    tokens: 3,
    answer: 'done',
  }));
  const assistant = modelAssistant<{ role?: string }>({ tools: [], infer, onUsage: usage });
  const session = assistant.open();

  await Promise.all([session.send('a'), session.send('b')]);

  expect(session.entries.map(entry => (typeof entry === 'string' ? entry : entry.text))).toEqual([
    'a',
    'done',
    'b',
    'done',
  ]);
  expect(usage.mock.calls).toEqual([[3], [3]]);
});

it('reports unavailable and exhaustion through the configurable fallbacks', async () => {
  const assistant = modelAssistant<{ role?: string }>({
    tools: [],
    infer: async () => ({ status: 'unavailable', tokens: 1 }),
    unavailable: () => 'offline',
    exhausted: () => 'stuck',
  });
  expect(await assistant.open().send('hi')).toBe('offline');
});

it('does not loop a tool the model cannot satisfy', async () => {
  const infer = vi.fn<AssistantInfer>(async (): Promise<Inference> => ({
    status: 'calls',
    tokens: 1,
    calls: [
      { name: 'missing', id: 'c1', args: {} },
      { name: 'searchWines', id: 'c2', args: { q: 1 } },
    ],
  }));
  const assistant = modelAssistant<{ role?: string }>({
    tools,
    infer,
    maxSteps: 2,
    dispatch: 'each',
    exhausted: () => 'stuck',
  });
  const session = assistant.open();

  expect(await session.send('x')).toBe('stuck');
  expect(session.items.map(item => (item.kind === 'output' ? item.error : item.kind))).toEqual([
    'call',
    'not_offered',
    'call',
    'invalid',
    'call',
    'not_offered',
    'call',
    'invalid',
  ]);
  expect(search).not.toHaveBeenCalled();
});

// 'single' is the default here too: a multi-call response runs nothing.
it('marks every call invalid on a multi-call response by default', async () => {
  const infer = vi.fn(async ({ step }): Promise<Inference> =>
    step === 0
      ? {
          status: 'calls',
          tokens: 1,
          calls: [
            { name: 'searchWines', id: 'c1', args: { q: 'a' } },
            { name: 'searchWines', id: 'c2', args: { q: 'b' } },
          ],
        }
      : { status: 'answer', tokens: 1, answer: 'once' },
  );
  const assistant = modelAssistant<{ role?: string }>({ tools, infer });
  const session = assistant.open();

  expect(await session.send('x')).toBe('once');
  expect(session.items.filter(item => item.kind === 'output').map(item => item.error)).toEqual(['invalid', 'invalid']);
  expect(search).not.toHaveBeenCalled();
});

// A byte budget compacts older turns inside send — the newest utterance
// always survives and dropped turns free budget for the request.
it('packs the conversation under the configured budget', async () => {
  const seen: ModelMessage[][] = [];
  const infer = vi.fn(async ({ messages }: Parameters<AssistantInfer>[0]): Promise<Inference> => {
    seen.push(messages);
    return { status: 'answer', tokens: 1, answer: 'ok' };
  });
  const assistant = modelAssistant<{ role?: string }>({ tools: [], infer, contextBytes: 200 });
  const session = assistant.open();

  await session.send('Fill the history with a long first message.'.repeat(10));
  await session.send('Latest question');

  const last = seen[1]!;
  expect(last.at(-1)).toEqual({ role: 'user', content: 'Latest question' });
  expect(last.length).toBeLessThan(4);
});

// The inventory example: search returns three wines, the reply presents two,
// "Tell me about the second wine" must resolve the presented id — while the third wine and
// internal references never reach the model.
it('resolves "the second one" from retained facts without leaking the rest', async () => {
  const wines = [
    { id: 'w1', name: 'Morey-Saint-Denis', internalSku: 'SKU-001' },
    { id: 'w2', name: 'Chambolle-Musigny', internalSku: 'SKU-002' },
    { id: 'w3', name: 'Gevrey-Chambertin', internalSku: 'SKU-003' },
  ];
  const searchWines = tool({
    kind: ToolKind.Read,
    description: 'Wine lookup',
    inputSchema: z.strictObject({ q: z.string() }),
    execute: async () => wines,
  });
  const details = vi.fn(async ({ id }: { id: string }) => `details:${id}`);
  const getWineDetails = tool({
    kind: ToolKind.Read,
    description: 'Wine lookup',
    inputSchema: z.strictObject({ id: z.string() }),
    execute: details,
  });
  const seen: ModelMessage[][] = [];
  // The mock model resolves "the second wine" only from what it can read — it cannot
  // reach the unshown third wine because it is never rendered.
  const infer = vi.fn(async ({ messages, step }: Parameters<AssistantInfer>[0]): Promise<Inference> => {
    seen.push(messages);
    if (step > 0) {
      return { status: 'answer', tokens: 1, answer: 'Answer' };
    }
    const latest = messages.at(-1);
    if (latest?.role === 'user' && latest.content === 'Tell me about the second wine') {
      const prior = messages.find(
        message =>
          message.role === 'assistant' && typeof message.content === 'string' && message.content.includes('tools'),
      );
      const presented = JSON.parse((prior as { content: string }).content).tools[0].result;
      return {
        status: 'calls',
        tokens: 1,
        calls: [{ name: 'getWineDetails', id: 'd1', args: { id: presented[1].id } }],
      };
    }
    return {
      status: 'calls',
      tokens: 1,
      calls: [{ name: 'searchWines', id: 's1', args: { q: 'Burgundy' } }],
    };
  });
  const assistant = modelAssistant<{ role?: string }>({
    tools: registerTools({
      // Only the presented pair is retained for inference; internal SKUs
      // are app-only references.
      searchWines: {
        tool: searchWines,
        retain: result => (result as typeof wines).slice(0, 2).map(({ id, name }) => ({ id, name })),
        references: result => (result as typeof wines).map(({ internalSku }) => internalSku),
      },
      getWineDetails,
    }).catalog,
    infer,
  });
  const session = assistant.open();
  await session.send('Find red wines from Burgundy');

  // The reply keeps the presented pair for inference and the SKUs for the app.
  const replyEntry = session.entries.at(-1);
  expect(replyEntry).toMatchObject({
    context: {
      role: 'assistant',
      tools: [{ result: [{ id: 'w1' }, { id: 'w2' }] }],
      references: [{ name: 'searchWines', value: ['SKU-001', 'SKU-002', 'SKU-003'] }],
    },
  });

  const restored = assistant.open(session.state());
  await restored.send('Tell me about the second wine');

  // The correct presented id executed; the unshown wine never reached the model.
  expect(details.mock.calls).toEqual([[{ id: 'w2' }, expect.anything()]]);
  const rendered = JSON.stringify(seen.at(-1));
  expect(rendered).toContain('w2');
  expect(rendered).not.toContain('w3');
  expect(rendered).not.toContain('SKU-');
});

it('executes bound session operations', async () => {
  const run = vi.fn(async (call: { args: unknown }) => `hit:${JSON.stringify(call.args)}`);
  const assistant = modelAssistant<{ role?: string }>({
    tools: [
      {
        name: 'lookup',
        description: 'lookup',
        parameters: { type: 'object', properties: { id: { type: 'string' } } },
        execute: run,
      },
    ],
    infer: vi.fn(async ({ step }): Promise<Inference> =>
      step === 0
        ? { status: 'calls', tokens: 1, calls: [{ name: 'lookup', id: 'c1', args: { id: 'a' } }] }
        : { status: 'answer', tokens: 1, answer: 'yes' },
    ),
  });

  expect(await assistant.open().send('Search')).toBe('yes');
  expect(run.mock.calls).toEqual([[{ name: 'lookup', id: 'c1', args: { id: 'a' } }, expect.anything()]]);
});

it('routes once per send and escalates failed steps only', async () => {
  const usage = vi.fn();
  const classify = vi.fn(async () => ({ choice: 'routine' as const, confidence: 1, tokens: 4 }));
  const seen: unknown[] = [];
  const session = modelAssistant({
    routing: { models: { routine: 'small', reasoning: 'medium', advanced: 'large' }, classify },
    tools,
    onUsage: usage,
    async infer({ model, step }) {
      seen.push(model);
      if (step === 0)
        return { status: 'calls', tokens: 1, calls: [{ name: 'searchWines', args: { q: 'red' }, id: 'c1' }] };
      if (step === 1) return { status: 'calls', tokens: 2, calls: [{ name: 'missing', args: {}, id: 'c2' }] };
      return { status: 'answer', tokens: 3, answer: 'ok' };
    },
  }).open();
  await Promise.all([session.send('wine'), session.send('Correction')]);
  expect(seen).toEqual(['small', 'small', 'medium', 'small', 'small', 'medium']);
  expect(classify.mock.calls).toEqual([
    ['wine', false],
    ['Correction', true],
  ]);
  expect(usage.mock.calls.flat()).toEqual([4, 1, 2, 3, 4, 1, 2, 3]);
});

it('recalls related snapshots together without modifying stored history', async () => {
  const seen: string[][] = [];
  for (const budget of [500, 105]) {
    const session = modelAssistant<{ role: string; key: string }>({
      tools: [],
      contextBytes: budget,
      recall: {
        activeBudget: 1,
        searchable: entry => (typeof entry === 'string' ? entry : entry.text),
        subjects: entry => (typeof entry === 'string' ? [] : [entry.context.key]),
      },
      async infer({ messages }) {
        seen.push(messages.map(m => String(m.content)));
        return { status: 'answer', answer: 'ok', tokens: 1 };
      },
    }).open([
      'wine',
      { text: 'old', context: { role: 'assistant', key: 'red' } },
      'update',
      { text: 'new', context: { role: 'assistant', key: 'red' } },
      'unrelated',
    ]);
    await session.send('ＷＩＮＥ');
    expect(session.state().messages).toContain('unrelated');
  }
  expect(seen[0]).toEqual([
    'wine',
    expect.stringContaining('old'),
    'update',
    expect.stringContaining('new'),
    'ＷＩＮＥ',
  ]);
  expect(seen[1]).toEqual(['ＷＩＮＥ']);
});

it('never restores duplicate provider calls as successful evidence', async () => {
  const prompts: ModelMessage[][] = [];
  const assistant = modelAssistant<{ role?: string }>({
    tools,
    contextBytes: 4096,
    async infer({ messages }) {
      prompts.push(messages);
      if (prompts.length === 1)
        return {
          status: 'calls',
          tokens: 1,
          calls: ['a', 'b'].map(q => ({
            id: 'x',
            name: 'searchWines',
            args: { q },
            providerExecuted: true,
            result: 'ambiguous-result',
          })),
        };
      return { status: 'answer', tokens: 1, answer: 'done' };
    },
  });
  const session = assistant.open();
  await session.send('first');
  const saved = session.state();
  expect(JSON.stringify(saved)).not.toContain('ambiguous-result');
  await assistant.open(saved).send('second');
  expect(prompts).toHaveLength(3);
  expect(JSON.stringify(prompts)).not.toContain('ambiguous-result');
  expect(search).not.toHaveBeenCalled();
});

it('keeps reused IDs distinct when retention omits the first result', async () => {
  const assistant = modelAssistant<{ role?: string }>({
    tools: registerTools({
      searchWines: {
        tool: searchTool,
        retain: value => (value === 'found:first' ? undefined : value),
      },
    }).catalog,
    infer: async ({ step }) =>
      step < 2
        ? {
            status: 'calls',
            tokens: 1,
            calls: [{ name: 'searchWines', id: 'same', args: { q: step === 0 ? 'first' : 'second' } }],
          }
        : { status: 'answer', tokens: 1, answer: 'done' },
  });
  const session = assistant.open();
  await session.send('search');
  expect(session.entries.at(-1)).toMatchObject({
    context: {
      tools: [{ args: { q: 'second' }, result: 'found:second' }],
    },
  });
});

it('standalone model sessions only cap tool output when explicitly requested', async () => {
  const value = 'x'.repeat(17000);
  for (const cap of [undefined, 16384]) {
    search.mockResolvedValueOnce(value);
    let prompt = '';
    const assistant = modelAssistant({
      tools,
      maxToolOutputBytes: cap,
      async infer({ step, messages }) {
        if (!step)
          return {
            status: 'calls',
            tokens: 1,
            calls: [{ name: 'searchWines', id: 'a', args: { q: 'red' } }],
          };
        prompt = JSON.stringify(messages);
        return { status: 'answer', tokens: 1, answer: 'done' };
      },
    });
    await assistant.open().send('search');
    expect(prompt.includes(value)).toBe(cap === undefined);
    expect(prompt.includes('outputOmitted')).toBe(cap !== undefined);
  }
});

it('allows a raw read to validate into native arguments without requiring a JSON signature', async () => {
  const read = vi.fn(async () => 'ok');
  const catalog = [
    {
      name: 'read',
      description: 'read',
      parameters: { type: 'object', properties: {} },
      validate(call: { args: unknown }) {
        call.args = { n: 1n };
        return true;
      },
      read,
    },
  ];
  const assistant = modelAssistant({
    tools: catalog,
    infer: async ({ step }) =>
      step
        ? { status: 'answer', tokens: 1, answer: 'end' }
        : { status: 'calls', calls: [{ name: 'read', id: 'x', args: {} }], tokens: 1 },
  });
  expect(await assistant.open().send('read')).toBe('end');
  expect(read).toHaveBeenCalledOnce();
});

it('prevents hidden SDK retries after a retryable model failure', async () => {
  const failure = new APICallError({
    message: 'busy',
    url: 'https://example.test',
    requestBodyValues: {},
    statusCode: 503,
    isRetryable: true,
    responseHeaders: { 'retry-after': '0' },
  });
  const doGenerate = vi.fn().mockRejectedValue(failure);
  const model = new MockLanguageModelV3({ doGenerate });
  const session = modelAssistant({ model, tools }).open();
  await expect(session.send('Find a wine')).rejects.toBe(failure);
  expect(doGenerate).toHaveBeenCalledOnce();
  expect(search).not.toHaveBeenCalled();
});

it('keeps rejected drafts in the trace without presenting them as delivered answers', async () => {
  const drafts = ['unseen-first', 'unseen-second', 'Current booking: 3'];
  const prompts: ModelMessage[][] = [];
  const reviews: ModelMessage[][] = [];
  const session = modelAssistant({
    tools: [],
    maxSteps: 3,
    async infer({ messages, step }) {
      prompts.push(messages);
      return { status: 'answer', answer: drafts[step], tokens: 1 };
    },
    async review(proposal, messages) {
      reviews.push(messages);
      return 'answer' in proposal && proposal.answer === drafts[2];
    },
  }).open();
  expect(await session.send('Wait')).toBe(drafts[2]);
  expect(session.items).toMatchObject([
    { kind: 'answer', value: drafts[0], rejected: true },
    { kind: 'answer', value: drafts[1], rejected: true },
    { kind: 'answer', value: drafts[2] },
  ]);
  expect(prompts).toHaveLength(3);
  expect(reviews).toHaveLength(3);
  for (const draft of drafts.slice(0, 2)) {
    expect(JSON.stringify(prompts)).not.toContain(draft);
    expect(JSON.stringify(reviews)).not.toContain(draft);
  }
});
