import { jsonBytes } from './outputs.js';

// Only the two provider renderers register projections. Never infer that a
// user-authored message is evidence from its text or its JSON shape.
const minimal = new WeakMap<object, () => object>();
const projections = new WeakMap<object, () => object | undefined>();
export function compressible<T extends object>(message: T, next: () => T | undefined, omit?: () => T) {
  projections.set(message, next);
  if (omit) minimal.set(message, omit);
  return message;
}

export function reduceEvidence(messages: unknown[], fits?: () => boolean, allowOmission = true) {
  let changed = false;
  for (const [index, row] of messages.entries()) {
    let current = row;
    while (current && typeof current === 'object') {
      const reduced = projections.get(current)?.();
      if (!reduced || jsonBytes(reduced) >= jsonBytes(current)) break;
      const omit = minimal.get(current);
      if (omit) minimal.set(reduced, omit);
      messages[index] = current = reduced;
      changed = true;
      if (fits?.()) return true;
    }
  }
  if (fits && allowOmission)
    for (const [index, row] of messages.entries()) {
      if (!row || typeof row !== 'object') continue;
      const fallback = minimal.get(row)?.();
      if (!fallback || jsonBytes(fallback) >= jsonBytes(row)) continue;
      messages[index] = fallback;
      changed = true;
      if (fits()) return true;
    }
  return changed;
}

// Preserve small scalar facts such as stock totals. Partial arrays and
// truncated strings are never presented as complete business records.
export function compactResult(value: unknown, omit = false) {
  const wire = JSON.stringify(value);
  if (!wire) return;
  const bytes = new TextEncoder().encode(wire).length;
  if (bytes < 192) return;
  value = JSON.parse(wire);
  const notice = { completed: true, outputOmitted: true, originalBytes: bytes };
  if (!omit && value && typeof value === 'object' && !Array.isArray(value)) {
    const scalars = Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, boolean | string | number] =>
          typeof entry[1] === 'boolean' ||
          typeof entry[1] === 'number' ||
          (typeof entry[1] === 'string' && entry[1].length <= 64),
      ),
    );
    const summary = { ...notice, retainedFields: scalars };
    if (Object.keys(scalars).length && jsonBytes(summary) < bytes / 2) return summary;
  }
  return notice;
}
