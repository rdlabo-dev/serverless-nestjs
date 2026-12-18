import { runtime } from '../wasm.js';
import { runTurn } from '../loop/turn.js';
import { describe, expect, it, vi } from 'vitest';
import { responsesTransport } from './responses.js';

const query = { model: 'test', input: [], tools: [] };

describe('required tool execution', () => {
  const call = (name: string) => ({ type: 'function_call', name, arguments: '{}' });
  it.each([
    ['text without a tool', [{ type: 'message', content: [] }]],
    ['multiple tools', [call('lookup'), call('another')]],
    ['another offered tool instead of the required one', [call('another')]],
  ])('rejects %s before executing any handler', async (_, output) => {
    const execute = vi.fn(async () => 'executed');
    const review = vi.fn(async () => true);
    const reply = await runTurn({
      runtime: runtime(),
      review,
      maxSteps: 1,
      query: () => ({
        tools: [
          { name: 'lookup', terminal: true, execute },
          { name: 'another', terminal: true, execute },
        ],
      }),
      context: () => undefined,
      async infer() {
        const result = await responsesTransport(async () => ({
          status: 'completed',
          usage: { total_tokens: 7 },
          output,
        }))({
          ...query,
          required: 'lookup',
        });
        expect(result.tokens).toBe(7);
        return result;
      },
      answer: value => String(value),
      aborted: () => 'stopped',
      exhausted: () => 'clarify',
      unavailable: () => 'unavailable',
    });
    expect(reply).toBe('clarify');
    expect(execute).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
  });
});

it('reads reported costs and cached input from Responses usage', async () => {
  const sample = await responsesTransport(async () => ({
    usage: {
      total_tokens: 5,
      input_tokens: 4,
      input_tokens_details: { cached_tokens: 3 },
      output_tokens: 1,
      cost: 0.75,
    },
  }))(query);
  expect(sample).toMatchObject({
    tokens: 5,
    inputTokens: 4,
    cachedInputTokens: 3,
    outputTokens: 1,
    cost: 0.75,
  });
});

it('keeps metering on a context error instead of treating it as invalid model output', async () => {
  expect(
    await responsesTransport(async () => ({
      status: 'failed',
      error: { code: 'context_length_exceeded' },
      usage: { total_tokens: 12, cost: 0.03 },
    }))(query),
  ).toMatchObject({ status: 'unavailable', reason: 'context_length_exceeded', tokens: 12, cost: 0.03 });
});
