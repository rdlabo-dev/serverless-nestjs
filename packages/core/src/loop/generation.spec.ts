import { it, expect, vi } from 'vitest';
import { turnProgress } from './progress.js';
import { generationGate, restrictInference, turnLimits } from './generation.js';
import { providerFailure } from '../providers/failure.js';
import type { Inference } from './turn.js';

const transient = { status: 'unavailable', tokens: 1, reason: 'transient', retryAfterMs: 0 } as const;
const success = { status: 'answer', tokens: 2, answer: 'ok' } as const;
it.each([
  [{ status: 401, code: 'server_error' }, 'authentication'],
  [{ statusCode: 403 }, 'authentication'],
  [{ statusCode: 400, data: { error: { code: 'context_length_exceeded' } } }, 'context_length_exceeded'],
  [{ status: 422 }, 'invalid_request'],
  [{ status: 429 }, 'rate_limit'],
  [{ status: 503 }, 'transient'],
  [{ code: 'ECONNRESET' }, 'transient'],
  [{ message: 'server_error context_length_exceeded 503' }, undefined],
] as const)('classifies %j by structured signals only', (error, reason) => {
  expect(providerFailure(error)?.reason).toBe(reason);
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
it.each([
  { reason: 'authentication' },
  { reason: 'invalid_request' },
  { reason: 'context_length_exceeded' },
  { reason: 'rate_limit', retryAfterMs: undefined },
  { reason: 'rate_limit', retryAfterMs: 1001 },
  { reason: 'transient', retryAfterMs: -1 },
  { reason: 'transient', retryAfterMs: NaN },
  { reason: 'rate_limit', retryAfterMs: Infinity },
] as const)('stops when recovery is unsafe or ineffective (%j)', async (failure) => {
  const infer = vi.fn(async () => ({ ...transient, ...failure }));
  await generationGate(3, () => true).run(infer, () => false);
  expect(infer).toHaveBeenCalledOnce();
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
it('shares explicit generation caps without masking why a turn stopped', () => {
  for (const mode of ['managed', 'structured'] as const) {
    expect(turnLimits(mode, 2)).toEqual({ steps: 2, generations: 2 });
    expect(() => turnLimits(mode, 0)).toThrow(RangeError);
  }
  const progress = turnProgress();
  progress.record('unavailable');
  expect(progress.canGenerate(0)).toBe(false);
  expect(progress.stopped).toBe('unavailable');
  const repair = turnProgress();
  repair.record('lookup');
  expect(repair.canGenerate(2, false)).toBe(false);
  expect(repair.stopped).toBe('exhausted');
});

it('bounds repairs by the rejected call, read permissions or a reply', () => {
  const progress = turnProgress();
  const reads = () => ['stock'];
  progress.record('arguments', { name: 'reserve', args: {} });
  expect(progress.repairScope(reads)).toEqual({ required: 'reserve' });
  progress.record('lookup');
  expect(progress.repairScope(reads)).toEqual({ tools: ['stock'] });
  progress.record('clarify');
  expect(progress.repairScope(reads)).toEqual({ tools: [] });
  expect(progress.repairScope(reads, 'ask')).toEqual({ required: 'ask' });
  progress.record('accept');
  expect(progress.repairScope(reads)).toBeUndefined();
});
