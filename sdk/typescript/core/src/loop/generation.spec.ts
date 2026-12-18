import { runtime } from '../wasm.js';
import { turnProgress } from './progress.js';
import { it, expect, vi } from 'vitest';
import { generationGate } from './generation.js';
import { providerFailure } from '../providers/failure.js';
import type { Inference } from '../types/provider.js';

const transient = { status: 'unavailable', tokens: 1, reason: 'transient', retryAfterMs: 0 } as const;
it('normalizes SDK error envelopes and Retry-After headers', () => {
  expect(providerFailure({ statusCode: 400, data: { error: { code: 'context_length_exceeded' } } })?.reason).toBe(
    'context_length_exceeded',
  );
  expect(providerFailure({ status: 429, responseHeaders: { 'retry-after': '0.125' } })?.retryAfterMs).toBe(125);
});
it('does not schedule a timer for unsafe or out-of-range JS delays', async () => {
  for (const retryAfterMs of [NaN, Infinity]) {
    const infer = vi.fn(async () => ({ ...transient, retryAfterMs }));
    await generationGate(runtime().core, 3, () => true).run(infer, () => false);
    expect(infer).toHaveBeenCalledOnce();
  }
});
it('cancels a bounded retry-after wait', async () => {
  const controller = new AbortController();
  const infer = vi.fn(async () => ({ ...transient, reason: 'rate_limit' as const, retryAfterMs: 1000 }));
  const turn = generationGate(runtime().core, 3, () => true, controller.signal).run(infer, () => false);
  await Promise.resolve();
  controller.abort();
  await turn;
  expect(infer).toHaveBeenCalledOnce();
});

it('never coerces an invalid provider reason into a replayable one', async () => {
  const infer = vi.fn(async () => ({ ...transient, reason: ['transient'] }) as unknown as Inference);
  await generationGate(runtime().core, 2, () => true).run(infer, () => false);
  expect(infer).toHaveBeenCalledOnce();
});

it('shares one retry when concurrent host requests wake from the same delay', async () => {
  const gate = generationGate(runtime().core, 8, () => true);
  const infer = vi.fn(async () => ({ ...transient, retryAfterMs: 5 }));
  await Promise.all([gate.run(infer, () => false), gate.run(infer, () => false)]);
  await gate.run(infer, () => false);
  expect(infer).toHaveBeenCalledTimes(4);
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
