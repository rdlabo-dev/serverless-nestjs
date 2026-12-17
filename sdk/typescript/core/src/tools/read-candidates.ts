import { runtime } from '../loop/runtime.js';
import type { Runtime } from '../loop/abi.js';
import { record } from '../json.js';
import { publicOutput } from './registry.js';

// Pass only interned field signatures and presence bits to the turn core.
// Neither private context nor model text can supply a field.
type Read = { name: string; parameters: object };
type Result = { name: string; result: unknown };

function load(
  core: Runtime,
  tools: readonly Read[],
  results: readonly Result[],
  visibleFields?: Record<string, unknown>,
) {
  if (!tools.some(t => publicOutput in t)) return;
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
    const result = visibleFields ?? observed.get(tool.name);
    if (Array.isArray(result) && result.length !== 1) return;
    const row = Array.isArray(result) ? result[0] : result;
    for (const [name, field] of Object.entries(shape.properties)) {
      if (!record(field) || (field.type !== 'string' && field.type !== 'number' && field.type !== 'integer')) continue;
      const value = record(row) && Object.hasOwn(row, name) ? row[name] : undefined;
      const seen = field.type === 'integer' ? Number.isSafeInteger(value) : typeof value === field.type;
      core.read_output(index, id(name, field.type), seen);
    }
  }
  return true;
}

// A single forced call cannot express a chain. Leave its first step to
// generation, including when the question already supplies an identifier.
export function linkedReads(tools: readonly Read[]) {
  if (!tools.some(t => publicOutput in t)) return false;
  const { core } = runtime();
  return !!load(core, tools, []) && tools.some((_, index) => core.read_parent(index) !== 0);
}

// Reorder read slots only. Never force a call or remove a possible entry point.
export function orderReads<T>(
  core: Runtime, reads: readonly Read[], visibleFields: Record<string, unknown> | undefined,
  offered: readonly T[], name: (tool: T) => string,
) {
  if (reads.length < 2 || !load(core, reads, [], visibleFields)) return offered;
  const ranks = new Map(reads.map((t, i) => [t.name, core.read_rank(i)]));
  const ranked = offered.filter(t => ranks.has(name(t)));
  ranked.sort((a, b) => ranks.get(name(a))! - ranks.get(name(b))!);
  let i = 0;
  return offered.map(t => ranks.has(name(t)) ? ranked[i++]! : t);
}

export function omittedReads(core: Runtime, tools: readonly Read[], results: readonly Result[]) {
  if (!results.length || !load(core, tools, results)) return;
  core.read_finish();
  const omitted = new Set(tools.filter((_, i) => core.read_omit(i)).map(t => t.name));
  return omitted.size && omitted.size < tools.length ? omitted : undefined;
}

// The reviewer sees one proposed call at a time. Give it the downstream
// context for prerequisite reads, without including records or example IDs.
export function readLinks(core: Runtime, tools: readonly Read[], name: string) {
  const start = tools.findIndex(t => t.name === name && publicOutput in t);
  if (start < 0 || !load(core, tools, [])) return;
  const children = new Map<number, number[]>();
  for (const index of tools.keys()) {
    const parent = core.read_parent(index) - 1;
    if (parent < 0) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(index);
  }
  const queue = new Set([start]);
  const links: string[][] = [];
  for (const parent of queue) {
    for (const child of children.get(parent) ?? []) {
      if (queue.has(child)) continue;
      const next = tools[child]!;
      const field = (next.parameters as { required: string[] }).required[0];
      links.push([tools[parent]!.name, field!, next.name]);
      if (JSON.stringify(links).length > 512) return;
      queue.add(child);
    }
  }
  return links.length ? links : undefined;
}
