// Budget only the model-facing data. Keep complete records for storage and
// never make a partial list look like a complete result.
const encoder = new TextEncoder();

export function validateOutputLimit(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 128)
    throw new RangeError('maxToolOutputBytes must be an integer of at least 128');
  return bytes;
}

export function jsonBytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).length;
}

// Keep model feedback and durable evidence consistent without mutating tool
// results. Leave missing array elements and non-finite numbers for validation.
export function wireValue(value: unknown): unknown {
  if (value instanceof Date && value.toJSON === Date.prototype.toJSON) return Date.prototype.toISOString.call(value);
  // Copying enumerable keys would silently bypass a custom redaction.
  if (value && typeof value === 'object' && 'toJSON' in value && typeof value.toJSON === 'function')
    throw new TypeError('Project custom toJSON results into plain JSON before returning them');
  if (Array.isArray(value)) return value.map(wireValue);
  if (!value || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, wireValue(item)]),
  );
}
