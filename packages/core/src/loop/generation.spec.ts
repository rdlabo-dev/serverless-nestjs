import { turnProgress } from './progress.js';
import { it, expect, vi } from 'vitest';
import { generationGate, restrictInference, turnLimits } from './generation.js';
import { providerFailure } from '../providers/failure.js';
import type { Inference } from './turn.js';

const transient = { status: 'unavailable', tokens: 1, reason: 'transient', retryAfterMs: 0 } as const;
const success = { status: 'answer', tokens: 2, answer: 'ok' } as const;
it('normalizes SDK error envelopes and Retry-After headers', () => {
  expect(providerFailure({ statusCode: 400, data: { error: { code: 'context_length_exceeded' } } })?.reason)
    .toBe('context_length_exceeded');
  expect(providerFailure({ status: 429, responseHeaders: { 'retry-after': '0.125' } })?.retryAfterMs).toBe(125);
});
it('spends the sole recovery on generation, not a later step', async () => {
  const infer = vi
    .fn<() => Promise<Inference>>()
    .mockResolvedValueOnce(transient)
    .mockResolvedValueOnce(success)
    .mockResolvedValue(transient);
  const gate = generationGate(6, () => true);
  expect(await gate.run(infer, () => false)).toEqual(success);
  expect(await gate.run(infer, () => false)).toEqual(transient);
  expect(infer).toHaveBeenCalledTimes(3);
  expect(gate.remaining).toBe(3);
});
it('does not schedule a timer for unsafe or out-of-range JS delays', async () => {
  for (const retryAfterMs of [NaN, Infinity, -1, 1001]) {
    const infer = vi.fn(async () => ({ ...transient, retryAfterMs }));
    await generationGate(3, () => true).run(infer, () => false);
    expect(infer).toHaveBeenCalledOnce();
  }
});
it('honors turn work limits and forbids provider tool replay', async () => {
  for (const [steps, safe] of [
    [1, true],
    [2, false],
  ] as const) {
    const infer = vi.fn(async () => transient);
    await generationGate(steps, () => true).run(infer, () => false, safe);
    expect(infer).toHaveBeenCalledOnce();
  }
});
it('cancels a bounded retry-after wait', async () => {
  const controller = new AbortController();
  const infer = vi.fn(async () => ({ ...transient, reason: 'rate_limit' as const, retryAfterMs: 1000 }));
  const turn = generationGate(3, () => true, controller.signal).run(infer, () => false);
  await Promise.resolve();
  controller.abort();
  await turn;
  expect(infer).toHaveBeenCalledOnce();
});

it('only admits one offered local call and preserves charges on rejection', () => {
  const read = { name: 'read', args: {} };
  for (const calls of [[read, read], [{ ...read, providerExecuted: true }], [{ ...read, name: 'write' }], []]) {
    expect(restrictInference({ status: 'calls', calls, tokens: 3 }, ['read'])).toEqual({
      status: 'calls',
      calls: [],
      ...(calls.length && { rejection: calls.length > 1 ? 'multiple_calls' : 'unavailable' }),
      tokens: 3,
    });
  }
  expect(restrictInference({ status: 'calls', calls: [read], tokens: 1 }, ['read'])).toMatchObject({ calls: [read] });
  expect(restrictInference(success, [])).toEqual({ status: 'calls', calls: [], tokens: 2 });
});
it('shares explicit generation caps', () => {
  for (const mode of ['managed', 'structured'] as const) {
    expect(turnLimits(mode, 2)).toEqual({ steps: 2, generations: 2 });
    expect(() => turnLimits(mode, 0)).toThrow(RangeError);
  }
});

it('never coerces an invalid provider reason into a replayable one', async () => {
  const infer = vi.fn(async () => ({ ...transient, reason: ['transient'] } as unknown as Inference));
  await generationGate(2, () => true).run(infer, () => false);
  expect(infer).toHaveBeenCalledOnce();
});

it('keeps the failed review reason when the JS generation budget is also exhausted', () => {
  const progress = turnProgress();
  progress.record('unavailable');
  expect(progress.canGenerate(0)).toBe(false);
  expect(progress.stopped).toBe('unavailable');
});

it('restricts candidates through selection, correction and a reply-only repair', () => {
  const progress = turnProgress();
  expect(progress.selection).toEqual({ all: true, reads: true, replies: true, required: undefined });
  progress.selectRead('stock');
  expect(progress.selection).toEqual({ all: false, reads: false, replies: false, required: 'stock' });
  progress.record('retry', { name: 'stock', args: {} }, true);
  expect(progress.selection).toEqual({ all: false, reads: true, replies: false, required: undefined });
  progress.observed({ name: 'count', args: {} });
  expect(progress.selection).toEqual({ all: false, reads: true, replies: true, required: undefined });
  progress.record('clarify');
  expect(progress.selection).toEqual({ all: false, reads: false, replies: true, required: undefined });
  progress.record('lookup');
  expect(progress.selection).toEqual({ all: false, reads: false, replies: false, required: undefined });
});
