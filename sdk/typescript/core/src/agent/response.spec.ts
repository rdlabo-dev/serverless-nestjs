import { createToolCatalog } from '../tools/permissions.js';
import { defineRead } from '../tools/terminal.js';
import { tool } from '../tools/registry.js';
import { expect, it, vi } from 'vitest';
import { structuredResponse } from './response.js';
import type { StructuredProvider } from '../structured.js';
import type { StructuredTransport, JevDecision } from '../providers/contract.js';

const models = { routine: 'small', reasoning: 'medium', advanced: 'large' };
const jev: JevDecision = async ({ questions }) => {
  const key = questions.difficulty ? 'difficulty' : 'review';
  return {
    answers: { [key]: { type: 'choice', choice: key === 'difficulty' ? 'routine' : 'accept', confidence: 1 } },
    tokens: 1,
  };
};
const run: StructuredTransport = async () => ({ status: 'calls', calls: [{ name: 'read', args: {} }], tokens: 7 });
function plan(transport: StructuredTransport = run) {
  const provider: StructuredProvider = { jev, transport };
  const settle = vi.fn();
  const execute = vi.fn(
    async (_: unknown, { progress }: { progress?: (stage: string, detail?: string) => Promise<void> }) => {
      await progress?.('lookup', 'checking\nrecords');
      return { message: '7' };
    },
  );
  return {
    settle,
    execute,
    config: {
      models,
      provider,
      tools: [{ name: 'read', parameters: {}, description: 'read', execute }],
      budget: { maxOutputTokens: 100, reserve: async () => ({ settle }) },
    },
  };
}

it('serializes the reply and checkpoint without exposing the ledger', async () => {
  const { config, settle } = plan();
  const checkpoint = { through: 'a', summary: 'saved' };
  const response = await structuredResponse('stock?', { ...config, memory: { checkpoint } });
  expect(await response.json()).toEqual({ data: { message: '7' }, meta: { threadId: null, usage: { totalTokens: 9 }, checkpoint } });
  expect(settle.mock.calls).toEqual([[expect.objectContaining({ totalTokens: 9 })]]);
});
it('keeps partial token counts out of JSON, SSE and completion events', async () => {
  for (const stream of [false, true]) {
    const { config } = plan(async (...args) => ({ ...await run(...args), usageStatus: 'unknown' }));
    const totals: (number | null)[] = [];
    const response = await structuredResponse('stock?', {
      ...config, budget: undefined,
      onEvent(event) { if (event.type === 'run.completed') totals.push(event.totalTokens); },
    }, { stream });
    const body = stream ? JSON.parse((await response.text()).split('event: reply\ndata: ')[1]) : await response.json();
    expect(body.meta.usage.totalTokens).toBeNull();
    expect(totals).toEqual([null]);
  }
});
it('streams progress and one final reply using standard Web APIs', async () => {
  const { config } = plan();
  const response = await structuredResponse('stock?', config, { stream: true });
  expect(response.headers.get('Content-Type')).toBe('text/event-stream');
  const text = await response.text();
  expect(text).toContain('event: progress\ndata: {"stage":"interpret"}\n\n');
  expect(text).toContain(JSON.stringify({ stage: 'lookup', detail: 'checking\nrecords' }));
  expect(text.match(/event: reply/g)).toHaveLength(1);
  expect(text).toContain('data: {"data":{"message":"7"}');
  expect(text).not.toContain('tokens');
});
it('returns a denied reservation before opening the event stream', async () => {
  const { config, execute } = plan();
  const response = await structuredResponse(
    'stock?',
    {
      ...config,
      budget: {
        maxOutputTokens: 100,
        reserve: async () => ({ reply: Response.json({ reason: 'limit' }, { status: 429 }) }),
      },
    },
    { stream: true },
  );
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ reason: 'limit' });
  expect(execute).not.toHaveBeenCalled();
});
it('settles in-flight usage on stream cancellation without dispatching a tool', async () => {
  let finish!: () => void;
  let sampling!: () => void;
  const started = new Promise<void>((resolve) => {
    sampling = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { config, execute, settle } = plan(async (query) => {
    sampling();
    await waiting;
    return run(query);
  });
  const deferred: Promise<void>[] = [];
  const response = await structuredResponse('stock?', config, { stream: true, defer: (task) => deferred.push(task) });
  await started;
  await response.body!.cancel();
  finish();
  await Promise.all(deferred);
  expect(deferred).toHaveLength(1);
  expect(execute).not.toHaveBeenCalled();
  expect(settle.mock.calls).toEqual([[expect.objectContaining({ totalTokens: 8 })]]);
});
it.each([
  ['text/event-stream, application/json;q=0.9', true],
  ['application/json, text/event-stream;q=0.1', false],
  ['text/event-stream;q=0', false],
  ['*/*', false],
])('negotiates structured responses for %s', async (accept, stream) => {
  const { createStructuredAgent } = await import('../structured.js');
  const { config } = plan();
  const response = await createStructuredAgent(config).handle(
    new Request('https://example.test', {
      method: 'POST',
      headers: { accept, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'stock?' }),
    }),
  );
  expect(response.headers.get('content-type')).toContain(stream ? 'text/event-stream' : 'application/json');
  expect(await response.text()).toContain('"message":"7"');
});

it('maps a thrown error after progress to a status without exposing internal details', async () => {
  const { config, settle } = plan(async () => {
    throw new Error('private');
  });
  const onEvent = vi.fn();
  const response = await structuredResponse('stock?', { ...config, onEvent }, { stream: true, errorStatus: () => 502 });
  const body = await response.text();
  expect(body).toContain('event: error\ndata: {"status":502,"code":"internal_error"');
  expect(body).not.toContain('private');
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'run.completed', totalTokens: null }));
  expect(settle).toHaveBeenCalledOnce();
});

