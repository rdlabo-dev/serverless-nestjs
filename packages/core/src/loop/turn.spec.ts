import { tool } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { fromAiSdkTool } from '../providers/ai-sdk/tool.js';
import { runTurn } from './turn.js';
import type { Item } from './turn.js';

it('only executes an offered tool with valid arguments and charges every inference', async () => {
  const read = vi.fn(async ({ day }: { day: string }) => day);
  const lookup = await fromAiSdkTool(
    'lookup',
    tool({ inputSchema: z.strictObject({ day: z.iso.date() }), execute: (input) => read(input) }),
  );
  const items: Item[] = [];
  const usage = vi.fn();
  const reply = await runTurn({
    items,
    maxSteps: 3,
    context: () => ({ messages: [] }),
    query: () => ({ tools: [{ ...lookup, terminal: true }] }),
    infer: async (_, step) => ({
      status: 'calls',
      calls: [
        { name: step === 0 ? 'unavailable_tool' : lookup.name, args: { day: step === 1 ? 'bad' : '2026-12-12' } },
      ],
      tokens: step + 1,
    }),
    usage,
    answer: (value: unknown) => `answered:${String(value)}`,
    exhausted: () => 'clarify',
    unavailable: () => 'offline',
  });
  expect(reply).toBe('2026-12-12');
  expect(read.mock.calls).toEqual([[{ day: '2026-12-12' }]]);
  expect(usage.mock.calls).toEqual([[1], [2], [3]]);
  expect(items).toEqual([
    { kind: 'call', name: 'unavailable_tool', args: { day: '2026-12-12' }, step: 0 },
    { kind: 'output', name: 'unavailable_tool', error: 'not_offered' },
    { kind: 'call', name: 'lookup', args: { day: 'bad' }, step: 1 },
    { kind: 'output', name: 'lookup', error: 'invalid' },
    { kind: 'call', name: 'lookup', args: { day: '2026-12-12' }, step: 2 },
    { kind: 'output', name: 'lookup', result: '2026-12-12' },
  ]);
});

it('feeds a non-terminal result back and continues the turn', async () => {
  const steps: string[] = [];
  const reply = await runTurn({
    maxSteps: 2,
    context: () => undefined,
    query: (_, items) => {
      steps.push(JSON.stringify(items));
      return {
        tools: [
          { name: 'read', execute: async () => ({ count: 42 }) },
          { name: 'answer', terminal: true, execute: async (call) => (call.args as { text: string }).text },
        ],
      };
    },
    infer: async (_, step) =>
      step === 0
        ? { status: 'calls', calls: [{ name: 'read', args: {} }], tokens: 1 }
        : { status: 'calls', calls: [{ name: 'answer', args: { text: '42 items' } }], tokens: 1 },
    usage: () => undefined,
    answer: (value) => String(value),
    exhausted: () => 'clarify',
    unavailable: () => 'offline',
  });
  expect(reply).toBe('42 items');
  // The second query sees the read call and its output item.
  expect(steps[1]).toContain('"kind":"output"');
  expect(steps[1]).toContain('"result":{"count":42}');
});

it('rejects maxSteps < 1', async () => {
  await expect(
    runTurn({
      maxSteps: 0,
      context: () => undefined,
      query: () => ({ tools: [] }),
      infer: async () => ({ status: 'unavailable', tokens: 0 }),
      usage: () => undefined,
      answer: () => 'answered',
      exhausted: () => 'clarify',
      unavailable: () => 'offline',
    }),
  ).rejects.toThrow('at least one step');
});

describe('trajectory completeness', () => {
  it('records answers outside tool calls and reports abort distinctly', async () => {
    const items: Item[] = [];
    const abort = new AbortController();
    abort.abort();
    const reply = await runTurn({
      items,
      maxSteps: 3,
      signal: abort.signal,
      query: () => ({ tools: [] }),
      context: () => undefined,
      infer: async () => ({ status: 'answer', tokens: 1, answer: 'no tools needed' }),
      usage: () => undefined,
      answer: () => 'answered',
      aborted: () => 'stopped',
      exhausted: () => 'done',
      unavailable: () => 'unavailable',
    });
    expect(reply).toBe('stopped');

    const recorded: Item[] = [];
    const answered = await runTurn({
      items: recorded,
      maxSteps: 1,
      query: () => ({ tools: [] }),
      context: () => undefined,
      infer: async () => ({ status: 'answer', tokens: 1, answer: 'done directly' }),
      usage: () => undefined,
      answer: (value) => `reply:${value}`,
      exhausted: () => 'done',
      unavailable: () => 'unavailable',
    });
    expect(answered).toBe('reply:done directly');
    expect(recorded).toEqual([{ kind: 'answer', value: 'done directly' }]);
  });
});

