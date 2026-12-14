import { z } from 'zod';
import { calendarDate, type CalendarOptions } from './calendar.js';

// Compile only the paths to civil dates. The original validator still checks
// the resolved ISO string and runs all application refinements and transforms.
type Factory = (date: ReturnType<typeof calendarDate>) => z.ZodType;
const factories = new WeakMap<object, Factory | undefined>();

export function calendarFactory(schema: unknown): Factory | undefined {
  if (!(schema instanceof z.ZodType)) return;
  if (factories.has(schema)) return factories.get(schema);
  factories.set(schema, undefined);
  const factory = compile(schema);
  factories.set(schema, factory);
  return factory;
}

function compile(schema: z.ZodType): Factory | undefined {
  if (schema.meta()?.relative === false) return;
  if (schema instanceof z.ZodISODate) return (date) => date.pipe(schema).meta(schema.meta() ?? {});
  if (schema instanceof z.ZodObject) {
    const fields = Object.entries(schema.shape).flatMap(([key, child]) => {
      const bind = calendarFactory(child);
      return bind ? [{ key, bind }] : [];
    });
    if (fields.length)
      return (date) => schema.safeExtend(Object.fromEntries(fields.map(({ key, bind }) => [key, bind(date)])));
  }
  const def = schema.def;
  for (const key of ['innerType', 'element', 'in'] as const) {
    if (!Object.hasOwn(def, key)) continue;
    const child = calendarFactory(Reflect.get(def, key));
    if (child) return (date) => schema.clone({ ...def, [key]: child(date) }).meta(schema.meta() ?? {});
  }
  if (schema instanceof z.ZodUnion) {
    const children = schema.options.map(calendarFactory);
    if (children.some(Boolean))
      return (date) =>
        schema.clone({ ...schema.def, options: schema.options.map((item, i) => children[i]?.(date) ?? item) });
  }
}

export function bindSchema<S extends z.ZodObject>(schema: S, calendar?: CalendarOptions): S {
  const factory = calendarFactory(schema);
  if (!factory) return schema;
  const bound = factory(calendarDate(calendar)) as S;
  factories.set(bound, undefined);
  return bound;
}
