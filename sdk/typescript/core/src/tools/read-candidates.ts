import { runtime } from '../loop/runtime.js';
import type { Runtime } from '../loop/abi.js';
import { record } from '../json.js';
import { publicOutput } from './registry.js';

// Pass only interned field signatures to the turn core.
// Neither private context nor model text can supply a field.
type Read = { name: string; parameters: object };

// Use a positive identifier convention. Generic labels such as "name"
// and unqualified IDs convey no relationship between domains.
function requiredId(input: object) {
  if (!record(input) || !Array.isArray(input.required)) return;
  const keys = input.required.filter(k => typeof k === 'string' && /.+(?:Id|ID|_id|-id)$/.test(k));
  return keys.length === 1 ? keys[0] as string : undefined;
}

export function loadReadGraph(core: Runtime, tools: readonly Read[]) {
  const fields = new Map<string, number>();
  const id = (name: string, type: unknown) => {
    const key = JSON.stringify([name, type]);
    if (!fields.has(key)) fields.set(key, fields.size);
    return fields.get(key)!;
  };
  core.read_begin(tools.length);
  for (const [index, tool] of tools.entries()) {
    const input = tool.parameters;
    if (!record(input) || !record(input.properties)) continue;
    const name = requiredId(input);
    const prop = name && input.properties[name];
    if (name && record(prop)) core.read_input(index, id(name, prop.type));
    if (!(publicOutput in tool)) continue;
    const schema = tool[publicOutput];
    if (!record(schema)) continue;
    const shape = schema.type === 'array' ? schema.items : schema;
    if (!record(shape) || !record(shape.properties)) continue;
    for (const [name, field] of Object.entries(shape.properties)) {
      if (!record(field) || (field.type !== 'string' && field.type !== 'number' && field.type !== 'integer')) continue;
      core.read_output(index, id(name, field.type));
    }
  }
}

// A single forced call cannot express a chain. Leave its first step to
// generation, including when the question already supplies an identifier.
export function linkedReads(tools: readonly Read[]) {
  if (!tools.some(t => publicOutput in t)) return false;
  const { core } = runtime();
  loadReadGraph(core, tools);
  return tools.some((_, index) => core.read_parent(index) !== 0);
}

// The reviewer sees one proposed call at a time. Give it the downstream
// context for prerequisite reads, without including records or example IDs.
export function readLinks(core: Runtime, tools: readonly Read[], name: string) {
  const start = tools.findIndex(t => t.name === name && publicOutput in t);
  if (start < 0) return;
  loadReadGraph(core, tools);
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
      const field = requiredId(next.parameters);
      links.push([tools[parent]!.name, field!, next.name]);
      if (JSON.stringify(links).length > 512) return;
      queue.add(child);
    }
  }
  return links.length ? links : undefined;
}