it('keeps provider methods bound to the connection for both provider forms', async () => {
  class Connection {
    #decide = jev;
    #run = run;
    jev(...args: Parameters<JevDecision>) {
      return this.#decide(...args);
    }
    transport(...args: Parameters<StructuredTransport>) {
      return this.#run(...args);
    }
  }
  for (const provider of [new Connection(), () => new Connection()]) {
    const { config } = plan();
    const response = await structuredResponse('stock?', { ...config, provider });
    expect((await response.json() as { data: unknown }).data).toEqual({ message: '7' });
  }
});

it('supports HTTP and ask with a direct transport', async () => {
  const { createStructuredAgent } = await import('../structured.js');
  const { config, settle, execute } = plan();
  const assistant = createStructuredAgent(config);
  const request = () =>
    new Request('https://example.test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'stock?' }),
    });
  const first = await assistant.ask('stock?');
  expect(first.usage.totalTokens).toBe(9);
  expect(first.reply).toEqual({ message: '7' });
  const result = await assistant.handle(request());
  expect((await result.json() as { data: unknown }).data).toEqual(first.reply);
  const consumed = request();
  await consumed.json();
  const streamed = await assistant.handle(consumed, { message: 'stock?', stream: true });
  expect(await streamed.text()).toContain('event: reply');
  expect((await assistant.handle(new Request('https://example.test'))).status).toBe(405);
  expect(execute).toHaveBeenCalledTimes(3);
  expect(settle).toHaveBeenCalledTimes(3);
});

it('provides reviewed text replies and choices on the structured entry point', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const transport: StructuredTransport = async ({ tools, input }) => {
    expect(JSON.stringify(input)).toContain('Use the requested language');
    expect(tools.map((t) => t.name)).toEqual(['answer_question', 'explain_blocker', 'ask_user']);
    return {
      status: 'calls',
      tokens: 2,
      calls: [{ name: ReplyTool.Ask, args: { message: 'A or B?', options: ['A', 'B'] } }],
    };
  };
  const assistant = createStructuredAgent({ provider: { jev, transport }, models });
  const result = await assistant.ask('Which?');
  expect(result.reply).toEqual({ message: 'A or B?', replyOptions: ['A', 'B'], clarification: 'none' });
  expect(result.usage.calls.map((s) => s.stage)).toEqual(['classify', 'generate', 'review']);
});

