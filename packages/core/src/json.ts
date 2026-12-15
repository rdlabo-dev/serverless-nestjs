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

// Storage must round-trip exactly. Model projections can normalize negative zero.
export function encode(value: unknown, purpose: 'storage' | 'projection' = 'storage'): string {
  return JSON.stringify(value, function (key, part) {
    const original = this[key];
    if (
      (typeof part === 'number' && (!Number.isFinite(part) || (purpose === 'storage' && Object.is(part, -0)))) ||
      !['string', 'boolean', 'number', 'object'].includes(typeof part) ||
      original !== part ||
      (part !== null &&
        typeof part === 'object' &&
        !Array.isArray(part) &&
        Object.getPrototypeOf(part) !== Object.prototype &&
        Object.getPrototypeOf(part) !== null)
    )
      throw new TypeError('A resumable command requires plain JSON arguments');
    if (part && typeof part === 'object') {
      const keys = Object.keys(part);
      const array = Array.isArray(part);
      if (Reflect.ownKeys(part).length !== keys.length + Number(array) ||
          (array && (Object.getPrototypeOf(part) !== Array.prototype || keys.length !== part.length || keys.some((k, i) => k !== String(i)))) ||
          keys.some(k => !Object.hasOwn(Object.getOwnPropertyDescriptor(part, k)!, 'value')))
        throw new TypeError('Expected plain JSON arguments');
    }
    return part;
  });
}
