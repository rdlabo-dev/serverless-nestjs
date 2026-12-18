import type { Runtime } from '../loop/abi.js';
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

// Generation can shrink evidence during fitting or recovery. Restore only
// these slots for review, keeping the same history window and output cap.
export function preserveEvidence(messages: unknown[]) {
  const originals: [number, object][] = [];
  for (const [index, row] of messages.entries()) {
    if (row && typeof row === 'object' && projections.has(row)) originals.push([index, row]);
  }
  return () => {
    for (const [index, row] of originals) messages[index] = row;
  };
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
export function compactResult(value: unknown, omit: boolean, core: Runtime) {
  const wire = JSON.stringify(value);
  if (!wire) return;
  const bytes = new TextEncoder().encode(wire).length;
  if (!core.compact_output(bytes)) return;
  value = JSON.parse(wire);
  const notice = { completed: true, outputOmitted: true, originalBytes: bytes };
  if (!omit && value && typeof value === 'object' && !Array.isArray(value)) {
    const scalars = Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, boolean | string | number] =>
          !!core.retain_field(
            typeof entry[1] === 'boolean',
            typeof entry[1] === 'number',
            typeof entry[1] === 'string',
            typeof entry[1] === 'string' ? entry[1].length : 0,
          ),
      ),
    );
    const summary = { ...notice, retainedFields: scalars };
    if (core.keep_summary(bytes, jsonBytes(summary), Object.keys(scalars).length)) return summary;
  }
  return notice;
}