it.each([true, false])('applies language guidance only to actual built-in tools (built-in: %s)', async (builtin) => {
  const { createStructuredAgent, replyTools } = await import('../structured.js');
  const { ask } = replyTools();
  const transport = vi.fn<StructuredTransport>().mockResolvedValue({
    status: 'calls',
    tokens: 1,
    calls: [{ name: ask.name, args: { message: 'Continuer ?', options: [], clarification: 'none' } }],
  });
  // A custom tool can share the name without opting into built-in behavior.
  const assistant = createStructuredAgent({
    provider: { jev, transport },
    models,
    instructions: 'Be brief.',
    tools: [builtin ? ask : { ...ask }],
  });
  await assistant.ask('En français');
  const input = transport.mock.calls[0]![0].input;
  expect(input).toContainEqual({ role: 'system', content: 'Be brief.' });
  expect(JSON.stringify(input).split('Use the requested language').length - 1).toBe(builtin ? 1 : 0);
});

it('keeps explicit tool lists closed and rejects invented reply fields', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const transport: StructuredTransport = async () => ({
    status: 'calls',
    tokens: 1,
    calls: [{ name: ReplyTool.Answer, args: { message: 'ok', action: 1 } }],
  });
  const assistant = createStructuredAgent({ provider: { jev, transport }, models });
  const failure = (await assistant.ask('hi')).reply;
  expect(failure).toMatchObject({ status: 422 });
  if (!(failure instanceof Response)) throw new Error('Expected a failed turn');
  const error = await failure.json();
  expect(error).toMatchObject({ code: 'exhausted', message: expect.any(String) });
  const response = await assistant.handle(
    new Request('https://example.test', {
      method: 'POST',
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    }),
  );
  expect(await response.text()).toContain('event: error\ndata: ' + JSON.stringify({ status: 422, ...error }));
  const seen: string[][] = [];
  const restricted = createStructuredAgent({
    models,
    tools: [],
    provider: {
      jev,
      transport: async (query) => {
        seen.push(query.tools.map((t) => t.name));
        return { status: 'calls', tokens: 1, calls: [{ name: ReplyTool.Answer, args: { message: 'ok' } }] };
      },
    },
  });
  expect((await restricted.ask('hi')).reply).toMatchObject({ status: 422 });
  expect(seen).toEqual([[], []]);
});

it('turns a single read into a reviewed reply, never returns the evidence or repeats a completed lookup', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const { z } = await import('zod');
  const lookup = vi.fn(async () => ({ count: 12, source: 'ledger' }));
  const stock = defineRead('stock', 'Stock', z.strictObject({}), lookup);
  const decision = (choice: string) => ({ type: 'choice', choice, confidence: 1 });
  const decide: JevDecision = async (input) => {
    if (input.questions.difficulty) {
      expect(input.questions.read?.criteria.stock).toBe('Stock');
      return { tokens: 1, answers: { difficulty: decision('routine'), read: decision('stock') } };
    }
    const proposal = input.state.proposal as { answer?: string };
    return { tokens: 1, answers: { review: decision(proposal.answer === '11' ? 'retry' : 'accept') } };
  };
  const transport = vi.fn<StructuredTransport>().mockImplementation(async ({ required, input, model, tools }) => {
    if (required === 'stock') return { status: 'calls', tokens: 2, calls: [{ name: 'stock', args: {} }] };
    expect(tools.map(tool => tool.name)).toContain(ReplyTool.Answer);
    expect(JSON.stringify(input)).toContain('ledger');
    return {
      status: 'calls',
      tokens: 2,
      calls: [{ name: ReplyTool.Answer, args: { message: model === 'small' ? '11' : '12' } }],
    };
  });
  const assistant = createStructuredAgent({ provider: { jev: decide, transport }, models, tools: [stock] });
  const result = await assistant.ask('stock?');
  expect(result.reply).toEqual({ message: '12' });
  expect(result.usage.totalTokens).toBe(10);
  expect(lookup).toHaveBeenCalledOnce();
  expect(transport.mock.calls.map(([q]) => q.model)).toEqual(['small', 'small', 'medium']);
});

