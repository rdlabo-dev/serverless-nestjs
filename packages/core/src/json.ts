export function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

export function isJson(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (const element of value) if (!isJson(element)) return false;
    return true;
  }
  return record(value) && Object.values(value).every(isJson);
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return record(value) && isJson(value);
}
