import { ToolKind } from '../../tools/define.js';
import { expect, it } from 'vitest';
import { aiSdkUsage, fromAiSdkResult, offerOnly, toModelMessages } from './messages.js';
import type { Item } from '../../types/turn.js';

it('presents definitions as emit-only tools', () => {
  const lookup = offerOnly({
    description: 'Read records',
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
  });
  expect(lookup.description).toBe('Read records');
  expect(lookup.execute).toBeUndefined();
});

it('fromAiSdkResult maps calls, answers, and empty responses', async () => {
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'lookup', input: { q: 'a' } }],
      usage: { totalTokens: 9 },
    }),
  ).resolves.toEqual({ status: 'calls', tokens: 9, calls: [{ name: 'lookup', args: { q: 'a' }, id: 'c1' }] });
  await expect(fromAiSdkResult({ text: 'done', usage: { totalTokens: 4 } })).resolves.toEqual({
    status: 'answer',
    tokens: 4,
    answer: 'done',
  });
  await expect(fromAiSdkResult({ usage: { totalTokens: 2 } })).resolves.toEqual({
    status: 'calls',
    tokens: 2,
    calls: [],
  });
  await expect(fromAiSdkResult({ usage: {} })).resolves.toEqual({ status: 'unavailable', tokens: 0 });
});

it('fromAiSdkResult awaits streamText-style PromiseLike fields and prefers totalUsage', async () => {
  await expect(
    fromAiSdkResult({
      toolCalls: Promise.resolve([{ toolName: 'lookup', input: { q: 'a' } }]),
      text: Promise.resolve(''),
      usage: Promise.resolve({ totalTokens: 4 }),
      totalUsage: Promise.resolve({ totalTokens: 12 }),
    }),
  ).resolves.toEqual({ status: 'calls', tokens: 12, calls: [{ name: 'lookup', args: { q: 'a' } }] });
});

it('fromAiSdkResult never yields executable calls from an unfinished response', async () => {
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'lookup', input: { q: 'a' } }],
      finishReason: 'length',
      usage: { totalTokens: 9 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 9,
    calls: [{ name: 'lookup', args: { q: 'a' }, id: 'c1', invalid: true }],
  });
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolName: 'lookup', input: {}, invalid: true }],
      usage: { totalTokens: 3 },
    }),
  ).resolves.toEqual({ status: 'calls', tokens: 3, calls: [{ name: 'lookup', args: {}, invalid: true }] });
  await expect(fromAiSdkResult({ finishReason: 'error', usage: { totalTokens: 9 } })).resolves.toEqual({
    status: 'unavailable',
    tokens: 9,
  });
  await expect(
    fromAiSdkResult({ finishReason: 'content-filter', text: 'partial', usage: { totalTokens: 9 } }),
  ).resolves.toEqual({ status: 'unavailable', tokens: 9 });
  // A truncated text is partial output, not a final answer.
  await expect(
    fromAiSdkResult({ finishReason: 'length', text: 'partial', usage: { totalTokens: 9 } }),
  ).resolves.toEqual({ status: 'calls', tokens: 9, calls: [] });
});

it('never expands a custom JSON projection during model feedback', () => {
  const row = { id: 1, note: 'X'.repeat(5000) };
  Object.defineProperty(row, 'toJSON', { value: () => ({ id: 1 }) });
  const items: Item[] = [
    { kind: 'call', name: 'lookup', args: {}, id: 'c1' },
    { kind: 'output', name: 'lookup', callId: 'c1', result: [row] },
  ];
  expect(() => toModelMessages(items, 128)).toThrow(/toJSON/);
});

it('toModelMessages renders call and output items, skipping id-less ones', () => {
  const items: Item[] = [
    { kind: 'call', name: 'lookup', args: { q: 'a' }, id: 'c1' },
    { kind: 'output', name: 'lookup', callId: 'c1', result: { rows: 2 } },
    { kind: 'call', name: 'ghost', args: {} },
    { kind: 'output', name: 'ghost', error: 'rejected' },
    { kind: 'answer', value: 'all set' },
  ];
  expect(toModelMessages(items)).toEqual([
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: { q: 'a' } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'lookup',
          output: { type: 'json', value: { rows: 2 } },
        },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: 'all set' }] },
  ]);
});