it('keeps conversation memory private, and serializes streamed follow-ups with automatic clarification', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const { z } = await import('zod');
  const lookup = vi.fn(() => 1);
  let saved: import('../context/conversation.js').Conversation | undefined = {
    history: { messages: ['earlier', 'answer'] },
    recent: [],
    checkpoint: { through: '1', summary: 'private summary' },
  };
  const save = vi.fn(async (state: NonNullable<typeof saved>) => {
    saved = state;
  });
  const transport = vi.fn<StructuredTransport>(async ({ tools, input }) => {
    expect(tools.map((t) => t.name)).toContain('stock');
    expect(tools.map((t) => t.name)).toContain(ReplyTool.Blocker);
    expect(JSON.stringify(input)).toContain('private summary');
    return {
      status: 'calls',
      tokens: 2,
      calls: [{ name: ReplyTool.Ask, args: { message: 'A or B?', options: ['A', 'B'] } }],
    };
  });
  const assistant = createStructuredAgent({
    models,
    provider: { jev, transport },
    memory: { load: async () => saved, save },
    tools: { stock: tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: lookup }) },
  });
  const first = assistant.handle(
    new Request('https://example.test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'first' }),
    }),
    { stream: true },
  );
  const second = assistant.ask('second');
  const body = await (await first).text();
  expect(body).not.toContain('private summary');
  expect(body).toContain('"replyOptions":["A","B"]');
  await second;
  expect(saved?.recent).toEqual(['earlier', 'answer', 'first', 'A or B?', 'second', 'A or B?']);
  expect(transport.mock.calls[1]?.[0].input).toContainEqual({ role: 'assistant', content: 'A or B?' });
  expect(save).toHaveBeenCalledTimes(2);
  expect(lookup).not.toHaveBeenCalled();
});

it('advances reviewed memory separately from the six most recent messages and does not persist denials', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const messages = Array.from({ length: 18 }, (_, i) => 'message-' + i);
  let state: import('../context/conversation.js').Conversation = { history: { messages }, recent: messages.slice(-6) };
  const save = vi.fn(async (next: typeof state) => {
    state = next;
  });
  const memory = { load: async () => state, save };
  const transport: StructuredTransport = async ({ required, input }) => {
    if (required === 'save_summary') {
      expect(JSON.stringify(input)).toContain('message-11');
      expect(JSON.stringify(input)).not.toContain('message-12');
      return { status: 'calls', tokens: 2, calls: [{ name: required, args: { summary: 'Earlier context' } }] };
    }
    expect(JSON.stringify(input)).toContain('Earlier context');
    expect(input.slice(-7).map((row) => (row as { content: string }).content)).toEqual([...messages.slice(-6), 'next']);
    return { status: 'calls', tokens: 2, calls: [{ name: ReplyTool.Answer, args: { message: 'answer' } }] };
  };
  const provider = { jev, transport };
  const admitted = createStructuredAgent({ provider, models, memory });
  const result = await admitted.ask('next');
  expect(result.usage.calls.map((s) => s.stage)).toEqual(['compact', 'review', 'classify', 'generate', 'review']);
  expect(state.checkpoint).toEqual({ through: '11', summary: 'Earlier context' });
  expect(state.history.messages).toHaveLength(20);
  expect(state.recent).toEqual([...messages.slice(-4), 'next', 'answer']);
  const denied = createStructuredAgent({
    provider,
    models,
    memory,
    budget: { maxOutputTokens: 100, reserve: async () => ({ reply: { message: 'limit' } }) },
  });
  expect((await denied.ask('again')).reply).toEqual({ message: 'limit' });
  expect(save).toHaveBeenCalledOnce();
});

it('validates and admits custom requests before resolving tools and never trusts client settings', async () => {
  const { handleAssistant } = await import('./response.js');
  const { z } = await import('zod');
  const { config, execute } = plan();
  const { provider, ...settings } = config;
  const configure = vi.fn(async ({ text }: { text: string }) => ({ ...settings, message: text }));
  const allow = vi.fn(async () => true);
  const options = { provider, schema: z.object({ text: z.string() }), configure, allow };
  const post = (body: string) => new Request('https://app.test', { method: 'POST', body });
  expect((await handleAssistant(new Request('https://app.test'), options)).status).toBe(405);
  expect((await handleAssistant(post('!'), options)).status).toBe(400);
  expect((await handleAssistant(post('{}'), options)).status).toBe(400);
  const body = JSON.stringify({ text: 'Which?', tools: [], provider: null });
  expect((await handleAssistant(post(body), { ...options, provider: undefined })).status).toBe(503);
  expect(allow).not.toHaveBeenCalled();
  allow.mockResolvedValueOnce(false);
  expect((await handleAssistant(post(body), options)).status).toBe(429);
  expect(configure).not.toHaveBeenCalled();
  const result = await handleAssistant(post(body), options);
  expect((await result.json() as { data: unknown }).data).toEqual({ message: '7' });
  expect(configure).toHaveBeenCalledWith({ text: 'Which?' });
  expect(execute).toHaveBeenCalledTimes(1);
});

