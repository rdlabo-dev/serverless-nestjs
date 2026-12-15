import { checkLimitPlacement } from './invocation.js';
export const defaultMaxOutputTokens = 2400;

function validCap(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

export function checkBudget(value: unknown, mode: 'turn' | 'response' = 'response') {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
    throw new TypeError('Use budget: { limitTokens } for tokens or contextBytes for history size');
  if (!value) return;
  checkLimitPlacement(value, 'budget');
  if (!('reserve' in value)) return;
  if (typeof value.reserve !== 'function') throw new TypeError('Expected budget.reserve to be a function');
  if (mode === 'turn') {
    if (!('maxTurnTokens' in value) || !validCap(value.maxTurnTokens))
      throw new TypeError('Turn reservations require a nonnegative maxTurnTokens');
  } else if (!('maxOutputTokens' in value) || !validCap(value.maxOutputTokens, 1))
    throw new TypeError('Response reservations require a positive maxOutputTokens');
}

export class InvalidAdmission extends TypeError {}
export class UnsupportedMedia extends InvalidAdmission {}

export function checkAdmission<T extends object>(admission: T): T {
  if (
    !admission ||
    typeof admission !== 'object' ||
    !('reply' in admission || ('settle' in admission && typeof admission.settle === 'function'))
  )
    throw new InvalidAdmission('Expected budget.reserve to return a reply or a grant with settle');
  return admission;
}

// Both the caller and the account may cap a turn, including a zero allowance.
export function turnTokenLimit(...caps: (number | undefined)[]) {
  let limit: number | undefined;
  for (const cap of caps) {
    if (cap !== undefined && !validCap(cap)) throw new RangeError('Expected a nonnegative maxTurnTokens');
    if (cap !== undefined) limit = Math.min(limit ?? Infinity, cap);
  }
  return limit;
}
