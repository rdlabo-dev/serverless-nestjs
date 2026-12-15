import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import { z } from 'zod';
import { inputShape } from '../schema.js';
import { validateInput } from '../validate.js';
import { bindSchema } from './calendar-schema.js';
import type { CalendarOptions } from './calendar.js';

type Fields = object & { readonly [Symbol.iterator]?: never };
export type ToolInput = StandardSchemaV1<Fields, Fields> & StandardJSONSchemaV1;
export const calendarInputs = new WeakMap<ToolInput, (calendar: CalendarOptions) => ToolInput>();
export function bindInput(schema: ToolInput, calendar?: CalendarOptions) {
  if (schema instanceof z.ZodType) return bindSchema(schema, calendar);
  return calendar ? calendarInputs.get(schema)?.(calendar) ?? schema : schema;
}
export type ArgumentsOf<S extends ToolInput> = StandardSchemaV1.InferOutput<S>;

export function objectShape(schema: ToolInput) {
  const shape = JSON.parse(inputShape(bindInput(schema)));
  if (shape.type !== 'object') throw new TypeError('Expected a Zod object or equivalent Standard Schema for inputSchema');
  return shape as { type: 'object'; properties?: Record<string, unknown>; required?: string[] };
}

export function fieldNames(schema: ToolInput) {
  return Object.keys(schema instanceof z.ZodObject ? schema.shape : objectShape(schema).properties ?? {});
}

export async function parseArguments<S extends ToolInput>(schema: S, args: unknown, calendar?: CalendarOptions) {
  if (!args || typeof args !== 'object' || (Object.getPrototypeOf(args) !== Object.prototype && Object.getPrototypeOf(args) !== null))
    return { success: false as const, issues: [] };
  // A validator may mutate its input. Recovery needs the original arguments.
  const result = await validateInput(bindInput(schema, calendar), structuredClone(args));
  if (result.issues) return { success: false as const, issues: result.issues };
  if (!result.value || typeof result.value !== 'object' || Symbol.iterator in result.value)
    throw new TypeError('Tool validation must produce an object');
  return { success: true as const, data: result.value as ArgumentsOf<S> };
}
