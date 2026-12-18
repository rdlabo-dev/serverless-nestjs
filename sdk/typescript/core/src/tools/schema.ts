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
export function hasUndeclaredFields(root: object, input: unknown, unions?: Set<object>): boolean {
  function containsFields(value: unknown): boolean {
    return Array.isArray(value) ? value.some(containsFields) : record(value) && Object.keys(value).length > 0;
  }
  function check(schema: unknown, value: unknown, refs?: Set<string>, checkShape = true): boolean {
    if (!record(schema) || (!record(value) && !Array.isArray(value))) return false;
    const type = Array.isArray(value) ? 'array' : 'object';
    if (typeof schema.type === 'string' && schema.type !== type) return checkShape && containsFields(value);
    if (Array.isArray(schema.type) && !schema.type.includes(type)) return checkShape && containsFields(value);
    const ref = schema.$ref;
    if (typeof ref === 'string' && (ref === '#' || ref.startsWith('#/')) && !refs?.has(ref)) {
      let target: unknown = root;
      for (const part of ref.split('/').slice(1)) {
        const key = decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~');
        target = record(target) && Object.hasOwn(target, key) ? target[key] : undefined;
      }
      if (check(target, value, new Set(refs).add(ref), checkShape)) return true;
    }
    if (Array.isArray(schema.allOf) && schema.allOf.some(branch => check(branch, value, refs, checkShape))) return true;
    for (const key of ['anyOf', 'oneOf']) {
      const variants = schema[key];
      if (!Array.isArray(variants)) continue;
      // A nullable wrapper has only one non-null path. It cannot choose
      // a competing representation for the supplied record.
      const selector = selectors.get(schema);
      const untagged =
        selector === null ||
        (selector === undefined && variants.filter(branch => !record(branch) || branch.type !== 'null').length > 1);
      if (unions && untagged && containsFields(value)) unions.add(value);
      const candidates = variants.filter(branch => matchesContainer(branch, value, selector));
      // A branch that strips a key is unsafe even if another branch accepts it.
      // A container mismatch matters only if no branch can own the supplied shape.
      if (!candidates.length) {
        if (checkShape && containsFields(value)) return true;
      } else if (candidates.length === 1) {
        if (check(candidates[0], value, refs, checkShape)) return true;
      } else {
        if (candidates.some(branch => check(branch, value, refs, false))) return true;
        if (checkShape && candidates.every(branch => check(branch, value, refs))) return true;
      }
    }
    if (Array.isArray(value)) {
      const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : [];
      return value.some((item, i) => check(prefix[i] ?? schema.items, item, undefined, checkShape));
    }
    const fields = record(schema.properties) ? schema.properties : {};
    const patterns = Object.entries(schema.patternProperties ?? {}).map(
      ([pattern, child]) => [new RegExp(pattern, 'u'), child] as const,
    );
    return Object.entries(value).some(([key, item]) => {
      let declared = Object.hasOwn(fields, key);
      if (declared && check(fields[key], item, undefined, checkShape)) return true;
      for (const [pattern, child] of patterns) {
        if (!pattern.test(key)) continue;
        declared = true;
        if (check(child, item, undefined, checkShape)) return true;
      }
      return (
        !declared &&
        (schema.additionalProperties === false || check(schema.additionalProperties, item, undefined, checkShape))
      );
    });
  }
  return check(root, input);
}

// A fallback or coercion can select a different branch than the JSON shape
// suggests. Compare the actual parse once, only protecting fields inside unions.
export function lostUnionFields(unions: Set<object>, input: unknown, output: unknown): boolean {
  function visit(before: unknown, after: unknown, protect: boolean): boolean {
    if (!record(before) && !Array.isArray(before)) return false;
    const guarded = protect || unions.has(before);
    return Object.entries(before).some(([key, item]) => {
      const present = after !== null && typeof after === 'object' && Object.hasOwn(after, key);
      if (guarded && !present) return true;
      return visit(item, present ? (after as Record<string, unknown>)[key] : undefined, guarded);
    });
  }
  return unions.size > 0 && visit(input, output, false);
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