it('offers only visible controls and validates field ids before dispatch', async () => {
  const { screenTools, ScreenTool } = await import('../request/index.js');
  const field = { id: 3, kind: 'input' as const };
  expect(() => screenTools([field, field])).toThrow();
  const { tools } = screenTools([field], { maxValueLength: 2 });
  expect(tools.some((t) => t.name === ScreenTool.Choose)).toBe(false);
  const fill = tools.find((t) => t.name === ScreenTool.Fill)!;
  const tryFill = (...ids: number[]) =>
    fill.validate({ name: fill.name, args: { message: 'edit', fields: ids.map((id) => ({ id, value: 'ab' })) } });
  expect(await tryFill(3)).toBe(true);
  expect(await tryFill(4)).toBe(false);
  expect(await tryFill(3, 3)).toBe(false);
});

it('allows a previously rejected read after new evidence justifies it', async () => {
  const { createStructuredAgent } = await import('../structured.js');
  const { z } = await import('zod');
  const seen: string[] = [];
  const stock = defineRead('stock', 'Stock', z.object({ sku: z.string() }), ({ sku }) => {
    seen.push(sku);
    return { sku };
  });
  const proposals = ['white', 'red', 'white'];
  const transport: StructuredTransport = async () => ({
    status: 'calls',
    tokens: 1,
    calls: [
      proposals.length
        ? { name: 'stock', args: { sku: proposals.shift() } }
        : { name: 'answer_question', args: { message: 'both' } },
    ],
  });
  const decide = vi
    .fn(jev)
    .mockResolvedValueOnce({ tokens: 1, answers: { difficulty: { type: 'choice', choice: 'routine', confidence: 1 } } })
    .mockResolvedValueOnce({ tokens: 1, answers: { review: { type: 'choice', choice: 'arguments', confidence: 1 } } });
  const assistant = createStructuredAgent({ models, provider: { jev: decide, transport }, tools: [stock] });
  expect((await assistant.ask('compare both')).reply).toEqual({ message: 'both' });
  expect(seen).toEqual(['red', 'white']);
});

it('keeps the complete oversized turn until every summary fragment passes review', async () => {
  const { createStructuredAgent } = await import('../structured.js');
  const long = '🍎★'.repeat(3100);
  const messages = [long, 'answer', 'q1', 'a1', 'q2', 'a2', 'q3', 'a3'];
  let state: import('../context/conversation.js').Conversation = { history: { messages }, recent: messages.slice(-6) };
  const memory = {
    load: async () => state,
    save: async (next: typeof state) => {
      state = next;
    },
  };
  const sources: string[] = [];
  let reject = true;
  const decide: JevDecision = async (input) => {
    if (reject && input.state.summary === 'part2') {
      reject = false;
      return { tokens: 1, answers: { review: { type: 'choice', choice: 'retry', confidence: 1 } } };
    }
    return jev(input);
  };
  const transport: StructuredTransport = async ({ required, input }) => {
    if (required === 'save_summary') {
      const source = JSON.parse((input[1] as { content: string }).content);
      if (sources.length) expect(source.previous).toBe('part1');
      sources.push(...source.turns);
      return { status: 'calls', tokens: 1, calls: [{ name: required, args: { summary: 'part' + sources.length } }] };
    }
    expect(JSON.stringify(input)).not.toContain(long);
    return { status: 'calls', tokens: 1, calls: [{ name: 'answer_question', args: { message: 'ok' } }] };
  };
  const assistant = createStructuredAgent({ models, memory, provider: { jev: decide, transport } });
  const first = await assistant.ask('next');
  expect(first.usage.calls.filter((row) => row.stage === 'compact')).toHaveLength(2);
  expect(state.checkpoint).toBeUndefined();
  expect(state.pending?.[0]).toBe(long);
  expect(sources.join('')).toEqual(JSON.stringify({ user: long, assistant: 'answer' }));
  sources.length = 0;
  const second = await assistant.ask('again');
  expect(second.usage.totalTokens).toBe(7);
  expect(state.checkpoint).toEqual({ through: '1', summary: 'part2' });
  expect(state.pending).not.toContain(long);
  expect(state.recent).toEqual(['q3', 'a3', 'next', 'ok', 'again', 'ok']);
});

