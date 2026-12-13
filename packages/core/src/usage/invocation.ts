/** Ceilings for a single run. An in-flight call can cross the admission threshold. */
export interface InvocationLimits {
  /** Maximum independent lookups per model step. Defaults to one. */
  readonly maxParallelReads?: number;
  readonly maxSteps?: number;
  readonly maxRetries?: number;
  readonly maxTokens?: number;
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
}

const minima = {
  maxParallelReads: 1,
  maxSteps: 1,
  maxRetries: 0,
  maxTokens: 0,
  maxOutputTokens: 1,
  timeoutMs: 1,
} as const;
const keys = Object.keys(minima) as (keyof InvocationLimits)[];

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
    if (!Number.isSafeInteger(value) || value < minima[key] || (key === 'timeoutMs' && value > 2_147_483_647))
      throw new RangeError('Invalid invocation limit: ' + key);
    snapshot[key] = value;
  }
  return Object.freeze(snapshot);
}

/** Apply the tighter ceiling independently for each resource. */
export function mergeLimits(a?: InvocationLimits, b?: InvocationLimits): InvocationLimits | undefined {
  const base = validateLimits(a);
  const request = validateLimits(b);
  if (!base || !request) return base ?? request;
  const limits = { ...base };
  for (const key of keys) {
    const value = request[key];
    if (value !== undefined) limits[key] = Math.min(base[key] ?? value, value);
  }
  return Object.freeze(limits);
}
