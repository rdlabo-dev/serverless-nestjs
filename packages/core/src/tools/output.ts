import type { StandardSchemaV1 } from '@standard-schema/spec';
import { validateInput } from '../validate.js';

export type Fields = Record<string, unknown>;
export type OutputPolicy<Output, Raw, Args extends unknown[]> =
  | { outputSchema?: never }
  | { outputSchema: StandardSchemaV1<Raw, Output>; execute: (...args: Args) => NoInfer<Raw> | Promise<NoInfer<Raw>> };

export type Projection<Result, Input = Fields> =
  | { outputSchema?: never; toModelOutput?: import('./terminal.js').ActionProjection<Result> }
  | {
      outputSchema: StandardSchemaV1<Input, Record<string, unknown>>;
      toModelOutput: (result: Result) => NoInfer<Input> | Promise<NoInfer<Input>>;
    };

export function projectOutput<Result, Raw>(policy: Projection<Result, Raw>) {
  if (policy.outputSchema === undefined) return policy.toModelOutput;
  if (typeof policy.toModelOutput !== 'function') throw new TypeError('An action output schema requires toModelOutput');
  return checkedOutput(policy.outputSchema, policy.toModelOutput);
}

// Only public values cross this boundary. Validation errors may contain
// private fields, so never forward diagnostics from the schema.
export function checkedOutput<A extends unknown[], T>(schema: StandardSchemaV1<unknown, T>, execute: (...args: A) => unknown) {
  if (schema?.['~standard']?.version !== 1 || typeof schema['~standard'].validate !== 'function')
    throw new TypeError('Expected a Standard Schema for outputSchema');
  return async (...args: A) => {
    const raw = await execute(...args);
    const parsed = await validateInput(schema, raw).catch(() => undefined);
    if (!parsed || parsed.issues || parsed.value === undefined) throw new TypeError('Invalid tool output');
    return parsed.value;
  };
}
