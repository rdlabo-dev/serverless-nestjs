export function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function asObject(value: unknown): Record<string, unknown> {
  return isNonArrayObject(value) ? value : {};
}

export function canonicalJson(input: unknown) {
  return JSON.stringify(input, (_, value) =>
    isNonArrayObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, value[key]]),
        )
      : value,
  );
}

// Storage accepts only plain records, even when a provider accepts class instances.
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
export function encode(value: unknown, purpose: 'storage' | 'projection' | 'response' = 'storage'): string {
  // JSON.stringify consults toJSON before its replacer. Only serialize copies
  // assembled from data descriptors, never the application's objects.
  const path = new Set<object>();
  function copy(part: unknown): unknown {
    if (part === null || typeof part === 'string' || typeof part === 'boolean') return part;
    if (typeof part === 'number' && Number.isFinite(part) && (purpose !== 'storage' || !Object.is(part, -0)))
      return part;
    if (typeof part !== 'object' || path.has(part)) throw new TypeError('Expected plain JSON arguments');
    const array = Array.isArray(part);
    if (array ? Object.getPrototypeOf(part) !== Array.prototype : !record(part))
      throw new TypeError('Expected plain JSON arguments');
    path.add(part);
    const properties = Object.getOwnPropertyDescriptors(part);
    const keys = Reflect.ownKeys(properties);
    const entries: [string, unknown][] = [];
    for (const key of keys) {
      if (array && key === 'length') continue;
      const descriptor = typeof key === 'string' && properties[key];
      if (
        typeof key !== 'string' ||
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        (array && key !== String(entries.length))
      )
        throw new TypeError('Expected plain JSON arguments');
      // Optional object fields have no wire value. Array positions must survive.
      if (purpose === 'response' && !array && descriptor.value === undefined) continue;
      entries.push([key, copy(descriptor.value)]);
    }
    path.delete(part);
    if (!array) return Object.fromEntries(entries);
    if (entries.length !== properties.length?.value) throw new TypeError('Expected plain JSON arguments');
    return entries.map(([, item]) => item);
  }
  return JSON.stringify(copy(value));
}
