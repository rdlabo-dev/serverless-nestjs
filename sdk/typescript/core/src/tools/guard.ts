import type { z } from 'zod';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { inputShape, type ModelSchema } from '../schema.js';
import { bindSchema } from './calendar-schema.js';
import type { CalendarOptions } from './calendar.js';
import { calendarInputs, parseArguments, fieldNames, objectShape, type ToolInput } from './input.js';
import { validateInput } from '../utils/validate.js';

export type GuardFields = Readonly<Record<string, ModelSchema>>;
export type GuardValues<F extends GuardFields> = {
  -readonly [K in keyof F]: StandardSchemaV1.InferOutput<F[K]>;
};
export type ReadGuard<C, Fields extends GuardFields, R = string> = {
  fields: Fields;
  check(fields: GuardValues<Fields>, context: C): R | undefined | Promise<R | undefined>;
};

// Keep rejecting ambiguous extensions of refined or open Zod objects.
export function extendInput(schema: ToolInput, fields: GuardFields, alternative: string): ToolInput {
  if (schema['~standard'].vendor === 'zod') {
    const object = schema as unknown as z.ZodObject;
    const def = object.def;
    if (def?.type === 'object' && (def.checks?.length || (def.catchall && def.catchall._zod.def.type !== 'never')))
      throw new TypeError('Use ' + alternative + ' for object-wide checks or open schemas');
    // Let Zod compose nested schemas and resolve references and required
    // inputs itself when every part belongs to the same schema family.
    if (
      def?.type === 'object' &&
      typeof object.safeExtend === 'function' &&
      Object.values(fields).every(field => field['~standard'].vendor === 'zod')
    ) {
      const extended = object.safeExtend(fields as unknown as z.ZodRawShape);
      return object.meta()?.relative === false ? extended.meta({ relative: false }) : extended;
    }
  }
  return extendStandard(schema, fields);
}

// One schema and field split for portable operations and host-bound SDK reads.
export function bindGuard<C, Fields extends GuardFields, R>(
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
      const shared = Object.fromEntries(keys.map(key => [key, input[key]]));
      for (const key of keys) delete input[key];
      const blocked = await guard.check(shared as GuardValues<Fields>, context);
      signal?.throwIfAborted();
      return blocked === undefined ? { input } : { blocked };
    },
  };
}

// Local JSON pointers in an independently converted guard field are relative
// to that field, even when pagination wraps the application's schema.
function embedField(node: unknown, root: string) {
  if (!node || typeof node !== 'object' || '$id' in node) return;
  const schema = node as Record<string, unknown>;
  const ref = schema.$ref;
  if (typeof ref === 'string' && (ref === '#' || ref.startsWith('#/'))) schema.$ref = root + ref.slice(1);
  for (const key of ['items', 'contains', 'additionalProperties', 'propertyNames', 'not', 'if', 'then', 'else'])
    embedField(schema[key], root);
  for (const key of [
    'properties',
    'patternProperties',
    'dependentSchemas',
    '$defs',
    'definitions',
    'prefixItems',
    'allOf',
    'anyOf',
    'oneOf',
  ]) {
    const children = schema[key];
    if (children && typeof children === 'object') for (const child of Object.values(children)) embedField(child, root);
  }
}

// Adapter fields never enter an application's validator, even for strict schemas.
function extendStandard(schema: ToolInput, fields: GuardFields): ToolInput {
  const entries = Object.entries(fields);
  // Do not probe missing values by running the application's validators at registration.
  const required = entries
    .filter(([, field]) =>
      field['~standard'].vendor === 'zod'
        ? !Reflect.get(field, '_zod')?.optin
        : !('optional' in field && field.optional === true),
    )
    .map(([key]) => key);

  // Forward the requested view through every wrapper, including transformed inputs.
  function shape(options?: Record<string, unknown>) {
    const base = objectShape(schema, options);
    const properties = Object.fromEntries(
      entries.map(([key, field]) => {
        const { $schema, ...property } = JSON.parse(inputShape(bindSchema(field), options));
        embedField(property, '#/properties/' + encodeURIComponent(key.replaceAll('~', '~0').replaceAll('/', '~1')));
        return [key, property];
      }),
    );
    return {
      ...base,
      properties: { ...base.properties, ...properties },
      required: [...(base.required ?? []), ...required],
    };
  }

  function bind(calendar?: CalendarOptions): ToolInput {
    return {
      '~standard': {
        vendor: 'agent-inside',
        version: 1,
        jsonSchema: {
          input: options => shape(options.libraryOptions),
          output() {
            throw new TypeError('Adapter fields describe input only');
          },
        },
        async validate(value) {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            return { issues: [{ message: 'Expected object' }] };
          const args: Record<string, unknown> = { ...value };
          const extension: Record<string, unknown> = Object.create(null);
          for (const [key, field] of entries) {
            if (required.includes(key) && !Object.hasOwn(args, key))
              return { issues: [{ path: [key], message: 'Missing required field' }] };
            const checked = await validateInput(
              bindSchema(field, calendar),
              Object.hasOwn(args, key) ? args[key] : undefined,
            );
            if (checked.issues)
              return {
                issues: checked.issues.map(issue => ({
                  ...issue,
                  path: [key, ...(issue.path ?? [])],
                })),
              };
            extension[key] = checked.value;
            delete args[key];
          }
          const parsed = await parseArguments(schema, args, calendar);
          if (!parsed.success) return { issues: parsed.issues };
          if (entries.some(([key]) => Object.hasOwn(parsed.data, key)))
            throw new TypeError('Adapter field conflicts with transformed input');
          return { value: { ...parsed.data, ...extension } };
        },
      },
    };
  }
  const extended = bind();
  calendarInputs.set(extended, bind);
  return extended;
}
