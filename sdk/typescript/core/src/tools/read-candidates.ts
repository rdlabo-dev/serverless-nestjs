import type { Runtime } from '../loop/abi.js';
import { record } from '../json.js';
import { publicOutput } from './registry.js';

// Pass only interned field signatures and presence bits to the turn core.
// Neither private context nor model text can supply a field.
export function omittedReads(
  core: Runtime,
  tools: readonly { name: string; parameters: object }[],
  results: readonly { name: string; result: unknown }[],
) {
  if (!results.length || !tools.some(t => publicOutput in t)) return;
  const fields = new Map<string, number>();
  const id = (name: string, type: unknown) => {
    const key = JSON.stringify([name, type]);
    if (!fields.has(key)) fields.set(key, fields.size);
    return fields.get(key)!;
  };
  const observed = new Map(results.map(r => [r.name, r.result]));
  if (observed.size !== results.length) return;
  core.read_begin(tools.length);
  for (const [index, tool] of tools.entries()) {
    const input = tool.parameters;
    if (!record(input) || !record(input.properties)) continue;
    const keys = Object.keys(input.properties);
    if (keys.length) {
      const name = keys[0]!;
      const field = input.properties[name];
      if (keys.length !== 1 || !Array.isArray(input.required) || !input.required.includes(name) || !record(field))
        continue;
      core.read_input(index, id(name, field.type));
    }
    if (!(publicOutput in tool)) continue;
    const schema = tool[publicOutput];
    if (!record(schema)) continue;
    const shape = schema.type === 'array' ? schema.items : schema;
    if (!record(shape) || !record(shape.properties)) continue;
    const result = observed.get(tool.name);
    if (Array.isArray(result) && result.length !== 1) return;
    const row = Array.isArray(result) ? result[0] : result;
    for (const [name, field] of Object.entries(shape.properties)) {
      if (!record(field) || (field.type !== 'string' && field.type !== 'number' && field.type !== 'integer')) continue;
      const value = record(row) && Object.hasOwn(row, name) ? row[name] : undefined;
      const seen = field.type === 'integer' ? Number.isSafeInteger(value) : typeof value === field.type;
      core.read_output(index, id(name, field.type), seen);
    }
  }
  core.read_finish();
  const omitted = new Set(tools.filter((_, i) => core.read_omit(i)).map(t => t.name));
  return omitted.size && omitted.size < tools.length ? omitted : undefined;
}