describe('execution policy', () => {
  const tools = [
    { name: 'a', terminal: true, execute: async () => 'A' },
    { name: 'b', terminal: true, execute: async () => 'B' },
  ];
  const base = {
    maxSteps: 2,
    context: () => undefined,
    query: () => ({ tools }),
    infer: async () => ({
      tokens: 0,
      status: 'calls' as const,
      calls: [
        { args: undefined, name: 'a' },
        { args: undefined, name: 'b' },
      ],
    }),
    usage: () => {},
    answer: (value: unknown) => `answered:${String(value)}`,
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
  };

  it('executes nothing when a step proposes multiple calls (default single)', async () => {
    const items: Item[] = [];
    const reply = await runTurn({ ...base, items });
    expect(reply).toBe('clarify');
    expect(items).toEqual([
      { kind: 'call', name: 'a', step: 0 },
      { kind: 'output', name: 'a', error: 'invalid' },
      { kind: 'call', name: 'b', step: 0 },
      { kind: 'output', name: 'b', error: 'invalid' },
      { kind: 'call', name: 'a', step: 1 },
      { kind: 'output', name: 'a', error: 'invalid' },
      { kind: 'call', name: 'b', step: 1 },
      { kind: 'output', name: 'b', error: 'invalid' },
    ]);
  });

  it.each(['same', '', ' '])('blocks invalid IDs [%s] even under each dispatch', async (id) => {
    const items: Item[] = [];
    expect(
      await runTurn({
        ...base,
        items,
        maxSteps: 1,
        dispatch: 'each',
        infer: async () => ({
          status: 'calls',
          tokens: 1,
          calls: tools.map(({ name }) => ({ name, id, args: {} })),
        }),
      }),
    ).toBe('clarify');
    expect(items.filter((i) => i.kind === 'output')).toMatchObject([{ error: 'invalid' }, { error: 'invalid' }]);
  });

  it('dispatches every offered call in order under each', async () => {
    const reply = await runTurn({ ...base, dispatch: 'each' });
    expect(reply).toBe('A');
  });

  it('each marks a bad-argument call invalid before dispatching', async () => {
    const items: Item[] = [];
    const executed: string[] = [];
    await runTurn({
      ...base,
      dispatch: 'each',
      items,
      maxSteps: 1,
      query: () => ({
        tools: [
          {
            name: 'a',
            execute: async () => {
              executed.push('a');
              return 'ran';
            },
          },
          {
            name: 'b',
            validate: () => false,
            execute: async () => {
              executed.push('b');
              return 'B';
            },
          },
        ],
      }),
      infer: async () => ({
        tokens: 0,
        status: 'calls' as const,
        calls: [
          { args: undefined, name: 'a', id: 'c1' },
          { args: undefined, name: 'b', id: 'c2' },
        ],
      }),
    });
    // 'b' fails its argument check at verdict time — 'a' still executes,
    // 'b' is recorded 'invalid' without dispatching.
    expect(executed).toEqual(['a']);
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', result: 'ran' },
      { kind: 'call', name: 'b', id: 'c2', step: 0 },
      { kind: 'output', name: 'b', callId: 'c2', error: 'invalid' },
    ]);
  });

  it('each validates the whole response and executes only the offered subset', async () => {
    const items: Item[] = [];
    const executed: string[] = [];
    await runTurn({
      ...base,
      dispatch: 'each',
      items,
      maxSteps: 1,
      query: () => ({
        tools: [
          {
            name: 'a',
            execute: async () => {
              executed.push('a');
              return 'ran';
            },
          },
        ],
      }),
      infer: async () => ({
        tokens: 0,
        status: 'calls' as const,
        calls: [
          { args: undefined, name: 'a', id: 'c1' },
          { args: undefined, name: 'missing', id: 'c2' },
          { args: undefined, name: 'bad', id: 'c3', invalid: true },
        ],
      }),
    });
    // 'each' runs the valid subset — every sibling verdict was already
    // fixed before 'a' executed.
    expect(executed).toEqual(['a']);
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', result: 'ran' },
      { kind: 'call', name: 'missing', id: 'c2', step: 0 },
      { kind: 'output', name: 'missing', callId: 'c2', error: 'not_offered' },
      { kind: 'call', name: 'bad', id: 'c3', invalid: true, step: 0 },
      { kind: 'output', name: 'bad', callId: 'c3', error: 'invalid' },
    ]);
  });

  it('records every call a terminal result ends the turn before', async () => {
    const items: Item[] = [];
    const executed: string[] = [];
    const reply = await runTurn({
      ...base,
      dispatch: 'each',
      items,
      maxSteps: 1,
      query: () => ({
        tools: [
          {
            name: 'a',
            terminal: true,
            execute: async () => {
              executed.push('a');
              return 'A';
            },
          },
          {
            name: 'b',
            execute: async () => {
              executed.push('b');
              return 'B';
            },
          },
        ],
      }),
      infer: async () => ({
        tokens: 0,
        status: 'calls' as const,
        calls: [
          { args: undefined, name: 'a', id: 'c1' },
          { args: undefined, name: 'b', id: 'c2' },
          { args: undefined, name: 'missing', id: 'c3' },
        ],
      }),
    });
    // The terminal result ends the turn; the calls after it stay in the
    // trajectory — 'skipped' when executable, their verdict otherwise.
    expect(reply).toBe('A');
    expect(executed).toEqual(['a']);
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', result: 'A' },
      { kind: 'call', name: 'b', id: 'c2', step: 0 },
      { kind: 'output', name: 'b', callId: 'c2', error: 'skipped' },
      { kind: 'call', name: 'missing', id: 'c3', step: 0 },
      { kind: 'output', name: 'missing', callId: 'c3', error: 'not_offered' },
    ]);
  });
});