it('toModelMessages groups consecutive calls into one assistant message', () => {
  const messages = toModelMessages([
    { kind: 'call', id: 'c1', name: 'a', args: {} },
    { kind: 'call', id: 'c2', name: 'b', args: { x: 1 } },
    { kind: 'output', name: 'a', callId: 'c1', result: { v: 1 } },
    { kind: 'output', name: 'b', callId: 'c2', error: 'rejected' },
  ]);
  expect(messages).toEqual([
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'a', input: {} },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'b', input: { x: 1 } },
      ],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'a', output: { type: 'json', value: { v: 1 } } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c2',
          toolName: 'b',
          output: { type: 'error-text', value: 'rejected' },
        },
      ],
    },
  ]);
});

it('fromAiSdkResult never offers provider-executed calls for local execution', async () => {
  await expect(
    fromAiSdkResult({
      toolCalls: [
        { toolCallId: 'c1', toolName: 'web_search', input: { q: 'a' }, providerExecuted: true },
        { toolCallId: 'c2', toolName: 'lookup', input: { q: 'a' } },
      ],
      usage: { totalTokens: 9 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 9,
    calls: [
      { name: 'web_search', args: { q: 'a' }, id: 'c1', providerExecuted: true },
      { name: 'lookup', args: { q: 'a' }, id: 'c2' },
    ],
  });
});

it('toModelMessages reconstructs one step of interleaved calls and outputs into one block', () => {
  // runTurn records call→output→call→output; one inference still means one
  // assistant message followed by its tool results.
  const items: Item[] = [
    { kind: 'call', name: 'a', args: {}, id: 'c1', step: 0 },
    { kind: 'output', name: 'a', callId: 'c1', result: 1 },
    { kind: 'call', name: 'b', args: {}, id: 'c2', step: 0 },
    { kind: 'output', name: 'b', callId: 'c2', result: 2 },
    { kind: 'call', name: 'c', args: {}, id: 'c3', step: 1 },
    { kind: 'output', name: 'c', callId: 'c3', result: 3 },
  ];
  expect(toModelMessages(items)).toEqual([
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'a', input: {} },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'b', input: {} },
      ],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'a', output: { type: 'json', value: 1 } }],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c2', toolName: 'b', output: { type: 'json', value: 2 } }],
    },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c3', toolName: 'c', input: {} }],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c3', toolName: 'c', output: { type: 'json', value: 3 } }],
    },
  ]);
});

it('fromAiSdkResult reattaches provider tool results to their calls', async () => {
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: { q: 'a' }, providerExecuted: true }],
      toolResults: [{ toolCallId: 'c1', toolName: 'web_search', output: { hits: 3 }, providerExecuted: true }],
      usage: { totalTokens: 9 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 9,
    calls: [{ name: 'web_search', args: { q: 'a' }, id: 'c1', providerExecuted: true, result: { hits: 3 } }],
  });
});

it('fromAiSdkResult reattaches provider tool errors from content', async () => {
  // The SDK reports provider-executed failures as `tool-error` parts in
  // `content`; `toolResults` only carries successes.
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: { q: 'a' }, providerExecuted: true }],
      content: [{ type: 'tool-error', toolCallId: 'c1', error: new Error('rate limited') }],
      usage: { totalTokens: 9 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 9,
    calls: [{ name: 'web_search', args: { q: 'a' }, id: 'c1', providerExecuted: true, error: 'rate limited' }],
  });
});

it('keeps the call and usage when a provider error cannot be serialized', async () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: {}, providerExecuted: true }],
      content: [{ type: 'tool-error', toolCallId: 'c1', error: circular }],
      usage: { totalTokens: 7 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 7,
    calls: [{ name: 'web_search', args: {}, id: 'c1', providerExecuted: true, error: '[object Object]' }],
  });
});

it('toModelMessages re-sends a provider-executed error', () => {
  const items: Item[] = [
    { kind: 'call', name: 'web_search', args: {}, id: 'c1', providerExecuted: true, step: 0 },
    { kind: 'output', name: 'web_search', callId: 'c1', error: 'rate limited' },
  ];
  expect(toModelMessages(items)).toEqual([
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: {}, providerExecuted: true },
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'web_search',
          output: { type: 'error-json', value: 'rate limited' },
        },
      ],
    },
  ]);
});

