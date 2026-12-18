import { encode } from './tools/confirmation.js';
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';

// The model describes inputs. Validation may transform them before the application sees them.
export type ModelSchema = StandardSchemaV1 & StandardJSONSchemaV1;

export function inputShape(schema: ModelSchema, libraryOptions?: Record<string, unknown>) {
  const spec = schema?.['~standard'];
  if (spec?.version !== 1 || typeof spec.validate !== 'function' || typeof spec.jsonSchema?.input !== 'function')
    throw new TypeError('Expected a Standard Schema with a Standard JSON Schema input converter');
  const target = 'draft-2020-12';
  const shape = spec.jsonSchema.input(
    libraryOptions && (spec.vendor === 'zod' || spec.vendor === 'agent-inside')
      ? { target, libraryOptions }
      : { target },
  );
  if (!shape || typeof shape !== 'object' || Array.isArray(shape))
    throw new TypeError('Expected an input JSON Schema object');
  // Converters may attach non-enumerable metadata. Only the JSON view goes to the model.
  return encode(structuredClone(shape));
}
