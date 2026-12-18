import { encode } from '../utils/json.js';

export type JsonBody<B> = B extends PromiseLike<unknown> | CallableFunction | NewableFunction
  ? never
  : B extends readonly unknown[]
    ? { [K in keyof B]: JsonBody<B[K]> }
    : B extends object
      ? { [K in keyof B]: JsonBody<B[K]> | Extract<B[K], undefined> }
      : B extends string | number | boolean | null
        ? B
        : never;

export function publicJson(body: unknown) {
  try {
    return encode(body, 'response');
  } catch (cause) {
    if (body && typeof body === 'object') observeRejectedValues(body);
    throw new TypeError('serialize must return JSON synchronously', { cause });
  }
}

export function projectedResponse(body: { data: unknown; meta: unknown }, headers: Record<string, string>) {
  if (body.data === undefined) throw new TypeError('serialize must return JSON synchronously');
  return new Response(publicJson(body), { headers: { ...headers, 'Content-Type': 'application/json' } });
}

// An invalid sibling may stop encoding before a rejected promise is visited.
// Walk data properties only, and only on failure. Never invoke user getters.
function observeRejectedValues(root: object) {
  const seen = new Set<object>();
  const pending = [root];
  while (pending.length) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    try {
      void Promise.prototype.then.call(value, undefined, () => {});
      continue;
    } catch {
      // The native brand check works across realms without reading .then.
    }
    for (const key of Reflect.ownKeys(value)) {
      const child = Object.getOwnPropertyDescriptor(value, key)?.value;
      if (child && typeof child === 'object') pending.push(child);
    }
  }
}
