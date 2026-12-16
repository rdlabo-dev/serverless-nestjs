import { expect, it } from 'vitest';
import { mergeLimits, validateLimits, type InvocationLimits } from './invocation.js';

it('snapshots only validated limits and takes each narrower ceiling, including zero', () => {
  const registration = validateLimits({ maxRetries: 2, maxSteps: 3, timeoutMs: 2000 });
  expect(mergeLimits(registration)).toBe(registration);
  const request = { maxRetries: 0, maxSteps: 6, maxTokens: 0, maxOutputTokens: 100, timeoutMs: 300 };
  const effective = mergeLimits(registration, request);
  expect(effective).toEqual({ ...request, maxSteps: 3 });
  expect(mergeLimits(validateLimits(request), registration)).toEqual(effective);
  request.timeoutMs = 3000;
  expect(effective?.timeoutMs).toBe(300);
  expect(Object.isFrozen(effective)).toBe(true);
  expect(mergeLimits()).toBeUndefined();
});

it('reads prototype settings without exposing the host object', () => {
  class Limits {
    get maxTokens() {
      return 0;
    }
  }
  expect(validateLimits(new Limits())).toEqual({ maxTokens: 0 });
});

it.each([
  null,
  [],
  '10',
  { maxSteps: 0 },
  { maxTokens: -1 },
  { maxTokens: NaN },
  { maxRetries: 0.5 },
  { maxOutputTokens: '1' },
  { maxOutputTokens: 0 },
  { timeoutMs: 0 },
  { timeoutMs: 2 ** 31 },
  { usedTokens: 2 },
])('rejects invalid invocation limits %j before merging', (value) => {
  expect(() => mergeLimits({ maxSteps: 2 }, value as InvocationLimits)).toThrow();
});
