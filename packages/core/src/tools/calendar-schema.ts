import type { z } from 'zod';
import { calendarDate, calendarShape, type CalendarOptions } from './calendar.js';

// Compile only the paths to civil dates. The original validator still checks
// the resolved ISO string and runs all application refinements and transforms.
type Factory = (date: ReturnType<typeof calendarDate>) => z.ZodType;
const factories = new WeakMap<object, Factory | undefined>();

export function calendarFactory(schema: unknown): ((date: ReturnType<typeof calendarDate>) => object) | undefined {
  return factoryFor(schema);
}

function factoryFor(schema: unknown): Factory | undefined {
  if (!schema || typeof schema !== 'object' || !('def' in schema) || !('meta' in schema)) return;
  if ((schema as z.ZodType)['~standard']?.vendor !== 'zod') return;
  if (factories.has(schema)) return factories.get(schema);
  factories.set(schema, undefined);
  const factory = compile(schema as z.ZodType);
  factories.set(schema, factory);
  return factory;
}

function compile(schema: z.ZodType): Factory | undefined {
  if (schema.meta()?.relative === false) return;
  if (schema.type === 'string' && 'format' in schema.def && schema.def.format === 'date') {
    const iso = schema as z.ZodISODate;
    // Construct the preprocessing step from the caller's Zod instance.
    const pattern = iso.def.pattern;
    return (date) => {
      const preprocess = iso.transform((value, ctx) => {
        const day = date(value);
        if (!day || (pattern && !pattern.test(day))) ctx.addIssue({ code: 'custom', message: 'Expected a date' });
        return day;
      }).out;
      // Replace the pipe's inferred ISO-only input with all accepted forms.
      return preprocess.pipe(iso).meta({
        type: undefined,
        format: undefined,
        pattern: undefined,
        ...calendarShape(pattern?.source),
        ...iso.meta(),
      });
    };
  }
  if (schema.type === 'object') {
    const object = schema as z.ZodObject;
    const fields = Object.entries(object.shape).flatMap(([key, child]) => {
      const bind = factoryFor(child);
      return bind ? [{ key, bind }] : [];
    });
    if (fields.length)
      return (date) => object.safeExtend(Object.fromEntries(fields.map(({ key, bind }) => [key, bind(date)])));
  }
  const def = schema.def;
  for (const key of ['innerType', 'element', 'in'] as const) {
    if (!Object.hasOwn(def, key)) continue;
    const child = factoryFor(Reflect.get(def, key));
    if (child) return (date) => schema.clone({ ...def, [key]: child(date) }).meta(schema.meta() ?? {});
  }
  if (schema.type === 'union') {
    const union = schema as z.ZodUnion;
    const children = union.options.map(factoryFor);
    if (children.some(Boolean))
      return (date) =>
        union.clone({ ...union.def, options: union.options.map((item, i) => children[i]?.(date) ?? item) });
  }
}

export function bindSchema<S extends object>(schema: S, calendar?: CalendarOptions): S {
  const factory = calendarFactory(schema);
  if (!factory) return schema;
  const bound = factory(calendarDate(calendar)) as S;
  factories.set(bound, undefined);
  return bound;
}
