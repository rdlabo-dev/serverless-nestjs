import { record } from '../json.js';
import { objectShape, type ToolInput } from './input.js';

export type SchemaView = 'input' | 'model';

// Keep the parser's actual branch selector across JSON conversion and adapter
// wrappers. Remove the temporary annotation before exposing the model schema.
const unionTag = 'x-agent-inside-union';
const selectors = new WeakMap<object, string | null>();

// Both adapters describe inputs before server-side transforms.
export function toolSchema(source: ToolInput, view: SchemaView, strict?: boolean) {
  const parameters = objectShape(
    source,
    view === 'model'
      ? {
          override({
            zodSchema,
            jsonSchema,
          }: {
            zodSchema: { type: string; def?: { discriminator?: string } };
            jsonSchema: Record<string, unknown>;
          }) {
            if (zodSchema.type === 'union') jsonSchema[unionTag] = zodSchema.def?.discriminator ?? null;
            // Ordinary z.object strips unknown keys. Keep explicit loose and catchall schemas.
            if (zodSchema.type === 'object' && jsonSchema.additionalProperties === undefined)
              jsonSchema.additionalProperties = false;
          },
        }
      : undefined,
  );
  return view === 'input' ? { parameters, strict: false } : modelSchema(parameters, strict);
}

// JSON Schema describes inputs before defaults are applied. Strict function
// calls must supply those fields explicitly, including inside union branches.
// Keep actual optional inputs optional and validate them on the server.
export function modelSchema(input: object, strict?: boolean) {
  const parameters = structuredClone(input);
  let closed = true;
  function visit(schema: unknown) {
    if (!schema || typeof schema !== 'object') return;
    const node = schema as Record<string, unknown>;
    const selector = node[unionTag];
    if (selector === null || typeof selector === 'string') {
      selectors.set(node, selector);
      delete node[unionTag];
    }
    if (node.type === 'object' || node.properties) {
      const properties = Object.entries(node.properties ?? {});
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      for (const [key, child] of properties) {
        if (child && typeof child === 'object' && Object.hasOwn(child, 'default')) required.add(key);
        if (!required.has(key)) closed = false;
        visit(child);
      }
      if (required.size) node.required = [...required];
      if (node.additionalProperties !== false) closed = false;
    }
    for (const key of ['items', 'additionalProperties', 'not']) visit(node[key]);
    for (const key of ['anyOf', 'oneOf', 'allOf', 'patternProperties', 'definitions', '$defs', 'prefixItems'])
      if (node[key] && typeof node[key] === 'object') Object.values(node[key]).forEach(visit);
  }
  visit(parameters);
  return { parameters, strict: strict ?? closed };
}

// Check field ownership before Standard Schema can strip a conflicting target.
// Leave scalar validation, defaults and transforms to the application's validator.
export function hasUndeclaredFields(root: object, input: unknown): boolean {
  function check(schema: unknown, value: unknown, refs?: Set<string>): boolean {
    if (!record(schema) || (!record(value) && !Array.isArray(value))) return false;
    const ref = schema.$ref;
    if (typeof ref === 'string' && (ref === '#' || ref.startsWith('#/')) && !refs?.has(ref)) {
      let target: unknown = root;
      for (const part of ref.split('/').slice(1)) {
        const key = decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~');
        target = record(target) && Object.hasOwn(target, key) ? target[key] : undefined;
      }
      if (check(target, value, new Set(refs).add(ref))) return true;
    }
    if (Array.isArray(schema.allOf) && schema.allOf.some(branch => check(branch, value, refs))) return true;
    for (const key of ['anyOf', 'oneOf']) {
      const variants = schema[key];
      if (
        Array.isArray(variants) &&
        variants.some(branch => matchesContainer(branch, value, selectors.get(schema)) && check(branch, value, refs))
      )
        return true;
    }
    if (Array.isArray(value)) {
      const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : [];
      return value.some((item, i) => check(prefix[i] ?? schema.items, item));
    }
    const fields = record(schema.properties) ? schema.properties : {};
    const patterns = Object.entries(schema.patternProperties ?? {}).map(
      ([pattern, child]) => [new RegExp(pattern, 'u'), child] as const,
    );
    return Object.entries(value).some(([key, item]) => {
      let declared = Object.hasOwn(fields, key);
      if (declared && check(fields[key], item)) return true;
      for (const [pattern, child] of patterns) {
        if (!pattern.test(key)) continue;
        declared = true;
        if (check(child, item)) return true;
      }
      return !declared && (schema.additionalProperties === false || check(schema.additionalProperties, item));
    });
  }
  return check(root, input);
}

// Ordinary Zod unions can replace literals and synthesize missing fields.
// Only an explicit discriminator selects a branch before those transforms.
function matchesContainer(branch: unknown, value: object, selector?: string | null) {
  if (!record(branch)) return branch !== false;
  if (typeof branch.type === 'string' && branch.type !== (Array.isArray(value) ? 'array' : 'object')) return false;
  if (!record(value) || !record(branch.properties) || selector === null) return true;
  if (selector === undefined)
    return !Array.isArray(branch.required) || branch.required.every(key => Object.hasOwn(value, key));
  const field = branch.properties[selector];
  if (!record(field) || !Object.hasOwn(value, selector)) return true;
  if (Object.hasOwn(field, 'const')) return field.const === value[selector];
  return !Array.isArray(field.enum) || field.enum.includes(value[selector]);
}