describe('cancellation', () => {
  const execute = vi.fn(async () => 'result');
  const base = {
    maxSteps: 3,
    context: () => undefined,
    query: () => ({ tools: [{ name: 'a', terminal: true, execute }] }),
    usage: () => {},
    answer: () => 'answered',
    aborted: () => 'stopped',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
  };

  it('does not execute a call when aborted during inference', async () => {
    const abort = new AbortController();
    execute.mockClear();
    const reply = await runTurn({
      ...base,
      signal: abort.signal,
      infer: async () => {
        abort.abort();
        return { status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 3 };
      },
    });
    expect(reply).toBe('stopped');
    expect(execute).not.toHaveBeenCalled();
  });

  it('records and aborts when context resolution throws through the signal', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    execute.mockClear();
    const reply = await runTurn({
      ...base,
      items,
      signal: abort.signal,
      context: () => {
        abort.abort();
        abort.signal.throwIfAborted();
      },
      infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a', id: 'c1' }], tokens: 1 }),
    });
    expect(reply).toBe('stopped');
    expect(execute).not.toHaveBeenCalled();
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', error: 'skipped' },
    ]);
  });

  it('does not execute a call when context resolution aborts', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    execute.mockClear();
    const reply = await runTurn({
      ...base,
      items,
      signal: abort.signal,
      context: () => {
        abort.abort();
        return undefined;
      },
      infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a', id: 'c1' }], tokens: 1 }),
    });
    expect(reply).toBe('stopped');
    expect(execute).not.toHaveBeenCalled();
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', error: 'skipped' },
    ]);
  });

  it('records the emitted calls when aborted during inference', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    const reply = await runTurn({
      ...base,
      dispatch: 'each',
      items,
      signal: abort.signal,
      infer: async () => {
        abort.abort();
        return {
          status: 'calls',
          calls: [
            { args: undefined, name: 'a', id: 'c1' },
            { args: undefined, name: 'missing', id: 'c2' },
          ],
          tokens: 3,
        };
      },
    });
    expect(reply).toBe('stopped');
    expect(execute).not.toHaveBeenCalled();
    expect(items).toEqual([
      { kind: 'call', name: 'a', id: 'c1', step: 0 },
      { kind: 'output', name: 'a', callId: 'c1', error: 'skipped' },
      { kind: 'call', name: 'missing', id: 'c2', step: 0 },
      { kind: 'output', name: 'missing', callId: 'c2', error: 'not_offered' },
    ]);
  });

  it('stops between calls in each dispatch when aborted mid-step', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    const first = vi.fn(async () => {
      abort.abort();
      return 'first';
    });
    execute.mockClear();
    const reply = await runTurn({
      ...base,
      dispatch: 'each',
      items,
      signal: abort.signal,
      query: () => ({
        tools: [
          { name: 'a', execute: first },
          { name: 'b', execute },
        ],
      }),
      infer: async () => ({
        status: 'calls',
        calls: [
          { args: undefined, name: 'a' },
          { args: undefined, name: 'b' },
        ],
        tokens: 1,
      }),
    });
    expect(reply).toBe('stopped');
    expect(first).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(items).toEqual([
      { kind: 'call', name: 'a', step: 0 },
      { kind: 'output', name: 'a', result: 'first' },
      { kind: 'call', name: 'b', step: 0 },
      { kind: 'output', name: 'b', error: 'skipped' },
    ]);
  });

  it('builds context once per step even for terminal tools', async () => {
    const context = vi.fn(() => ({ deep: true }));
    await runTurn({
      ...base,
      context,
      query: () => ({
        tools: [{ name: 'a', terminal: true, execute, finalize: async () => 'final' }],
      }),
      infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 1 }),
    });
    expect(context).toHaveBeenCalledTimes(1);
  });

  it('resolves an undefined context once per step', async () => {
    const context = vi.fn(() => undefined);
    await runTurn({
      ...base,
      context,
      dispatch: 'each',
      maxSteps: 1,
      query: () => ({
        tools: [
          { name: 'a', execute: async () => 'A' },
          { name: 'b', execute: async () => 'B' },
        ],
      }),
      infer: async () => ({
        tokens: 0,
        status: 'calls' as const,
        calls: [
          { args: undefined, name: 'a', id: 'c1' },
          { args: undefined, name: 'b', id: 'c2' },
        ],
      }),
    });
    expect(context).toHaveBeenCalledTimes(1);
  });
});

