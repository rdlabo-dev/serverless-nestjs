import { runTurn } from '../loop/turn.js';
import { describe, expect, it, vi } from 'vitest';
import { singleCallResult } from './responses.js';

describe('required tool execution', () => {
  const call = (name: string) => ({ type: 'function_call', name, arguments: '{}' });
  it.each([
    ['text without a tool', [{ type: 'message', content: [] }]],
    ['multiple tools', [call('lookup'), call('another')]],
    ['another offered tool instead of the required one', [call('another')]],
  ])('rejects %s before executing any handler', async (_, output) => {
    const execute = vi.fn(async () => 'executed');
    const usage = vi.fn();
    const reply = await runTurn({
      maxSteps: 1,
      query: () => ({
        tools: [
          { name: 'lookup', terminal: true, execute },
          { name: 'another', terminal: true, execute },
        ],
      }),
      context: () => undefined,
      infer: async () => singleCallResult({ status: 'completed', usage: { total_tokens: 7 }, output }, 'lookup'),
      usage,
      answer: value => String(value),
      exhausted: () => 'clarify',
      unavailable: () => 'unavailable',
    });
    expect(reply).toBe('clarify');
    expect(execute).not.toHaveBeenCalled();
    expect(usage.mock.calls).toEqual([[7]]);
  });
});

it('reads reported costs and cached input from Responses usage', () => {
  const sample = singleCallResult({
    usage: {
      total_tokens: 5,
      input_tokens: 4,
      input_tokens_details: { cached_tokens: 3 },
      output_tokens: 1,
      cost: 0.75,
    },
  });
  expect(sample).toMatchObject({
    tokens: 5,
    inputTokens: 4,
    cachedInputTokens: 3,
    outputTokens: 1,
    cost: 0.75,
  });
});

it('keeps metering on a context error instead of treating it as invalid model output', () => {
  expect(
    singleCallResult({
      status: 'failed',
      error: { code: 'context_length_exceeded' },
      usage: { total_tokens: 12, cost: 0.03 },
    }),
  ).toMatchObject({ status: 'unavailable', reason: 'context_length_exceeded', tokens: 12, cost: 0.03 });
});
