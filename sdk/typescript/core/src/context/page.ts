import { validateOutputLimit } from './outputs.js';

function jsonCharBytes(cp: number) {
  if (cp === 0x22 || cp === 0x5c || cp === 0x08 || cp === 0x0c || cp === 0x0a || cp === 0x0d || cp === 0x09) return 2;
  if (cp < 0x20 || (cp >= 0xd800 && cp <= 0xdfff)) return 6;
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  return cp <= 0xffff ? 3 : 4;
}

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

  // Reserve room for the widest possible cursor: `{"text":"","nextOffset":<null|len>}`.
  const cursorBytes = source.length < 1000 ? 4 : Math.floor(Math.log10(source.length)) + 1;
  let remaining = maxBytes - (25 + cursorBytes);
  let end = offset;
  const limit = Math.min(source.length, offset + maxBytes);
  while (end < limit) {
    const cp = source.codePointAt(end)!;
    const width = jsonCharBytes(cp);
    if (width > remaining) break;
    remaining -= width;
    end += cp > 0xffff ? 2 : 1;
  }
  return { text: source.slice(offset, end), nextOffset: end === source.length ? null : end };
}
