import type { StandardSchemaV1 } from '@standard-schema/spec';
import { validateInput } from '../utils/validate.js';

export type Fields = Record<string, unknown>;
// An empty stream has no final value unless a schema supplies a default.
export type FinalOutput<T> = T extends AsyncIterable<infer V> ? V | undefined : T;
type Yieldable<T> = T | AsyncIterable<T>;
export type OutputPolicy<Output, Raw, Args extends unknown[]> =
  | { outputSchema?: never }
  | {
      outputSchema: StandardSchemaV1<Raw, Output>;
      execute: (...args: Args) => Yieldable<NoInfer<Raw>> | Promise<Yieldable<NoInfer<Raw>>>;
    };

export type Projection<Result, Input = Fields> =
  | { outputSchema?: never; toModelOutput?: import('./declaration.js').ActionProjection<Result> }
  | {
      outputSchema: StandardSchemaV1<Input, Record<string, unknown>>;
      toModelOutput: (result: Result) => NoInfer<Input> | Promise<NoInfer<Input>>;
    };

// Only public values cross this boundary. Validation errors may contain
// private fields, so never forward diagnostics from the schema.
export function checkedOutput<A extends unknown[], T>(
  schema: StandardSchemaV1<unknown, T>,
  execute: (...args: A) => unknown,
) {
  if (schema?.['~standard']?.version !== 1 || typeof schema['~standard'].validate !== 'function')
    throw new TypeError('Expected a Standard Schema for outputSchema');
  return async (...args: A) => {
    const raw = await execute(...args);
    const parsed = await validateInput(schema, raw).catch(() => undefined);
    if (!parsed || parsed.issues || parsed.value === undefined) throw new TypeError('Invalid tool output');
    return parsed.value;
  };
}

// Preserve synchronous read snapshots. Only promises and streams may yield
// control before the caller detaches the result from the handler.
export function finalOutput(value: unknown, signal?: AbortSignal): unknown {
  if (value == null || typeof value !== 'object') return value;
  if ('then' in value && typeof value.then === 'function')
    return Promise.resolve(value).then(result => finalOutput(result, signal));
  if (!(Symbol.asyncIterator in value)) return value;
  return lastYield(value as AsyncIterable<unknown>, signal);
}

async function lastYield(stream: AsyncIterable<unknown>, signal?: AbortSignal) {
  let last: unknown;
  signal?.throwIfAborted();
  for await (const item of stream) {
    signal?.throwIfAborted();
    last = item;
  }
  signal?.throwIfAborted();
  return last;
}
