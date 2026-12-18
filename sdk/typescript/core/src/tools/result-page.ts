import type { ModelSchema } from '../schema.js';
import { policy } from '../wasm.js';

const encoder = new TextEncoder();

export const cursorDescription =
  'Start with null. Pass nextCursor unchanged with identical filters until null. On restart discard earlier excerpts.';
export const cursorLimit = 96;
const shape = () => ({ type: ['string', 'null'], maxLength: cursorLimit, description: cursorDescription });
export const pageCursor: ModelSchema & { optional: true } = {
  optional: true,
  '~standard': {
    vendor: 'agent-inside',
    version: 1,
    jsonSchema: { input: shape, output: shape },
    validate(value) {
      return value === undefined || value === null || (typeof value === 'string' && value.length <= cursorLimit)
        ? { value }
        : { issues: [{ message: 'Invalid cursor' }] };
    },
  },
};

/** Call with a freshly authorized JSON result. A cursor identifies content, never access. */
export async function pageToolResult<T>(value: T, cursor?: string | null) {
  const source = JSON.stringify(value);
  if (source === undefined) throw new TypeError('Expected a JSON tool result');
  const bytes = encoder.encode(source);
  if (!cursor && bytes.length <= 8192) return value;

  // Keep no business data between calls. Reordered or changed results start a new sequence.
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const version = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const parsed = cursor ? policy(version + '\n' + cursor).page_cursor(source.length) : NaN;
  const resume = !Number.isNaN(parsed) && source.codePointAt(parsed - 1)! <= 0xffff;
  const start = resume ? parsed : 0;
  // Leave room for the digest and restart marker inside the 8 KiB envelope.
  const pageLimit = 8192 - 128;
  const remaining = policy().page_budget(pageLimit, source.length);
  const limit = Math.min(source.length, start + pageLimit);
  const windowEnd = limit < source.length && source.codePointAt(limit - 1)! > 0xffff ? limit + 1 : limit;
  const end = start + policy(source.slice(start, windowEnd)).page_slice(remaining);
  return {
    text: source.slice(start, end),
    nextCursor: end === source.length ? null : version + ':' + end,
    restarted: !!cursor && !resume,
  };
}
