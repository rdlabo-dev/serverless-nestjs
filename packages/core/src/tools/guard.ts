import { z } from 'zod';
import { bindSchema } from './calendar-schema.js';
import type { CalendarOptions } from './calendar.js';
import { calendarInputs, parseArguments, fieldNames, objectShape, type ToolInput } from './input.js';
import { validateInput } from '../validate.js';

export type ReadGuard<C, Fields extends z.ZodRawShape, R = string> = {
  fields: Fields;
  check(fields: z.output<z.ZodObject<Fields>>, context: C): R | undefined | Promise<R | undefined>;
};

// Object-wide predicates and catchalls must never consume adapter fields.
export function extendInput(schema: ToolInput, fields: z.ZodRawShape, alternative: string) {
  if (!(schema instanceof z.ZodObject)) return extendStandard(schema, fields);
  const { checks, catchall } = schema.def;
  if (checks?.length || (catchall && !(catchall instanceof z.ZodNever)))
    throw new TypeError('Use ' + alternative + ' for object-wide checks or open schemas');
  const extended = schema.safeExtend(fields);
  return schema.meta()?.relative === false ? extended.meta({ relative: false }) : extended;
}

// One schema and field split for portable operations and host-bound SDK reads.
export function bindGuard<C, Fields extends z.ZodRawShape, R>(
  name: string,
  schema: ToolInput,
  guard: ReadGuard<C, Fields, R>,
) {
  const keys = Object.keys(guard.fields);
  if (keys.some(key => fieldNames(schema).includes(key))) throw new TypeError('Duplicate scoped input: ' + name);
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

// Adapter fields never enter an application's validator, even for strict schemas.
function extendStandard(schema: ToolInput, fields: z.ZodRawShape, calendar?: CalendarOptions): ToolInput {
  const base = objectShape(schema);
  const extra = bindSchema(z.object(fields), calendar);
  const keys = Object.keys(fields);
  const input = objectShape(extra);
  const shape = {
    ...base,
    properties: { ...base.properties, ...input.properties },
    required: [...(base.required ?? []), ...(input.required ?? [])],
  };
  const extended: ToolInput = {
    '~standard': {
      vendor: 'agent-inside',
      version: 1,
      jsonSchema: {
        input: () => shape,
        output: () => { throw new TypeError('Adapter fields describe input only'); },
      },
      async validate(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return { issues: [{ message: 'Expected object' }] };
        const args: Record<string, unknown> = { ...value };
        const extension: Record<string, unknown> = {};
        for (const key of keys) {
          if (Object.hasOwn(args, key)) extension[key] = args[key];
          delete args[key];
        }
        const checked = await validateInput(extra, extension);
        if (checked.issues) return { issues: checked.issues };
        const parsed = await parseArguments(schema, args, calendar);
        if (!parsed.success) return { issues: parsed.issues };
        if (keys.some(key => Object.hasOwn(parsed.data, key)))
          throw new TypeError('Adapter field conflicts with transformed input');
        return { value: { ...parsed.data, ...checked.value as object } };
      },
    },
  };
  calendarInputs.set(extended, next => extendStandard(schema, fields, next));
  return extended;
}
