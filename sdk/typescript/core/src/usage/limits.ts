import { background, resumeMemory, type Memory } from '../context/compaction.js';
import { checkLimitPlacement, stepLimit } from './invocation.js';
export const defaultMaxOutputTokens = 2400;

function validCap(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

export function checkBudget(value: unknown) {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
    throw new TypeError('Use budget: { limitTokens } for tokens or contextBytes for history size');
  if (!value) return;
  checkLimitPlacement(value, 'budget');
  if (!('reserve' in value)) return;
  if (typeof value.reserve !== 'function') throw new TypeError('Expected budget.reserve to be a function');
  const fixed = 'maxTurnTokens' in value;
  const estimated = 'maxOutputTokens' in value;
  if (fixed === estimated) throw new TypeError('Choose either maxTurnTokens or maxOutputTokens');
  if (fixed && !validCap(value.maxTurnTokens)) throw new TypeError('Expected a nonnegative maxTurnTokens');
  if (estimated && !validCap(value.maxOutputTokens, 1)) throw new TypeError('Expected a positive maxOutputTokens');
}

// A provisional concurrency allowance, never the charge. Use the same step
// policy as the turn, with room for generation and review per step.
export function estimateTokens(
  first: unknown,
  options: { maxOutputTokens: number; memory?: Memory; maxSteps?: number },
) {
  const { maxOutputTokens, memory } = options;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new RangeError('Invalid output limit');
  const steps = stepLimit(options.maxSteps);
  if (!steps) return 0;
  const bytes = new TextEncoder().encode(JSON.stringify([first, background(resumeMemory(memory))])).byteLength;
  const allowance = 2 * steps * (bytes + 1024 + maxOutputTokens);
  return allowance + (memory?.batch ? 16384 : 0);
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
