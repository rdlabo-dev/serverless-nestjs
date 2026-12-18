import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import { inputShape } from '../schema.js';
import { validateInput } from '../utils/validate.js';
import { bindSchema } from './calendar-schema.js';
import type { CalendarOptions } from './calendar.js';

type Fields = object & { readonly [Symbol.iterator]?: never };
export type ToolInput = StandardSchemaV1<Fields, Fields> & StandardJSONSchemaV1;
type Empty = Record<string, never>;
function emptyShape() {
  return { type: 'object', properties: {}, additionalProperties: false };
}
export const emptyInput: StandardSchemaV1<Empty, Empty> & StandardJSONSchemaV1 = {
  '~standard': {
    version: 1,
    vendor: 'agent-inside',
    jsonSchema: { input: emptyShape, output: emptyShape },
    validate(input) {
      return input && typeof input === 'object' && !Array.isArray(input) && !Object.keys(input).length
        ? { value: {} }
        : { issues: [{ message: 'Expected an empty object' }] };
    },
  },
};

export const calendarInputs = new WeakMap<ToolInput, (calendar: CalendarOptions) => ToolInput>();
export function bindInput(schema: ToolInput, calendar?: CalendarOptions) {
  return (calendar && calendarInputs.get(schema)?.(calendar)) ?? bindSchema(schema, calendar);
}
export type ArgumentsOf<S extends ToolInput> = StandardSchemaV1.InferOutput<S>;

export function objectShape(schema: ToolInput, libraryOptions?: Record<string, unknown>) {
  const shape = JSON.parse(inputShape(bindInput(schema), libraryOptions));
  if (shape.type !== 'object')
    throw new TypeError('Expected a Zod object or equivalent Standard Schema for inputSchema');
  return shape as { type: 'object'; properties?: Record<string, unknown>; required?: string[] };
}

export function fieldNames(schema: ToolInput) {
  if (schema['~standard']?.vendor === 'zod' && 'shape' in schema && schema.shape && typeof schema.shape === 'object')
    return Object.keys(schema.shape);
  return Object.keys(objectShape(schema).properties ?? {});
}

export async function parseArguments<S extends ToolInput>(schema: S, args: unknown, calendar?: CalendarOptions) {
  if (
    !args ||
    typeof args !== 'object' ||
    (Object.getPrototypeOf(args) !== Object.prototype && Object.getPrototypeOf(args) !== null)
  )
    return { success: false as const, issues: [] };
  // A validator may mutate its input. Recovery needs the original arguments.
  const result = await validateInput(bindInput(schema, calendar), structuredClone(args));
  if (result.issues) return { success: false as const, issues: result.issues };
  if (!result.value || typeof result.value !== 'object' || Symbol.iterator in result.value)
    throw new TypeError('Tool validation must produce an object');
  return { success: true as const, data: result.value as ArgumentsOf<S> };
}
