import { z } from 'zod';
import { textPage } from '../context/page.js';

export const pageCursor = z.string().max(96).nullish().describe(
  'Start with null. Pass nextCursor unchanged with identical filters until null. On restart discard earlier excerpts.',
);

/** Call with a freshly authorized JSON result. A cursor identifies content, never access. */
export async function pageToolResult<T>(value: T, cursor?: string | null) {
  const source = JSON.stringify(value);
  if (source === undefined) throw new TypeError('Expected a JSON tool result');
  const bytes = new TextEncoder().encode(source);
  if (!cursor && bytes.length <= 8192) return value;

  // Keep no business data between calls. Reordered or changed results start a new sequence.
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const version = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  const [previous, raw, extra] = cursor?.split(':', 3) ?? [];
  const offset = Number(raw);
  const resume = previous === version && extra === undefined && String(offset) === raw &&
    Number.isSafeInteger(offset) && offset > 0 && offset < source.length &&
    source.codePointAt(offset - 1)! <= 0xffff;
  // Leave room for the digest and restart marker inside the 8 KiB envelope.
  const { text, nextOffset } = textPage(source, resume ? offset : 0, 8192 - 128);
  return {
    text,
    nextCursor: nextOffset === null ? null : version + ':' + nextOffset,
    restarted: !!cursor && !resume,
  };
}
