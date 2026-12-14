import { z } from 'zod';

export type ReadGuard<C, Fields extends z.ZodRawShape, R = string> = {
  fields: Fields;
  check(fields: z.output<z.ZodObject<Fields>>, context: C): R | undefined | Promise<R | undefined>;
};

// Object-wide predicates and catchalls must never consume adapter fields.
export function extendInput(schema: z.ZodObject, fields: z.ZodRawShape, alternative: string) {
  const { checks, catchall } = schema.def;
  if (checks?.length || (catchall && !(catchall instanceof z.ZodNever)))
    throw new TypeError('Use ' + alternative + ' for object-wide checks or open schemas');
  const extended = schema.safeExtend(fields);
  return schema.meta()?.relative === false ? extended.meta({ relative: false }) : extended;
}

// One schema and field split for portable operations and host-bound SDK reads.
export function bindGuard<C, Fields extends z.ZodRawShape, R>(
  name: string,
  schema: z.ZodObject,
  guard: ReadGuard<C, Fields, R>,
) {
  const keys = Object.keys(guard.fields);
  if (keys.length && (!('safeExtend' in schema) || !('shape' in schema)))
    throw new TypeError('Shared fields require a Zod object');
  if (keys.some((key) => Object.hasOwn(schema.shape, key))) throw new TypeError('Duplicate scoped input: ' + name);
  return {
    schema: keys.length ? extendInput(schema, guard.fields, 'explicit guard fields') : schema,
    async prepare(
      args: Record<string, unknown>,
      context: C,
      signal?: AbortSignal,
    ): Promise<{ input: Record<string, unknown> } | { blocked: R }> {
      signal?.throwIfAborted();
      const input = keys.length ? { ...args } : args;
      const shared = Object.fromEntries(keys.map((key) => [key, input[key]]));
      for (const key of keys) delete input[key];
      const blocked = await guard.check(shared as z.output<z.ZodObject<Fields>>, context);
      signal?.throwIfAborted();
      return blocked === undefined ? { input } : { blocked };
    },
  };
}
