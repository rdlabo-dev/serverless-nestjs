import { encode } from './tools/confirmation.js';
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';

// The model describes inputs. Validation may transform them before the application sees them.
export type ModelSchema = StandardSchemaV1 & StandardJSONSchemaV1;

export function inputShape(schema: ModelSchema) {
  const spec = schema?.['~standard'];
  if (spec?.version !== 1 || typeof spec.validate !== 'function' || typeof spec.jsonSchema?.input !== 'function')
    throw new TypeError('Expected a Standard Schema with a Standard JSON Schema input converter');
  const shape = spec.jsonSchema.input({ target: 'draft-2020-12' });
  if (!shape || typeof shape !== 'object' || Array.isArray(shape))
    throw new TypeError('Expected an input JSON Schema object');
  // Converters may attach non-enumerable metadata. Only the JSON view goes to the model.
  return encode(structuredClone(shape));
}

// Zod probes synchronously before retrying async transforms through ~standard.
// Use its async entry point once, including for transforms that throw.
export async function validateInput(schema: ModelSchema, value: unknown): Promise<StandardSchemaV1.Result<unknown>> {
  const spec = schema['~standard'];
  if (spec.vendor === 'zod' && 'safeParseAsync' in schema && typeof schema.safeParseAsync === 'function') {
    const parsed = await schema.safeParseAsync(value);
    return parsed.success ? { value: parsed.data } : { issues: parsed.error.issues };
  }
  return spec.validate(value);
}
