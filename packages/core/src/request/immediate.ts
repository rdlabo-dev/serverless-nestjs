import type { JsonBody } from '../transport/projection.js';
import { encode } from '../json.js';

export const immediate = Symbol('immediate reply');
export type ImmediateReply<R extends object> = { readonly [immediate]: R };

/** Return public reply data from prepare without invoking the model or reserving a budget. */
export function immediateReply<R extends object>(data: R & JsonBody<R>): ImmediateReply<R> {
  if (!data || typeof data !== 'object') throw new TypeError('Expected JSON reply data');
  // Copy only plain public data before returning control to the host.
  try {
    return { [immediate]: JSON.parse(encode(data, 'projection')) };
  } catch (error) {
    observeRejectedValues(data);
    throw error;
  }
}

// An invalid sibling may stop encoding before a rejected promise is visited.
// Walk data properties only, and only on failure. Never invoke user getters.
function observeRejectedValues(root: object) {
  const seen = new Set<object>();
  const pending = [root];
  while (pending.length) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    if (value instanceof Promise) {
      void Promise.prototype.then.call(value, undefined, () => {});
      continue;
    }
    for (const key of Reflect.ownKeys(value)) {
      const child = Object.getOwnPropertyDescriptor(value, key)?.value;
      if (child && typeof child === 'object') pending.push(child);
    }
  }
}
