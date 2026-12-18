import type { StandardSchemaV1 } from '@standard-schema/spec';

// Zod probes synchronously before retrying async transforms through ~standard.
// Use its async entry point once, including for transforms that throw.
export async function validateInput<T>(
  schema: StandardSchemaV1<unknown, T>,
  value: unknown,
): Promise<StandardSchemaV1.Result<T>> {
  const spec = schema['~standard'];
  if (spec.vendor === 'zod' && 'safeParseAsync' in schema && typeof schema.safeParseAsync === 'function') {
    const parsed = await schema.safeParseAsync(value);
    return parsed.success ? { value: parsed.data } : { issues: parsed.error.issues };
  }
  return spec.validate(value);
}