it('marks provider-executed calls invalid on a truncated response', async () => {
  // A truncated response is unvalidated — partial provider results do not
  // replay, the calls go back for a retry like any invalid proposal.
  await expect(
    fromAiSdkResult({
      toolCalls: [{ toolCallId: 'c1', toolName: 'web_search', input: { q: 'a' }, providerExecuted: true }],
      toolResults: [{ toolCallId: 'c1', toolName: 'web_search', output: { hits: 3 }, providerExecuted: true }],
      finishReason: 'length',
      usage: { totalTokens: 5 },
    }),
  ).resolves.toEqual({
    status: 'calls',
    tokens: 5,
    calls: [{ name: 'web_search', args: { q: 'a' }, id: 'c1', invalid: true }],
  });
});

it('toModelMessages marks provider-executed calls and their results', () => {
  const items: Item[] = [
    { kind: 'call', name: 'web_search', args: {}, id: 'c1', providerExecuted: true, step: 0 },
    { kind: 'output', name: 'web_search', callId: 'c1', result: { hits: 3 } },
  ];
  // Provider-executed results are embedded in the assistant message itself.
  expect(toModelMessages(items)).toEqual([
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: {}, providerExecuted: true },
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'web_search',
          output: { type: 'json', value: { hits: 3 } },
        },
      ],
    },
  ]);
});

it('toModelMessages mixes provider-executed and local results in one step', () => {
  const items: Item[] = [
    { kind: 'call', name: 'web_search', args: {}, id: 'c1', providerExecuted: true, step: 0 },
    { kind: 'output', name: 'web_search', callId: 'c1', result: { hits: 3 } },
    { kind: 'call', name: 'lookup', args: {}, id: 'c2', step: 0 },
    { kind: 'output', name: 'lookup', callId: 'c2', result: 'rows' },
  ];
  expect(toModelMessages(items)).toEqual([
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: {}, providerExecuted: true },
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'web_search',
          output: { type: 'json', value: { hits: 3 } },
        },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'lookup', input: {} },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c2',
          toolName: 'lookup',
          output: { type: 'json', value: 'rows' },
        },
      ],
    },
  ]);
});