it.each([-5, NaN, Infinity, 0.5])(
  'stops on invalid classifier usage %s and blocks a new reservation',
  async (tokens) => {
    const { createStructuredAgent } = await import('../structured.js');
    const transport = vi.fn<StructuredTransport>(async () => ({
      status: 'calls',
      tokens: 1,
      calls: [{ name: 'answer_question', args: { message: 'ok' } }],
    }));
    const decide = vi.fn(jev).mockResolvedValueOnce({ tokens, answers: {} });
    const assistant = createStructuredAgent({
      models,
      provider: { jev: decide, transport },
      budget: { limitTokens: 5 },
    });
    const failed = await assistant.ask('invalid');
    expect(failed.reply).toMatchObject({ status: 503 });
    expect(failed.usage.totalTokens).toBeNull();
    expect(failed.usage.calls[0]?.usageStatus).toBe('unknown');
    expect(transport).not.toHaveBeenCalled();
    const next = await assistant.ask('retry');
    expect(next.reply).toMatchObject({ status: 429 });
    expect(decide).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
  },
);

it('settles already metered calls when a later provider returns a negative count', async () => {
  const { config, execute, settle } = plan(async () => ({
    status: 'calls',
    tokens: -1,
    calls: [{ name: 'read', args: {} }],
  }));
  const response = await structuredResponse('stock?', config);
  expect(response.status).toBe(503);
  expect(execute).not.toHaveBeenCalled();
  expect(settle.mock.calls).toEqual([[expect.objectContaining({ totalTokens: 1, cost: null })]]);
});

it('defers stored dialogue compaction when the configured threshold is higher than the default', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const messages = Array.from({ length: 18 }, (_, i) => String(i));
  const memory = { load: async () => ({ history: { messages }, recent: messages.slice(-6) }), save: vi.fn() };
  const transport: StructuredTransport = async () => ({
    status: 'calls',
    tokens: 1,
    calls: [{ name: ReplyTool.Answer, args: { message: 'done' } }],
  });
  const assistant = createStructuredAgent({ provider: { jev, transport }, models, memory, compaction: { turns: 7 } });
  const result = await assistant.ask('next');
  expect(result.usage.calls.map((s) => s.stage)).toEqual(['classify', 'generate', 'review']);
  expect(memory.save).toHaveBeenCalledOnce();
});

it('rejects an invalid byte threshold when creating a response assistant', async () => {
  const { createStructuredAgent } = await import('../structured.js');
  expect(() => createStructuredAgent({ provider: { jev, transport: run }, models, compaction: { bytes: -1 } })).toThrow(
    'compaction.bytes',
  );
});

it('bounds live evidence for generation and review but saves the complete observation', async () => {
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const { z } = await import('zod');
  const data = 'x'.repeat(256 * 1024);
  const lookup = vi.fn(() => ({ data }));
  const save = vi.fn();
  const choice = (choice: string) => ({ type: 'choice' as const, choice, confidence: 1 });
  const reviews: string[] = [];
  const classify: JevDecision = async ({ questions, state }) => {
    if (questions.difficulty) return { tokens: 1, answers: { difficulty: choice('routine'), read: choice('stock') } };
    reviews.push(JSON.stringify(state));
    return { tokens: 1, answers: { review: choice('accept') } };
  };
  const prompts: string[] = [];
  const transport: StructuredTransport = async ({ required, input }) => {
    prompts.push(JSON.stringify(input));
    return {
      status: 'calls',
      tokens: 1,
      calls: [{ name: required ?? ReplyTool.Answer, args: required ? {} : { message: 'Narrow the search' } }],
    };
  };
  const assistant = createStructuredAgent({
    provider: { jev: classify, transport },
    models,
    memory: { load: async () => undefined, save },
    tools: { stock: tool({ kind: 'read', description: 'Stock', inputSchema: z.object({}), execute: lookup }) },
  });
  await assistant.ask('stock?');
  for (const input of [prompts[1]!, reviews[1]!]) {
    expect(input).toContain('outputOmitted');
    expect(input.length).toBeLessThan(4096);
  }
  expect(lookup).toHaveBeenCalledOnce();
  expect(JSON.stringify(save.mock.calls)).toContain(data);
});

