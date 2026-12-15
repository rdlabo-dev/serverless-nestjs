export type JsonBody<B> = B extends PromiseLike<unknown> | Function ? never
  : B extends object ? { [K in keyof B]: JsonBody<B[K]> }
  : B extends string | number | boolean | null ? B : never;

// Validate during serialization so a Promise cannot become {} or a non-finite
// number become null. Observe every rejected Promise, including nested ones.
export function projectedResponse(body: unknown, headers: Record<string, string>) {
  let valid = true;
  const json = JSON.stringify(body, (_, value: unknown) => {
    if (value && typeof value === 'object') {
      if ('then' in value && typeof value.then === 'function') {
        void Promise.resolve(value).catch(() => {});
        valid = false;
        return null;
      }
      const prototype = Object.getPrototypeOf(value);
      if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) valid = false;
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) valid = false;
    } else if (value !== null && typeof value !== 'string' && typeof value !== 'boolean') {
      valid = false;
    }
    return value;
  });
  if (!valid) throw new TypeError('serialize must return JSON synchronously');
  return new Response(json, { headers: { ...headers, 'Content-Type': 'application/json' } });
}