it('runs an AI SDK model through the model session and feeds back validated output', async () => {
  const { MockLanguageModelV3 } = await import('ai/test');
  const { z } = await import('zod');
  const { registerTools } = await import('./registry.js');
  const { modelAssistant } = await import('./model-session.js');
  const { tool } = await import('../../tools/registry.js');
  const usage: number[] = [];
  const model = new MockLanguageModelV3({
    async doGenerate({ prompt }) {
      const next = prompt.some(message => message.role === 'tool');
      return {
        content: next
          ? [{ type: 'text' as const, text: 'done' }]
          : [{ type: 'tool-call' as const, toolCallId: 'c', toolName: 'lookup', input: '{}' }],
        finishReason: { unified: next ? ('stop' as const) : ('tool-calls' as const), raw: undefined },
        usage: {
          inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  const session = modelAssistant({
    model,
    tools: registerTools({
      lookup: tool({
        kind: ToolKind.Read,
        description: 'lookup',
        inputSchema: z.strictObject({}),
        execute: async () => 7,
      }),
    }).catalog,
    onUsage: tokens => usage.push(tokens),
  }).open();
  expect(await session.send('read')).toBe('done');
  expect(session.items).toContainEqual({ kind: 'output', callId: 'c', name: 'lookup', result: 7 });
  expect(usage).toEqual([3, 3]);
});

it('reads generation cost from OpenRouter without treating an absent cost as zero', () => {
  const totalUsage = {
    totalTokens: 7,
    inputTokens: 4,
    outputTokens: 3,
    inputTokenDetails: { noCacheTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
    outputTokenDetails: { textTokens: 3, reasoningTokens: 0 },
  };
  const providerMetadata = { openrouter: { usage: { cost: 0.04 } } };
  expect(aiSdkUsage('test', { totalUsage, providerMetadata })).toEqual({
    model: 'test',
    inputTokens: 4,
    cachedInputTokens: 0,
    outputTokens: 3,
    tokens: 7,
    cost: 0.04,
  });
  expect(aiSdkUsage('test', { totalUsage, providerMetadata: {} }).cost).toBeUndefined();
  for (const cost of ['', ' ', '0x20', 'bad', -1, Infinity, false, null]) {
    expect(aiSdkUsage('test', { totalUsage, providerMetadata: { gateway: { cost } } }).cost).toBeUndefined();
  }
  expect(
    aiSdkUsage('test', { totalUsage, providerMetadata: { ...providerMetadata, gateway: { cost: '0' } } }).cost,
  ).toBe(0);
  expect(aiSdkUsage('test', { totalUsage, providerMetadata: {}, usage: { raw: { cost: '2.5e-3' } } }).cost).toBe(
    0.0025,
  );
  expect(
    aiSdkUsage('test', { totalUsage: { ...totalUsage, totalTokens: undefined }, providerMetadata: {} }).tokens,
  ).toBe(7);
});

it('pairs feedback by step, tool name and ID, including reused provider IDs', () => {
  const items: Item[] = [
    { kind: 'output', name: 'a', callId: '1', result: 'orphan' },
    { kind: 'call', step: 0, id: '1', name: 'a', args: {}, providerExecuted: true },
    { kind: 'output', name: 'b', callId: '1', result: 'wrong' },
    { kind: 'call', step: 1, id: '1', name: 'a', args: {} },
    { kind: 'output', name: 'a', callId: '1', result: 'ok' },
  ];
  const messages = toModelMessages(items);
  expect(messages.map(m => m.role)).toEqual(['assistant', 'assistant', 'tool']);
  expect(messages[0]).toMatchObject({
    content: [{ providerExecuted: true }, { output: { type: 'error-json', value: 'missing_tool_result' } }],
  });
  expect(messages[2]).toMatchObject({ content: [{ output: { value: 'ok' } }] });
});
it('omits oversized UTF-8 values only from the live view', () => {
  const result = '€'.repeat(50);
  const items: Item[] = [
    { kind: 'call', id: 'x', name: 'a', args: {} },
    { kind: 'output', name: 'a', callId: 'x', result },
  ];
  expect(toModelMessages(items, 128)[1]).toMatchObject({
    content: [{ output: { value: { completed: true, outputOmitted: true, originalBytes: 152 } } }],
  });
  expect(toModelMessages(items, 152)[1]).toMatchObject({ content: [{ output: { value: result } }] });
  expect(toModelMessages([items[0]!, ...items])).toEqual([]);
});

it('never attaches mismatched or ambiguous provider results', async () => {
  const call = { toolCallId: 'c', toolName: 'a', input: {}, providerExecuted: true };
  const row = { ...call, output: 1 };
  for (const toolResults of [[{ ...row, toolName: 'other' }], [row, row]]) {
    expect(await fromAiSdkResult({ toolCalls: [call], toolResults })).toEqual({
      status: 'calls',
      tokens: 0,
      calls: [{ id: 'c', name: 'a', args: {}, providerExecuted: true }],
    });
  }
});

it('rejects ambiguous provider evidence across calls, successes and errors', async () => {
  const call = { toolCallId: 'x', toolName: 'stock', input: {}, providerExecuted: true };
  const row = { ...call, output: 12 };
  const error = { ...call, type: 'tool-error', error: 'failed' };
  for (const extra of [
    { toolCalls: [call, { ...call, input: { sku: 'b' } }] },
    { content: [error] },
    { toolResults: [], content: [error, error] },
  ]) {
    const result = await fromAiSdkResult({ toolCalls: [call], toolResults: [row], ...extra });
    expect(result.status).toBe('calls');
    if (result.status === 'calls')
      for (const c of result.calls) {
        expect(c).not.toHaveProperty('result');
        expect(c).not.toHaveProperty('error');
      }
  }
});

it('shares the result budget across steps and prefers the newest complete result', () => {
  const items: Item[] = [0, 1].flatMap(step => [
    { kind: 'call' as const, name: 'stock', id: String(step), step, args: {} },
    { kind: 'output' as const, name: 'stock', callId: String(step), result: String(step).repeat(80) },
  ]);
  const messages = toModelMessages(items, 128);
  expect(JSON.stringify(messages)).not.toContain('0'.repeat(80));
  expect(JSON.stringify(messages)).toContain('outputOmitted');
  expect(JSON.stringify(messages)).toContain('1'.repeat(80));
  expect(JSON.stringify(items)).toContain('0'.repeat(80));
});

it('never lets orphan results displace a matched observation', () => {
  const messages = toModelMessages(
    [
      { kind: 'call', id: 'a', name: 'stock', args: {} },
      { kind: 'output', callId: 'a', name: 'stock', result: 'verified' },
      { kind: 'output', callId: 'missing', name: 'stock', result: 'x'.repeat(122) },
    ],
    128,
  );
  expect(messages[1]).toMatchObject({ content: [{ output: { value: 'verified' } }] });
});