it('uses only portable, host-authorized operations in a structured map', async () => {
  const { createStructuredAgent } = await import('../structured.js');
  const { z } = await import('zod');
  const plan = { models, provider: { jev, transport: run } };
  const base = { description: 'Stock', inputSchema: z.object({}) };
  const { read } = createToolCatalog({ read: { tool: tool({ ...base, kind: 'read', execute: () => 42 }), permissions: ['stock.read'] } });
  // @ts-expect-error The structured host has no authenticated grants.
  expect(() => createStructuredAgent({ ...plan, tools: { read } })).toThrow(/permissions/);
  const execute = vi.fn(() => ({ private: 'hidden' }));
  const action = tool({ ...base, kind: 'action', execute, approval: 'required', preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }) });
  const agent = createStructuredAgent({ ...plan, tools: { read: action } });
  expect((await agent.ask('stock?')).reply).toEqual({ message: 'Confirmation required. No action taken.' });
  expect(execute).not.toHaveBeenCalled();
});

it.each([false, true])('keeps incomplete totals null in structured replies and completion events (stream=%s)', async stream => {
  const { config } = plan(async () => ({
    status: 'calls', calls: [{ name: 'read', args: {} }], tokens: 7, inputTokens: 7, usageStatus: 'unknown',
  }));
  const onEvent = vi.fn();
  const { models, provider, tools } = config;
  const response = await structuredResponse('stock?', { models, provider, tools, onEvent }, { stream });
  expect(response.ok).toBe(true);
  if (stream) {
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(await response.text()).toContain('"usage":{"totalTokens":null}');
  } else {
    expect(await response.json()).toMatchObject({ meta: { usage: { totalTokens: null } } });
  }
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'run.completed', totalTokens: null }));
});

it.each(['stock', 'other'])('drafts after a repeated completed lookup with route %s', async route => {
  const routed = route === 'stock';
  const { createStructuredAgent, ReplyTool } = await import('../structured.js');
  const { z } = await import('zod');
  const lookup = vi.fn(() => ({ count: 17 }));
  const stock = defineRead('stock', 'Stock', z.strictObject({}), lookup);
  const choice = (choice: string) => ({ type: 'choice', choice, confidence: 1 });
  const reviewed: unknown[] = [];
  const decide: JevDecision = async ({ questions, state }) => {
    if (questions.difficulty) return { tokens: 1, answers: { difficulty: choice('routine'), read: choice(route) } };
    const proposal = state.proposal as { answer?: string };
    reviewed.push(proposal.answer);
    return { tokens: 1, answers: { review: choice(proposal.answer === '11' ? 'retry' : 'accept') } };
  };
  const read = { name: 'stock', args: {} };
  const answer = (message: string) => ({ name: ReplyTool.Answer, args: { message } });
  const script = routed ? [read, read, answer('17')] : [read, answer('11'), read, answer('17')];
  const transport = vi.fn<StructuredTransport>(async () => ({
    status: 'calls', tokens: 1, calls: [script.shift()!],
  }));
  const assistant = createStructuredAgent({ provider: { jev: decide, transport }, models, tools: [stock], maxSteps: 4 });
  const result = await assistant.ask('stock?');
  expect(result.reply).toEqual({ message: '17' });
  expect(lookup).toHaveBeenCalledOnce();
  expect(reviewed).toEqual(routed ? [undefined, '17'] : [undefined, '11', '17']);
  const queries = transport.mock.calls.map(([q]) => q);
  expect(queries.at(-2)!.tools.map(tool => tool.name)).toContain('stock');
  expect(queries.at(-1)!.tools.map(tool => tool.name)).not.toContain('stock');
  expect(queries.at(-1)!.input).toContainEqual({
    role: 'user',
    content: JSON.stringify({ evidence: [{ ...read, result: { count: 17 } }] }),
  });
});
