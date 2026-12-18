import policy from '../loop/policy.js';

export function stepLimit(configured?: number, requested?: number) {
  for (const value of [configured, requested]) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > policy.maxSteps))
      throw new RangeError('Invalid invocation limit: maxSteps');
  }
  return configured === undefined ? (requested ?? policy.defaultSteps) : Math.min(configured, requested ?? configured);
}

/** Ceilings for a single run. An in-flight call can cross the admission threshold. */
export interface InvocationLimits {
  /** Maximum independent lookups per model step. Defaults to one. */
  readonly maxParallelReads?: number;
  readonly maxSteps?: number;
  readonly maxToolOutputBytes?: number;
  readonly maxRetries?: number;
  readonly maxTokens?: number;
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
}

const minima = {
  maxParallelReads: 1,
  maxSteps: 0,
  maxToolOutputBytes: 128,
  maxRetries: 0,
  maxTokens: 0,
  maxOutputTokens: 1,
  timeoutMs: 1,
} as const;
const keys = Object.keys(minima) as (keyof InvocationLimits)[];

// A misplaced ceiling must never silently allow a billable call.
type NoInvocationLimits = { [K in keyof InvocationLimits]?: never };
export type NoTopLevelLimits = NoInvocationLimits & { maxTurnTokens?: never };
export type NoBudgetLimits = NoInvocationLimits & { limits?: never };
// Reservation adapters also use maxOutputTokens to size their grants.
export type ReservationLimits = Omit<NoBudgetLimits, 'maxOutputTokens'>;
export function checkLimitPlacement(options: object, location: 'budget' | 'reservation' | 'options' = 'options') {
  for (const key of keys) {
    if (key === 'maxOutputTokens' && (location === 'reservation' || (location === 'budget' && 'reserve' in options)))
      continue;
    if (key in options) throw new TypeError('Use limits.' + key);
  }
  if (location !== 'options') {
    if ('limits' in options) throw new TypeError('Supply limits alongside budget');
  } else if ('maxTurnTokens' in options) throw new TypeError('Use limits.maxTokens');
}

export type NoRunLimits = NoTopLevelLimits & { limits?: never };
export type PlanLimits = Omit<NoBudgetLimits, 'maxSteps' | 'maxToolOutputBytes'>;
export function checkPlanLimits(plan: object, structured = false) {
  if ('limits' in plan) throw new TypeError('Invocation limits require createAgent');
  for (const key of keys) {
    if (key === 'maxToolOutputBytes' || (structured && key === 'maxSteps')) continue;
    if (key in plan) throw new TypeError('Unsupported limit: ' + key);
  }
  if (!structured && 'maxTurnTokens' in plan) throw new TypeError('Unsupported limit: maxTurnTokens');
}

export function validateLimits(limits?: InvocationLimits): InvocationLimits | undefined {
  if (limits === undefined) return;
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new TypeError('Expected a limits object');
  for (const key of Object.keys(limits)) {
    if (!Object.hasOwn(minima, key)) throw new TypeError('Unknown invocation limit: ' + key);
  }
  const snapshot: Partial<Record<keyof InvocationLimits, number>> = {};
  for (const key of keys) {
    const value = limits[key];
    if (value === undefined) continue;
    if (key === 'maxSteps') stepLimit(value);
    else if (!Number.isSafeInteger(value) || value < minima[key] || (key === 'timeoutMs' && value > 2_147_483_647))
      throw new RangeError('Invalid invocation limit: ' + key);
    snapshot[key] = value;
  }
  return Object.freeze(snapshot);
}

/** The base is already validated and frozen. Overrides can only narrow it. */
export function mergeLimits(base?: InvocationLimits, overrides?: InvocationLimits): InvocationLimits | undefined {
  const request = validateLimits(overrides);
  if (!base || !request) return base ?? request;
  const limits = { ...base };
  for (const key of keys) {
    const value = request[key];
    if (value !== undefined) limits[key] = Math.min(base[key] ?? value, value);
  }
  return Object.freeze(limits);
}