describe('cancellation edge cases', () => {
  const base = {
    maxSteps: 2,
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
  };

  it('falls back to exhausted when aborted has no handler', async () => {
    const abort = new AbortController();
    abort.abort();
    const reply = await runTurn({
      ...base,
      signal: abort.signal,
      infer: async () => ({ status: 'unavailable', tokens: 0 }),
    });
    expect(reply).toBe('clarify');
  });

  it('records the result but returns the aborted reply when a terminal tool races the abort', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    const reply = await runTurn({
      ...base,
      items,
      signal: abort.signal,
      query: () => ({
        tools: [
          {
            name: 'a',
            terminal: true,
            execute: async () => {
              abort.abort();
              return 'result';
            },
          },
        ],
      }),
      infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 1 }),
      aborted: () => 'stopped',
    });
    expect(reply).toBe('stopped');
    expect(items).toEqual([
      { kind: 'call', name: 'a', step: 0 },
      { kind: 'output', name: 'a', result: 'result' },
    ]);
  });
});

describe('invalid and aborted calls', () => {
  const base = {
    maxSteps: 2,
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
  };

  it('never executes a call the provider itself invalidated', async () => {
    const executed: string[] = [];
    const items: Item[] = [];
    const reply = await runTurn({
      ...base,
      items,
      dispatch: 'each',
      infer: async (_query, step) =>
        step === 0
          ? {
              status: 'calls' as const,
              calls: [
                { name: 'a', args: {}, invalid: true },
                { name: 'a', args: { ok: true } },
              ],
              tokens: 3,
            }
          : { status: 'answer' as const, answer: 'done', tokens: 1 },
      query: () => ({
        tools: [
          {
            name: 'a',
            execute: async () => {
              executed.push('a');
              return 'done';
            },
          },
        ],
      }),
      answer: () => 'next',
    });
    expect(reply).toBe('next');
    expect(executed).toEqual(['a']);
    expect(items[1]).toEqual({ kind: 'output', name: 'a', error: 'invalid' });
    expect(items[3]).toEqual({ kind: 'output', name: 'a', result: 'done' });
  });

  it('routes a cancellation-driven execute rejection to the aborted reply', async () => {
    const abort = new AbortController();
    const items: Item[] = [];
    const reply = await runTurn({
      ...base,
      items,
      signal: abort.signal,
      aborted: () => 'stopped',
      infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 1 }),
      query: () => ({
        tools: [
          {
            name: 'a',
            execute: async () => {
              abort.abort();
              throw new DOMException('The operation was aborted', 'AbortError');
            },
          },
        ],
      }),
    });
    expect(reply).toBe('stopped');
    expect(items).toEqual([
      { kind: 'call', name: 'a', step: 0 },
      { kind: 'output', name: 'a', error: 'aborted' },
    ]);
  });

  it('propagates an AbortError thrown without a cancellation', async () => {
    await expect(
      runTurn({
        ...base,
        infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 1 }),
        query: () => ({
          tools: [
            {
              name: 'a',
              execute: async () => {
                throw new DOMException('The operation was aborted', 'AbortError');
              },
            },
          ],
        }),
      }),
    ).rejects.toThrow('The operation was aborted');
  });
});

