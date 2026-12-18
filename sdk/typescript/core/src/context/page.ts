import { jsonBytes, validateOutputLimit } from './outputs.js';

/** Page a stable text source by UTF-16 offset. The budget includes JSON escaping and the cursor. */
export function textPage(source: string, offset = 0, maxBytes = 8192) {
  validateOutputLimit(maxBytes);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > source.length ||
    (offset > 0 && source.codePointAt(offset - 1)! > 0xffff)
  )
    throw new RangeError('Invalid text offset');

  // Reserve room for the widest possible cursor. Only examine the requested slice.
  let remaining = maxBytes - jsonBytes({ text: '', nextOffset: source.length < 1000 ? null : source.length });
  let end = offset;
  for (const char of source.slice(offset, offset + maxBytes)) {
    remaining -= jsonBytes(char) - 2;
    if (remaining < 0) break;
    end += char.length;
  }
  return { text: source.slice(offset, end), nextOffset: end === source.length ? null : end };
}
