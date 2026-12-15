import { publicJson, type JsonBody } from '../transport/projection.js';

export const immediate = Symbol('immediate reply');
export type ImmediateReply<R extends object> = { readonly [immediate]: R };

/** Return public reply data from prepare without invoking the model or reserving a budget. */
export function immediateReply<R extends object>(data: R & JsonBody<R>): ImmediateReply<R> {
  if (!data || typeof data !== 'object') throw new TypeError('Expected JSON reply data');
  // Copy only plain public data before returning control to the host.
  return { [immediate]: JSON.parse(publicJson(data)) };
}