it.each(['resolve', 'reject'])('stops on cancellation during terminal finalize (%s)', async (outcome) => {
  const abort = new AbortController();
  const reply = await runTurn({
    maxSteps: 1,
    items: [],
    context: () => undefined,
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    aborted: () => 'stopped',
    signal: abort.signal,
    infer: async () => ({ status: 'calls', calls: [{ args: undefined, name: 'a' }], tokens: 1 }),
    query: () => ({
      tools: [
        {
          name: 'a',
          terminal: true,
          execute: async () => 'raw',
          finalize: async () => {
            abort.abort();
            if (outcome === 'reject') throw new DOMException('The operation was aborted', 'AbortError');
            return 'finalized';
          },
        },
      ],
    }),
  });
  expect(reply).toBe('stopped');
});

it.each(['resolve', 'reject'])('stops on cancellation during answer (%s)', async (outcome) => {
  const abort = new AbortController();
  const reply = await runTurn({
    maxSteps: 1,
    items: [],
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    aborted: () => 'stopped',
    signal: abort.signal,
    infer: async () => ({ status: 'answer', answer: 'text', tokens: 1 }),
    answer: async () => {
      abort.abort();
      if (outcome === 'reject') throw new DOMException('The operation was aborted', 'AbortError');
      return 'answered';
    },
  });
  expect(reply).toBe('stopped');
});

it('returns the aborted reply when infer rejects through cancellation', async () => {
  const abort = new AbortController();
  const reply = await runTurn({
    maxSteps: 1,
    items: [],
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    aborted: () => 'stopped',
    signal: abort.signal,
    infer: async () => {
      abort.abort();
      throw new DOMException('The operation was aborted', 'AbortError');
    },
  });
  expect(reply).toBe('stopped');
});

describe('provider-executed calls', () => {
  const base = {
    maxSteps: 1,
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
  };

  it('does not count provider-executed calls toward the single dispatch limit', async () => {
    const executed: string[] = [];
    const reply = await runTurn({
      ...base,
      dispatch: 'single',
      infer: async () => ({
        status: 'calls',
        calls: [
          { name: 'web_search', args: {}, id: 'c1', providerExecuted: true, result: 'hits' },
          { name: 'a', args: {}, id: 'c2' },
        ],
        tokens: 1,
      }),
      query: () => ({
        tools: [
          {
            name: 'a',
            terminal: true,
            execute: async () => {
              executed.push('a');
              return 'done';
            },
          },
        ],
      }),
    });
    expect(reply).toBe('done');
    expect(executed).toEqual(['a']);
  });

  it('records the provider output when the adapter captured one', async () => {
    const items: Item[] = [];
    await runTurn({
      ...base,
      dispatch: 'each',
      items,
      infer: async () => ({
        status: 'calls',
        calls: [{ name: 'web_search', args: {}, id: 'c1', providerExecuted: true, result: 'hits' }],
        tokens: 1,
      }),
    });
    expect(items).toEqual([
      { kind: 'call', name: 'web_search', args: {}, id: 'c1', providerExecuted: true, result: 'hits', step: 0 },
      { kind: 'output', name: 'web_search', callId: 'c1', result: 'hits' },
    ]);
  });

  it('records the provider error when the adapter captured one', async () => {
    const items: Item[] = [];
    await runTurn({
      ...base,
      dispatch: 'each',
      items,
      infer: async () => ({
        status: 'calls',
        calls: [{ name: 'web_search', args: {}, id: 'c1', providerExecuted: true, error: 'rate limited' }],
        tokens: 1,
      }),
    });
    expect(items).toEqual([
      { kind: 'call', name: 'web_search', args: {}, id: 'c1', providerExecuted: true, error: 'rate limited', step: 0 },
      { kind: 'output', name: 'web_search', callId: 'c1', error: 'rate limited' },
    ]);
  });
});

it('invokes the aborted reply once when answer resolves after the signal', async () => {
  const abort = new AbortController();
  let abortedCalls = 0;
  const reply = await runTurn({
    maxSteps: 1,
    items: [],
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    aborted: () => {
      abortedCalls += 1;
      return 'stopped';
    },
    signal: abort.signal,
    infer: async () => ({ status: 'answer', answer: 'text', tokens: 1 }),
    answer: async () => {
      abort.abort();
      return 'answered';
    },
  });
  expect(reply).toBe('stopped');
  expect(abortedCalls).toBe(1);
});

it('rejects the whole response when a valid call arrives with a provider-invalidated call', async () => {
  const executed: string[] = [];
  const items: Item[] = [];
  const reply = await runTurn({
    maxSteps: 1,
    items,
    context: () => undefined,
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    infer: async () => ({
      status: 'calls',
      calls: [
        { name: 'a', args: {}, invalid: true },
        { name: 'a', args: { ok: true } },
      ],
      tokens: 1,
    }),
    query: () => ({
      tools: [
        {
          name: 'a',
          execute: async () => {
            executed.push('a');
            return 'done';
          },
        },
      ],
    }),
  });
  expect(reply).toBe('clarify');
  expect(executed).toEqual([]);
  expect(items.filter((item) => item.kind === 'output').map((item) => item.error)).toEqual(['invalid', 'invalid']);
});

it('records provider-executed-only steps without marking them invalid under single', async () => {
  const items: Item[] = [];
  const reply = await runTurn({
    maxSteps: 2,
    items,
    context: () => undefined,
    query: () => ({ tools: [] }),
    usage: () => {},
    answer: () => 'answered',
    unavailable: () => 'offline',
    exhausted: () => 'clarify',
    infer: async (_q, step) =>
      step === 0
        ? {
            status: 'calls' as const,
            calls: [{ name: 'web_search', args: {}, id: 'c1', providerExecuted: true, result: 'hits' }],
            tokens: 1,
          }
        : { status: 'answer' as const, answer: 'done', tokens: 1 },
  });
  expect(reply).toBe('answered');
  expect(items.map(({ kind }) => kind)).toEqual(['call', 'output', 'answer']);
});

it('does not enable parallel reads for a NaN limit at the JS boundary', async () => {
  const read = vi.fn(async () => 1);
  const stock = { name: 'stock', execute: read, read };
  await runTurn({
    maxSteps: 1,
    maxParallelReads: NaN,
    context: () => undefined,
    query: () => ({ tools: [stock] }),
    infer: async () => ({
      status: 'calls', tokens: 1, calls: ['red', 'white'].map(sku => ({ name: 'stock', args: { sku } })),
    }),
    usage: () => undefined,
    answer: String,
    exhausted: () => 'stop',
    unavailable: () => 'offline',
  });
  expect(read).not.toHaveBeenCalled();
});

it('finalizes with the executed tool even if the host replaces its catalog during execution', async () => {
  const tools = [{
    name: 'reserve', terminal: true,
    async execute() {
      tools[0] = { ...tools[0], finalize: () => 'replacement' };
      return 'receipt';
    },
    finalize: (result: unknown) => String(result),
  }];
  const reply = await runTurn({
    maxSteps: 1, query: () => ({ tools }), context: () => ({}),
    infer: async () => ({ status: 'calls', calls: [{ name: 'reserve', args: {} }], tokens: 1 }),
    usage() {}, answer: String, exhausted: () => 'exhausted', unavailable: () => 'offline',
  });
  expect(reply).toBe('receipt');
});
